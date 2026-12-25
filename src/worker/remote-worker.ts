import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "../config.js";
import { DomainError, type BuildWorkItem } from "../domain/repository.js";
import { ensureStorageDirectories } from "../storage/filesystem.js";
import {
  formatFailure,
  logBuildState,
  persistFailedBuild,
  persistSuccessfulBuild
} from "./build-worker.js";
import {
  GitHubActionsClient,
  type RemoteBuildClient
} from "./github-actions.js";
import type { PackageMetadataReader } from "./package-metadata.js";
import { DpkgPackageMetadataReader } from "./package-metadata.js";

interface RemoteWorkerOptions {
  client?: RemoteBuildClient;
  metadataReader?: PackageMetadataReader;
  workerId?: string;
  now?: () => Date;
}

export class RemoteBuildWorker {
  private readonly client: RemoteBuildClient;
  private readonly metadataReader: PackageMetadataReader;
  private readonly workerId: string;
  private readonly now: () => Date;

  constructor(
    private readonly database: DatabaseSync,
    private readonly config: AppConfig,
    options: RemoteWorkerOptions = {}
  ) {
    this.client = options.client ?? new GitHubActionsClient(config);
    this.metadataReader = options.metadataReader ?? new DpkgPackageMetadataReader();
    this.workerId = options.workerId ?? `remote-worker-${process.pid}`;
    this.now = options.now ?? (() => new Date());
  }

  async runOnce(): Promise<boolean> {
    await ensureStorageDirectories(this.config);
    this.recoverExpiredRemoteBuilds();
    const queued = this.claimQueuedBuild();
    if (queued) {
      await this.dispatch(queued);
      return true;
    }

    const activeBuilds = this.findActiveBuilds();
    if (activeBuilds.length === 0) {
      return false;
    }
    for (const activeBuild of activeBuilds) {
      try {
        await this.synchronize(activeBuild);
      } catch (error: unknown) {
        // A transient GitHub API failure must not stop other active builds
        // from being synchronized or turn a long-running build into failure.
        console.error(formatFailure(
          `[remote-worker] Build ${activeBuild.id} (${activeBuild.packageName}) synchronization attempt failed`,
          error
        ));
      }
    }
    return true;
  }

  private recoverExpiredRemoteBuilds(): void {
    const now = this.now().toISOString();
    const staleBuilds = this.database.prepare(
      `SELECT id FROM builds
       WHERE status = 'failed' AND executor = 'github-actions'
         AND failure_message = 'Worker lease expired'
         AND remote_status IN ('dispatching', 'dispatched', 'running')
         AND remote_dispatched_at IS NOT NULL`
    ).all() as Array<{ id: number }>;
    if (staleBuilds.length === 0) {
      return;
    }
    this.database.prepare(
      `UPDATE builds
       SET status = 'running', claimed_by = ?, claimed_at = ?, updated_at = ?,
           failure_message = NULL
       WHERE status = 'failed' AND executor = 'github-actions'
         AND failure_message = 'Worker lease expired'
         AND remote_status IN ('dispatching', 'dispatched', 'running')
         AND remote_dispatched_at IS NOT NULL`
    ).run(this.workerId, now, now);
    for (const build of staleBuilds) {
      const packageName = this.packageNameFor(build.id);
      logBuildState(
        "remote-worker",
        build.id,
        packageName,
        "failed",
        "running",
        "recovering remote dispatch"
      );
    }
  }

  async synchronizeBuild(buildId: number): Promise<void> {
    const active = this.findActiveBuild(buildId);
    if (!active) {
      throw new DomainError(
        409,
        `Build ${buildId} (${this.packageNameFor(buildId)}) is not an active GitHub Actions build`
      );
    }
    await this.synchronize(active);
  }

  private packageNameFor(buildId: number): string {
    const row = this.database.prepare(
      "SELECT p.name FROM builds b JOIN packages p ON p.id = b.package_id WHERE b.id = ?"
    ).get(buildId) as { name: string } | undefined;
    return row?.name ?? "unknown";
  }

  private claimQueuedBuild(): RemoteBuildWorkItem | undefined {
    const now = this.now().toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare(
        `SELECT b.id, b.package_id, p.name AS package_name, p.provider, p.repository, p.ref AS source_ref,
                b.distribution_code, b.architecture, b.requested_ref, b.resolved_commit, b.debcraft_ref,
                b.executor, b.status, b.failure_message, b.remote_run_id, b.remote_dispatched_at, b.remote_status,
                b.created_at, b.updated_at, b.attempts
         FROM builds b JOIN packages p ON p.id = b.package_id
         WHERE b.status = 'queued' AND b.executor = 'github-actions'
         ORDER BY b.created_at, b.id LIMIT 1`
      ).get() as unknown as RemoteBuildRow | undefined;
      if (!row) {
        this.database.exec("COMMIT");
        return undefined;
      }
      this.database.prepare(
        `UPDATE builds
         SET status = 'running', attempts = attempts + 1, claimed_by = ?, claimed_at = ?,
             started_at = ?, updated_at = ?, remote_status = 'dispatching',
             failure_message = NULL, log_path = ?, remote_dispatched_at = ?
         WHERE id = ? AND status = 'queued'`
      ).run(
        this.workerId,
        now,
        now,
        now,
        path.join(this.config.logsDirectory, `build-${row.id}.log`),
        now,
        row.id
      );
      this.database.exec("COMMIT");
      logBuildState("remote-worker", row.id, row.package_name, "queued", "running", "remote dispatching");
      return { ...toBuildWorkItem(row), attempts: row.attempts + 1 };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private async dispatch(build: RemoteBuildWorkItem): Promise<void> {
    const logPath = path.join(this.config.logsDirectory, `build-${build.id}.log`);
    try {
      const dispatched = await this.client.dispatch(build);
      this.database.prepare(
        `UPDATE builds SET remote_dispatched_at = ?, remote_run_id = ?, remote_status = 'dispatched',
         updated_at = ? WHERE id = ?`
      ).run(
        dispatched.dispatchedAt,
        dispatched.runId === undefined ? null : String(dispatched.runId),
        this.now().toISOString(),
        build.id
      );
      await fs.writeFile(
        logPath,
        `Dispatched GitHub Actions build ${build.id} (${build.packageName})\n`,
        "utf8"
      );
      logBuildState("remote-worker", build.id, build.packageName, "dispatching", "dispatched");
    } catch (error: unknown) {
      const details = formatFailure(
        `[remote-worker] Build ${build.id} (${build.packageName}) dispatch failed`,
        error
      );
      console.error(details);
      await persistFailedBuild(
        this.database,
        build.id,
        error instanceof Error ? error.message : "GitHub Actions dispatch failed",
        logPath,
        this.now(),
        details
      );
      logBuildState("remote-worker", build.id, build.packageName, "running", "failed");
    }
  }

  private findActiveBuild(buildId?: number): RemoteBuildWorkItem | undefined {
    return this.findActiveBuilds(buildId)[0];
  }

  private findActiveBuilds(buildId?: number): RemoteBuildWorkItem[] {
    const row = this.database.prepare(
      `SELECT b.id, b.package_id, p.name AS package_name, p.provider, p.repository, p.ref AS source_ref,
              b.distribution_code, b.architecture, b.requested_ref, b.resolved_commit, b.debcraft_ref,
              b.executor, b.status, b.remote_run_id, b.remote_dispatched_at, b.remote_status,
              b.created_at, b.updated_at, b.attempts
       FROM builds b JOIN packages p ON p.id = b.package_id
       WHERE b.status = 'running' AND b.executor = 'github-actions'
         AND (? IS NULL OR b.id = ?)
       ORDER BY b.updated_at, b.id`
    ).all(buildId ?? null, buildId ?? null) as unknown as RemoteBuildRow[];
    return row.map((item) => ({ ...toBuildWorkItem(item), attempts: item.attempts }));
  }

  private async synchronize(build: RemoteBuildWorkItem): Promise<void> {
    let runId = build.remoteRunId ? Number(build.remoteRunId) : undefined;
    if (!runId && build.remoteDispatchedAt) {
      runId = await this.client.findRun(build, build.remoteDispatchedAt);
      if (runId) {
        this.database.prepare(
          "UPDATE builds SET remote_run_id = ?, remote_status = 'running', updated_at = ? WHERE id = ?"
        ).run(String(runId), this.now().toISOString(), build.id);
        logBuildState(
          "remote-worker",
          build.id,
          build.packageName,
          build.remoteStatus ?? "dispatched",
          "running"
        );
      }
    }
    if (!runId) {
      return;
    }

    const status = await this.client.getRunStatus(runId);
    const nextRemoteStatus = status.status === "completed" ? status.conclusion ?? "unknown" : status.status;
    this.database.prepare(
      "UPDATE builds SET remote_status = ?, updated_at = ? WHERE id = ?"
    ).run(nextRemoteStatus, this.now().toISOString(), build.id);
    if (build.remoteStatus !== nextRemoteStatus) {
      logBuildState(
        "remote-worker",
        build.id,
        build.packageName,
        build.remoteStatus ?? "unknown",
        nextRemoteStatus,
        "remote status"
      );
    }
    if (status.status !== "completed") {
      return;
    }

    const logPath = path.join(this.config.logsDirectory, `build-${build.id}.log`);
    if (status.conclusion !== "success") {
      await persistFailedBuild(
        this.database,
        build.id,
        `GitHub Actions run ${runId} completed with conclusion ${status.conclusion ?? "unknown"}`,
        logPath,
        this.now()
      );
      logBuildState(
        "remote-worker",
        build.id,
        build.packageName,
        "running",
        "failed",
        `GitHub Actions conclusion ${status.conclusion ?? "unknown"}`
      );
      return;
    }

    const workspace = path.join(this.config.workspacesDirectory, `remote-${build.id}-${build.attempts}`);
    try {
      const result = await this.client.downloadArtifacts(build, runId, workspace);
      await persistSuccessfulBuild(
        this.database,
        this.config,
        this.metadataReader,
        build.id,
        result,
        logPath,
        this.now()
      );
      this.database.prepare(
        "UPDATE builds SET remote_status = 'success', remote_run_id = ?, updated_at = ? WHERE id = ?"
      ).run(String(runId), this.now().toISOString(), build.id);
      logBuildState("remote-worker", build.id, build.packageName, "running", "succeeded");
    } catch (error: unknown) {
      const details = formatFailure(
        `[remote-worker] Build ${build.id} (${build.packageName}) synchronization failed`,
        error
      );
      console.error(details);
      await persistFailedBuild(
        this.database,
        build.id,
        error instanceof Error ? error.message : "GitHub Actions artifact download failed",
        logPath,
        this.now(),
        details
      );
      logBuildState("remote-worker", build.id, build.packageName, "running", "failed");
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  }
}

interface RemoteBuildWorkItem extends BuildWorkItem {
  attempts: number;
  remoteDispatchedAt: string | null;
  remoteStatus: string | null;
}

interface RemoteBuildRow {
  id: number;
  package_id: number;
  package_name: string;
  provider: BuildWorkItem["provider"];
  repository: string;
  source_ref: string;
  distribution_code: string;
  architecture: string;
  requested_ref: string;
  resolved_commit: string | null;
  debcraft_ref: string | null;
  executor: string;
  status: string;
  failure_message: string | null;
  remote_run_id: string | null;
  remote_dispatched_at: string | null;
  remote_status: string | null;
  created_at: string;
  updated_at: string;
  attempts: number;
}

function toBuildWorkItem(row: RemoteBuildRow): RemoteBuildWorkItem {
  return {
    id: row.id,
    packageId: row.package_id,
    packageName: row.package_name,
    provider: row.provider,
    repository: row.repository,
    sourceRef: row.source_ref,
    distribution: row.distribution_code,
    architecture: row.architecture,
    requestedRef: row.requested_ref,
    resolvedCommit: row.resolved_commit,
    debcraftRef: row.debcraft_ref,
    executor: row.executor,
    status: row.status,
    version: null,
    failureMessage: row.failure_message,
    remoteRunId: row.remote_run_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    attempts: row.attempts,
    remoteDispatchedAt: row.remote_dispatched_at,
    remoteStatus: row.remote_status
  };
}
