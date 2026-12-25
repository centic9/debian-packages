import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { DomainRepository, initializeDomain } from "../domain/repository.js";
import { openDatabase } from "../storage/database.js";
import type { RemoteBuildClient, RemoteRunStatus } from "./github-actions.js";
import type { BuildExecutionResult } from "./local-executor.js";
import type { PackageMetadataReader } from "./package-metadata.js";
import { RemoteBuildWorker } from "./remote-worker.js";

class FakeRemoteClient implements RemoteBuildClient {
  async dispatch(): Promise<{ dispatchedAt: string; runId: number }> {
    return { dispatchedAt: new Date().toISOString(), runId: 42 };
  }

  async findRun(): Promise<number> {
    return 42;
  }

  async getRunStatus(): Promise<RemoteRunStatus> {
    return { status: "completed", conclusion: "success", headSha: null };
  }

  async downloadArtifacts(
    _build: Parameters<RemoteBuildClient["downloadArtifacts"]>[0],
    _runId: number,
    targetDirectory: string
  ): Promise<BuildExecutionResult> {
    const packagePath = path.join(targetDirectory, "example.deb");
    await fs.mkdir(targetDirectory, { recursive: true });
    await fs.writeFile(packagePath, "remote package");
    return {
      resolvedCommit: "abcdef0123456789abcdef0123456789abcdef01",
      packageFiles: [packagePath],
      log: "remote build completed"
    };
  }
}

class FailingDispatchClient extends FakeRemoteClient {
  async dispatch(): Promise<{ dispatchedAt: string; runId: number }> {
    throw new Error("GITHUB_TOKEN is required for GitHub Actions builds");
  }
}

class FakeMetadataReader implements PackageMetadataReader {
  async read(): Promise<{ packageName: string; version: string; architecture: string }> {
    return { packageName: "example", version: "2.0", architecture: "amd64" };
  }
}

describe("RemoteBuildWorker", () => {
  it("writes dispatch failures and their stack traces to the build log", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "remote-worker-"));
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
    const worker = new RemoteBuildWorker(database.connection, config, {
      client: new FailingDispatchClient(),
      workerId: "test-remote-worker"
    });

    expect(await worker.runOnce()).toBe(true);

    const log = await fs.readFile(path.join(config.logsDirectory, `build-${build.id}.log`), "utf8");
    expect(log).toContain(`[remote-worker] Build ${build.id} (example) dispatch failed`);
    expect(log).toContain("Error: GITHUB_TOKEN is required for GitHub Actions builds");
    expect(log).toContain("at FailingDispatchClient.dispatch");
    expect(database.connection.prepare("SELECT status, failure_message FROM builds WHERE id = ?").get(build.id))
      .toEqual({
        status: "failed",
        failure_message: "GITHUB_TOKEN is required for GitHub Actions builds"
      });

    database.close();
  });

  it("dispatches and then synchronizes a successful GitHub Actions build", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "remote-worker-"));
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
    const worker = new RemoteBuildWorker(database.connection, config, {
      client: new FakeRemoteClient(),
      metadataReader: new FakeMetadataReader(),
      workerId: "test-remote-worker"
    });

    expect(await worker.runOnce()).toBe(true);
    expect(database.connection.prepare(
      "SELECT status, remote_status, remote_run_id FROM builds WHERE id = ?"
    ).get(build.id)).toEqual({
      status: "running",
      remote_status: "dispatched",
      remote_run_id: "42"
    });

    expect(await worker.runOnce()).toBe(true);
    expect(database.connection.prepare(
      "SELECT status, remote_run_id, remote_status, resolved_commit FROM builds WHERE id = ?"
    ).get(build.id)).toEqual({
      status: "succeeded",
      remote_run_id: "42",
      remote_status: "success",
      resolved_commit: "abcdef0123456789abcdef0123456789abcdef01"
    });
    expect(database.connection.prepare(
      "SELECT package_name, version FROM build_outputs WHERE build_id = ?"
    ).all(build.id)).toEqual([{ package_name: "example", version: "2.0" }]);

    database.close();
  });

  it("recovers a remote build incorrectly expired by the local worker", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "remote-worker-"));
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
    const dispatchedAt = new Date(Date.now() - 1000).toISOString();
    database.connection.prepare(
      `UPDATE builds
       SET status = 'failed', failure_message = 'Worker lease expired',
           remote_status = 'dispatched', remote_dispatched_at = ?
       WHERE id = ?`
    ).run(dispatchedAt, build.id);

    const worker = new RemoteBuildWorker(database.connection, config, {
      client: new FakeRemoteClient(),
      metadataReader: new FakeMetadataReader(),
      workerId: "test-remote-worker"
    });

    expect(await worker.runOnce()).toBe(true);
    expect(database.connection.prepare(
      "SELECT status, failure_message, remote_run_id FROM builds WHERE id = ?"
    ).get(build.id)).toEqual({
      status: "succeeded",
      failure_message: null,
      remote_run_id: "42"
    });

    database.close();
  });

  it("synchronizes all active remote builds in one pass", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "remote-worker-"));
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
    const builds = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm", "trixie"],
      executor: "github-actions"
    });
    const dispatchedAt = new Date(Date.now() - 1000).toISOString();
    const update = database.connection.prepare(
      `UPDATE builds
       SET status = 'running', remote_run_id = ?, remote_dispatched_at = ?,
           remote_status = 'dispatched', claimed_by = ?, claimed_at = ?
       WHERE id = ?`
    );
    for (const build of builds) {
      update.run(String(build.id + 100), dispatchedAt, "remote-worker", dispatchedAt, build.id);
    }

    const worker = new RemoteBuildWorker(database.connection, config, {
      client: new FakeRemoteClient(),
      metadataReader: new FakeMetadataReader(),
      workerId: "test-remote-worker"
    });

    expect(await worker.runOnce()).toBe(true);
    expect(database.connection.prepare(
      "SELECT status FROM builds WHERE id IN (?, ?) ORDER BY id"
    ).all(builds[0].id, builds[1].id)).toEqual([
      { status: "succeeded" },
      { status: "succeeded" }
    ]);

    database.close();
  });
});
