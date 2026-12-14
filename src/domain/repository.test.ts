import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { openDatabase } from "../storage/database.js";
import { DomainRepository, initializeDomain } from "./repository.js";

function createRepository(): { repository: DomainRepository; close: () => void } {
  const database = openDatabase(":memory:");
  const config = loadConfig({ DATA_DIR: "/tmp/domain-api-test" });
  initializeDomain(database.connection, config);
  database.connection.exec("DELETE FROM packages");
  return {
    repository: new DomainRepository(database.connection, config),
    close: database.close
  };
}

describe("DomainRepository", () => {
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
});
