import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { DomainRepository, initializeDomain } from "../domain/repository.js";
import { openDatabase } from "../storage/database.js";
import { PublicationWorker } from "../worker/publication-worker.js";
import { RepreproPublisher, type VersionComparator } from "./publisher.js";
import { CommandError } from "../worker/command.js";

class LexicalComparator implements VersionComparator {
  async compare(left: string, right: string): Promise<number> {
    return left.localeCompare(right);
  }
}

describe("RepreproPublisher", () => {
  it("selects only the latest successful version for each package and architecture", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-"));
    const config = loadConfig({ DATA_DIR: dataDirectory });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [oldBuild] = repository.createBuilds({ packageId: packageRecord.id, distributions: ["bookworm"] });
    const [newBuild] = repository.createBuilds({ packageId: packageRecord.id, distributions: ["bookworm"] });
    const oldFile = path.join(config.artifactsDirectory, "old.deb");
    const newFile = path.join(config.artifactsDirectory, "new.deb");
    await fs.mkdir(config.artifactsDirectory, { recursive: true });
    await fs.writeFile(oldFile, "old");
    await fs.writeFile(newFile, "new");
    database.connection.prepare(
      "UPDATE builds SET status = 'succeeded' WHERE id IN (?, ?)"
    ).run(oldBuild.id, newBuild.id);
    const insert = database.connection.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insert.run(oldBuild.id, "example", "1.0", "amd64", oldFile, "old-sha", new Date().toISOString());
    insert.run(newBuild.id, "example", "1.1", "amd64", newFile, "new-sha", new Date().toISOString());

    const publisher = new RepreproPublisher(database.connection, config, {
      comparator: new LexicalComparator(),
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 })
    });
    const result = await publisher.publishAll("bookworm", true);

    expect(result[0].candidates).toEqual([
      expect.objectContaining({ buildId: newBuild.id, version: "1.1", filePath: newFile })
    ]);
    expect(result[0].output).toContain("Dry run");

    database.close();
  });

  it("creates the global repository layout and runs reprepro checks", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-"));
    const config = loadConfig({
      DATA_DIR: dataDirectory,
      REPREPRO_SIGN_WITH: "test-signing-key"
    });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "codeberg",
      repository: "owner/example",
      ref: "main"
    });
    const [build] = repository.createBuilds({ packageId: packageRecord.id, distributions: ["noble"] });
    const filePath = path.join(config.artifactsDirectory, "example.deb");
    const toolsFilePath = path.join(config.artifactsDirectory, "example-tools.deb");
    await fs.mkdir(config.artifactsDirectory, { recursive: true });
    await fs.writeFile(filePath, "package");
    await fs.writeFile(toolsFilePath, "tools package");
    database.connection.prepare("UPDATE builds SET status = 'succeeded' WHERE id = ?").run(build.id);
    database.connection.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(build.id, "example", "1.0", "all", filePath, "sha", new Date().toISOString());
    database.connection.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(build.id, "example-tools", "1.0", "all", toolsFilePath, "tools-sha", new Date().toISOString());

    const calls: string[][] = [];
    const publisher = new RepreproPublisher(database.connection, config, {
      comparator: new LexicalComparator(),
      command: async (_command, args) => {
        calls.push(args);
        return { stdout: "ok", stderr: "", exitCode: 0 };
      }
    });
    await expect(publisher.selectLatestSuccessful("noble")).resolves.toEqual([
      expect.objectContaining({ architecture: "all", packageName: "example-tools", filePath: toolsFilePath }),
      expect.objectContaining({ architecture: "all", packageName: "example", filePath })
    ]);
    const publicationId = repository.createPublication("noble");
    const worker = new PublicationWorker(database.connection, config, { publisher });
    expect(await worker.runOnce()).toBe(true);
    expect(await worker.runOnce()).toBe(false);

    expect(calls).toEqual([
      ["-b", path.join(config.repositoriesDirectory, "debian", "noble"), "--component", "main", "--priority", "optional", "includedeb", "noble", toolsFilePath],
      ["-b", path.join(config.repositoriesDirectory, "debian", "noble"), "--component", "main", "--priority", "optional", "includedeb", "noble", filePath],
      ["-b", path.join(config.repositoriesDirectory, "debian", "noble"), "check"],
      ["-b", path.join(config.repositoriesDirectory, "debian", "noble"), "checkpool"]
    ]);
    const distributionConfig = await fs.readFile(
      path.join(config.repositoriesDirectory, "debian", "noble", "conf", "distributions"),
      "utf8"
    );
    expect(distributionConfig).toBe([
      "Origin: Custom Package Build System",
      "Label: Custom Debian Repository - noble",
      "Codename: noble",
      "Architectures: amd64",
      "Components: main",
      "Description: Packages built for noble",
      "SignWith: test-signing-key",
      ""
    ].join("\n"));
    expect(database.connection.prepare("SELECT status FROM publishes WHERE id = ?").get(publicationId))
      .toEqual({ status: "succeeded" });

    database.close();
  });

  it("persists command stdout and stderr when publication fails", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-"));
    const config = loadConfig({ DATA_DIR: dataDirectory });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const publicationId = repository.createPublication("bookworm");
    const publisher = new RepreproPublisher(database.connection, config, {
      comparator: new LexicalComparator(),
      command: async () => {
        throw new CommandError("Command failed: reprepro", "stdout details", "stderr details", 2);
      }
    });

    await expect(publisher.publishExisting(publicationId, "bookworm")).rejects.toThrow("Command failed: reprepro");

    const publication = database.connection.prepare(
      "SELECT status, output FROM publishes WHERE id = ?"
    ).get(publicationId) as { status: string; output: string };
    expect(publication.status).toBe("failed");
    expect(publication.output).toContain("stdout details");
    expect(publication.output).toContain("stderr details");

    database.close();
  });

  it("does not republish a package already present in the repository", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-"));
    const config = loadConfig({ DATA_DIR: dataDirectory });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [build] = repository.createBuilds({ packageId: packageRecord.id, distributions: ["trixie"] });
    const artifactPath = path.join(config.artifactsDirectory, "example_1.0_amd64.deb");
    const publishedPath = path.join(
      config.repositoriesDirectory,
      "debian",
      "trixie",
      "pool",
      "main",
      "e",
      "example",
      "example_1.0_amd64.deb"
    );
    await fs.mkdir(path.dirname(publishedPath), { recursive: true });
    await fs.mkdir(config.artifactsDirectory, { recursive: true });
    await fs.writeFile(artifactPath, "package");
    await fs.writeFile(publishedPath, "already published");
    database.connection.prepare("UPDATE builds SET status = 'succeeded' WHERE id = ?").run(build.id);
    database.connection.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(build.id, "example", "1.0", "amd64", artifactPath, "sha", new Date().toISOString());

    const calls: string[][] = [];
    const publisher = new RepreproPublisher(database.connection, config, {
      comparator: new LexicalComparator(),
      command: async (_command, args) => {
        calls.push(args);
        return { stdout: "", stderr: "", exitCode: 0 };
      }
    });
    const publicationId = repository.createPublication("trixie");
    const result = await publisher.publishExisting(publicationId, "trixie");

    expect(result.candidates).toHaveLength(1);
    expect(result.output).toContain("Skipped 1 already published package(s)");
    expect(calls).toEqual([
      ["-b", path.join(config.repositoriesDirectory, "debian", "trixie"), "check"],
      ["-b", path.join(config.repositoriesDirectory, "debian", "trixie"), "checkpool"]
    ]);

    database.close();
  });

  it("removes artifacts fully replaced by a newer build", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "publisher-"));
    const config = loadConfig({ DATA_DIR: dataDirectory });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [oldBuild] = repository.createBuilds({ packageId: packageRecord.id, distributions: ["trixie"] });
    const [newBuild] = repository.createBuilds({ packageId: packageRecord.id, distributions: ["trixie"] });
    const oldArtifact = path.join(config.artifactsDirectory, `build-${oldBuild.id}`, "example_1.0_amd64.deb");
    const newArtifact = path.join(config.artifactsDirectory, `build-${newBuild.id}`, "example_2.0_amd64.deb");
    await fs.mkdir(path.dirname(oldArtifact), { recursive: true });
    await fs.mkdir(path.dirname(newArtifact), { recursive: true });
    await fs.writeFile(oldArtifact, "old");
    await fs.writeFile(newArtifact, "new");
    database.connection.prepare("UPDATE builds SET status = 'succeeded' WHERE id IN (?, ?)").run(oldBuild.id, newBuild.id);
    const insert = database.connection.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insert.run(oldBuild.id, "example", "1.0", "amd64", oldArtifact, "old", new Date().toISOString());
    insert.run(newBuild.id, "example", "2.0", "amd64", newArtifact, "new", new Date().toISOString());
    const publisher = new RepreproPublisher(database.connection, config, {
      comparator: new LexicalComparator(),
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 })
    });

    await publisher.publishExisting(repository.createPublication("trixie"), "trixie");

    await expect(fs.stat(oldArtifact)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(path.dirname(oldArtifact))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(newArtifact)).resolves.toBeDefined();

    database.close();
  });
});
