import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { openDatabase } from "../storage/database.js";
import { DomainRepository, initializeDomain } from "./repository.js";

function createRepository(): {
  repository: DomainRepository;
  connection: ReturnType<typeof openDatabase>["connection"];
  close: () => void;
} {
  const database = openDatabase(":memory:");
  const config = loadConfig({ DATA_DIR: "/tmp/domain-api-test" });
  initializeDomain(database.connection, config);
  database.connection.exec("DELETE FROM packages");
  return {
    repository: new DomainRepository(database.connection, config),
    connection: database.connection,
    close: database.close
  };
}

describe("DomainRepository", () => {
  it("lists distributions in configured order", () => {
    const { repository, close } = createRepository();

    expect(repository.listDistributions().map((distribution) => distribution.code)).toEqual([
      "trixie",
      "forky",
      "sid",
      "bookworm",
      "noble",
      "resolute"
    ]);

    close();
  });

  it("persists packages and exposes provider URLs", () => {
    const { repository, close } = createRepository();

    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });

    expect(packageRecord.cloneUrl).toBe("https://github.com/owner/example.git");
    expect(packageRecord.sourceUrl).toContain("https://github.com/owner/example/tree/main");
    expect(repository.listPackages()).toHaveLength(1);

    close();
  });

  it("creates source links for each hosted provider", () => {
    const { repository, close } = createRepository();
    const github = repository.createPackage({
      name: "github-example",
      provider: "github",
      repository: "centic9/example",
      ref: "ppa/9.19.0+ds+_1.1.3-3"
    });
    const salsa = repository.createPackage({
      name: "salsa-example",
      provider: "salsa",
      repository: "centic/borgbackup",
      ref: "noble_backport"
    });
    const codeberg = repository.createPackage({
      name: "codeberg-example",
      provider: "codeberg",
      repository: "Unit193/yt-dlp",
      ref: "debian/2026.12.12-1"
    });

    expect(github.sourceUrl).toBe(
      "https://github.com/centic9/example/tree/ppa/9.19.0%2Bds%2B_1.1.3-3"
    );
    expect(salsa.sourceUrl).toBe(
      "https://salsa.debian.org/centic/borgbackup/-/tree/noble_backport?ref_type=heads"
    );
    expect(codeberg.sourceUrl).toBe(
      "https://codeberg.org/Unit193/yt-dlp/src/tag/debian/2026.12.12-1"
    );

    close();
  });

  it("creates one queued build per selected distribution", () => {
    const { repository, close } = createRepository();
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "salsa",
      repository: "team/example",
      ref: "debian/latest"
    });

    const builds = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm", "noble"],
      executor: "github-actions"
    });

    expect(builds).toHaveLength(2);
    expect(builds.every((build) => build.status === "queued")).toBe(true);
    expect(builds.map((build) => build.distribution)).toEqual(["bookworm", "noble"]);

    close();
  });

  it("rejects unsupported distributions", () => {
    const { repository, close } = createRepository();
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "codeberg",
      repository: "owner/example",
      ref: "main"
    });

    expect(() => repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["jammy"]
    })).toThrow("globally supported");

    close();
  });

  it("accepts sbuild as a local executor", () => {
    const { repository, close } = createRepository();
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });

    expect(repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["trixie"],
      executor: "sbuild"
    })[0].executor).toBe("sbuild");

    close();
  });

  it("includes the first built package version in build records", () => {
    const { repository, connection, close } = createRepository();
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"]
    });

    connection.prepare("UPDATE builds SET status = 'succeeded' WHERE id = ?").run(build.id);
    connection.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(build.id, "example", "1.2.3", "amd64", "/tmp/example.deb", "sha", new Date().toISOString());

    expect(repository.listBuilds()[0]).toEqual(expect.objectContaining({
      id: build.id,
      status: "succeeded",
      version: "1.2.3"
    }));

    close();
  });

  it("deletes packages together with their build history", () => {
    const { repository, connection, close } = createRepository();
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["trixie"]
    });

    repository.deletePackage(packageRecord.id);

    expect(() => repository.getPackage(packageRecord.id)).toThrow("was not found");
    expect(connection.prepare("SELECT id FROM builds WHERE id = ?").get(build.id)).toBeUndefined();
    close();
  });
});
