import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { DomainRepository, initializeDomain } from "../domain/repository.js";
import { openDatabase } from "../storage/database.js";
import type {
  BuildExecutionRequest,
  BuildExecutionResult,
  LocalBuildExecutor
} from "./local-executor.js";
import { BuildWorker } from "./build-worker.js";
import type { PackageMetadataReader } from "./package-metadata.js";

class FakeExecutor implements LocalBuildExecutor {
  async execute(request: BuildExecutionRequest): Promise<BuildExecutionResult> {
    const packagePath = path.join(request.workspace, "example_1.0_amd64.deb");
    await fs.writeFile(packagePath, "fake debian package");
    return {
      resolvedCommit: "0123456789abcdef0123456789abcdef01234567",
      packageFiles: [packagePath],
      log: "fake build completed"
    };
  }
}

class FakeMetadataReader implements PackageMetadataReader {
  async read(): Promise<{ packageName: string; version: string; architecture: string }> {
    return {
      packageName: "example",
      version: "1.0",
      architecture: "amd64"
    };
  }
}

describe("BuildWorker", () => {
  it("does not expire a remote build while recovering local worker leases", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "build-worker-"));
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
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"],
      executor: "github-actions"
    });
    const now = new Date("2026-12-23T12:00:00.000Z");
    database.connection.prepare(
      `UPDATE builds
       SET status = 'running', claimed_at = ?, claimed_by = ?, remote_status = 'dispatched',
           remote_dispatched_at = ?
       WHERE id = ?`
    ).run(
      new Date(now.getTime() - config.workerLeaseSeconds * 1000 - 1).toISOString(),
      "remote-worker",
      new Date(now.getTime() - 1000).toISOString(),
      build.id
    );

    const worker = new BuildWorker(database.connection, config, {
      now: () => now,
      workerId: "local-worker"
    });
    expect(await worker.runOnce()).toBe(false);
    expect(database.connection.prepare(
      "SELECT status, failure_message, remote_status FROM builds WHERE id = ?"
    ).get(build.id)).toEqual({
      status: "running",
      failure_message: null,
      remote_status: "dispatched"
    });

    database.close();
  });

  it("writes executor output while a build is still running", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "build-worker-"));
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
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"]
    });
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    let resolveOutput!: () => void;
    const outputAvailable = new Promise<void>((resolve) => {
      resolveOutput = resolve;
    });
    const executor: LocalBuildExecutor = {
      execute: async (request) => {
        request.onOutput?.("debcraft: build started\n");
        resolveOutput();
        await started;
        const packagePath = path.join(request.workspace, "example_1.0_amd64.deb");
        await fs.writeFile(packagePath, "fake debian package");
        return {
          resolvedCommit: "0123456789abcdef0123456789abcdef01234567",
          packageFiles: [packagePath],
          log: "debcraft: build started\n"
        };
      }
    };
    const runPromise = new BuildWorker(database.connection, config, {
      executor,
      metadataReader: new FakeMetadataReader(),
      workerId: "test-worker"
    }).runOnce();

    await outputAvailable;
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(fs.readFile(path.join(config.logsDirectory, `build-${build.id}.log`), "utf8"))
      .resolves.toContain("debcraft: build started");
    release();
    await runPromise;

    database.close();
  });

  it("claims a queued build, stores its artifact metadata, and completes it", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "build-worker-"));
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
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"]
    });

    const worker = new BuildWorker(database.connection, config, {
      executor: new FakeExecutor(),
      metadataReader: new FakeMetadataReader(),
      workerId: "test-worker"
    });
    expect(await worker.runOnce()).toBe(true);

    const storedBuild = database.connection.prepare(
      "SELECT status, attempts, resolved_commit, log_path FROM builds WHERE id = ?"
    ).get(build.id) as unknown as {
      status: string;
      attempts: number;
      resolved_commit: string;
      log_path: string;
    };
    expect(storedBuild).toMatchObject({
      status: "succeeded",
      attempts: 1,
      resolved_commit: "0123456789abcdef0123456789abcdef01234567"
    });
    expect(storedBuild.log_path).toBe(path.join(config.logsDirectory, `build-${build.id}.log`));
    await expect(fs.stat(path.join(config.workspacesDirectory, `${build.id}-1`))).resolves.toBeDefined();
    expect(database.connection.prepare("SELECT package_name, version, architecture FROM build_outputs WHERE build_id = ?").all(build.id))
      .toEqual([{ package_name: "example", version: "1.0", architecture: "amd64" }]);
    expect(await fs.readFile(storedBuild.log_path, "utf8")).toBe("fake build completed");

    config.keepWorkspaces = false;
    const [cleanupBuild] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["trixie"]
    });
    expect(await worker.runOnce()).toBe(true);
    await expect(fs.stat(path.join(config.workspacesDirectory, `${cleanupBuild.id}-1`))).rejects.toMatchObject({
      code: "ENOENT"
    });

    database.close();
  });

  it("records failed executor runs and leaves the queue empty", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "build-worker-"));
    const config = loadConfig({ DATA_DIR: dataDirectory });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "codeberg",
      repository: "owner/example",
      ref: "main"
    });
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"]
    });
    const worker = new BuildWorker(database.connection, config, {
      executor: {
        execute: async () => {
          throw new Error("debcraft failed");
        }
      },
      workerId: "test-worker"
    });

    expect(await worker.runOnce()).toBe(true);
    expect(database.connection.prepare("SELECT status, failure_message FROM builds WHERE id = ?").get(build.id))
      .toEqual({ status: "failed", failure_message: "debcraft failed" });
    expect(repository.getBuild(build.id).failureMessage).toBe("debcraft failed");
    expect(await worker.runOnce()).toBe(false);

    database.close();
  });

  it("does not claim GitHub Actions builds", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "build-worker-"));
    const config = loadConfig({ DATA_DIR: dataDirectory });
    const database = openDatabase(":memory:");
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "remote-example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"],
      executor: "github-actions"
    });
    const worker = new BuildWorker(database.connection, config, {
      executor: new FakeExecutor(),
      metadataReader: new FakeMetadataReader()
    });

    expect(await worker.runOnce()).toBe(false);
    expect(database.connection.prepare("SELECT status, attempts FROM builds WHERE id = ?").get(build.id))
      .toEqual({ status: "queued", attempts: 0 });

    database.close();
  });

  it("routes sbuild builds to the sbuild executor", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "build-worker-"));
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
    const [build] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["trixie"],
      executor: "sbuild"
    });
    let sbuildCalled = false;
    const worker = new BuildWorker(database.connection, config, {
      executor: {
        execute: async () => {
          throw new Error("debcraft executor should not be used");
        }
      },
      sbuildExecutor: {
        execute: async (request) => {
          sbuildCalled = true;
          const packagePath = path.join(request.workspace, "example_1.0_amd64.deb");
          await fs.writeFile(packagePath, "fake debian package");
          return {
            resolvedCommit: "0123456789abcdef0123456789abcdef01234567",
            packageFiles: [packagePath],
            log: "sbuild completed"
          };
        }
      },
      metadataReader: new FakeMetadataReader(),
      workerId: "test-worker"
    });

    expect(await worker.runOnce()).toBe(true);
    expect(sbuildCalled).toBe(true);
    expect(repository.getBuild(build.id).status).toBe("succeeded");

    database.close();
  });
});
