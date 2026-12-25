import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { LogAnalyzer } from "../analysis/log-analyzer.js";
import type { AppConfig } from "../config.js";
import { DomainRepository, type BuildWorkItem } from "../domain/repository.js";
import { ensureStorageDirectories } from "../storage/filesystem.js";
import {
  LocalDebcraftExecutor,
  LocalSbuildExecutor,
  type BuildExecutionResult,
  type LocalBuildExecutor
} from "./local-executor.js";
import {
  DpkgPackageMetadataReader,
  type PackageMetadata,
  type PackageMetadataReader
} from "./package-metadata.js";

export interface BuildWorkerOptions {
  executor?: LocalBuildExecutor;
  sbuildExecutor?: LocalBuildExecutor;
  metadataReader?: PackageMetadataReader;
  workerId?: string;
  now?: () => Date;
}

export class BuildWorker {
  private readonly repository: DomainRepository;
  private readonly executor: LocalBuildExecutor;
  private readonly sbuildExecutor: LocalBuildExecutor;
  private readonly metadataReader: PackageMetadataReader;
  private readonly workerId: string;
  private readonly now: () => Date;

  constructor(
    private readonly database: DatabaseSync,
    private readonly config: AppConfig,
    options: BuildWorkerOptions = {}
  ) {
    this.repository = new DomainRepository(database, config);
    this.executor = options.executor ?? new LocalDebcraftExecutor(config);
    this.sbuildExecutor = options.sbuildExecutor ?? new LocalSbuildExecutor();
    this.metadataReader = options.metadataReader ?? new DpkgPackageMetadataReader();
    this.workerId = options.workerId ?? `worker-${process.pid}`;
    this.now = options.now ?? (() => new Date());
  }

  async runOnce(): Promise<boolean> {
    await ensureStorageDirectories(this.config);
    this.recoverStaleBuilds();
    const build = this.claimNextBuild();
    if (!build) {
      return false;
    }

    const workspace = path.join(this.config.workspacesDirectory, `${build.id}-${build.attempts}`);
    const logPath = path.join(this.config.logsDirectory, `build-${build.id}.log`);
    await fs.mkdir(workspace, { recursive: true });
    const liveLog = new LiveBuildLog(logPath);
    await liveLog.open();

    try {
      const result = await this.executorFor(build.executor).execute({
        build,
        workspace,
        onOutput: (chunk) => liveLog.append(chunk)
      });
      await liveLog.flush();
      await this.completeBuild(build, result, logPath);
    } catch (error: unknown) {
      await liveLog.flush();
      const message = error instanceof Error ? error.message : "Build failed";
      const details = formatFailure(`[build-worker] Build ${build.id} (${build.packageName}) failed`, error);
      console.error(details);
      const existingLog = await fs.readFile(logPath, "utf8");
      await this.failBuild(
        build.id,
        build.packageName,
        message,
        logPath,
        existingLog ? `${existingLog}\n${details}\n` : details
      );
    } finally {
      if (!this.config.keepWorkspaces) {
        await fs.rm(workspace, { recursive: true, force: true });
      }
    }
    return true;
  }

  private claimNextBuild(): (BuildWorkItem & { attempts: number }) | undefined {
    const now = this.now().toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare(
        `SELECT b.id, b.package_id, p.name AS package_name, p.provider, p.repository, p.ref AS source_ref,
                b.distribution_code, b.architecture, b.requested_ref, b.resolved_commit, b.debcraft_ref,
                b.executor, b.status, b.failure_message, b.remote_run_id, b.created_at, b.updated_at, b.attempts
         FROM builds b JOIN packages p ON p.id = b.package_id
         WHERE b.status = 'queued' AND b.executor IN ('local', 'sbuild')
         ORDER BY b.created_at, b.id LIMIT 1`
      ).get() as unknown as ClaimRow | undefined;
      if (!row) {
        this.database.exec("COMMIT");
        return undefined;
      }
      this.database.prepare(
        `UPDATE builds
         SET status = 'running', attempts = attempts + 1, claimed_by = ?, claimed_at = ?,
             started_at = ?, updated_at = ?, failure_message = NULL, log_path = ?
         WHERE id = ? AND status = 'queued'`
      ).run(
        this.workerId,
        now,
        now,
        now,
        path.join(this.config.logsDirectory, `build-${row.id}.log`),
        row.id
      );
      this.database.exec("COMMIT");
      logBuildState(
        "build-worker",
        row.id,
        row.package_name,
        "queued",
        "running",
        `attempt ${row.attempts + 1}`
      );
      return {
        ...toBuildWorkItem(row),
        attempts: row.attempts + 1,
        status: "running"
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private recoverStaleBuilds(): void {
    const now = this.now();
    const threshold = new Date(now.getTime() - this.config.workerLeaseSeconds * 1000).toISOString();
    const staleBuilds = this.database.prepare(
      `SELECT b.id, b.attempts, p.name AS package_name
       FROM builds b JOIN packages p ON p.id = b.package_id
       WHERE b.status = 'running' AND b.executor IN ('local', 'sbuild') AND b.claimed_at < ?`
    ).all(threshold) as Array<{ id: number; attempts: number; package_name: string }>;
    this.database.prepare(
      `UPDATE builds
       SET status = CASE WHEN attempts < ? THEN 'queued' ELSE 'failed' END,
           claimed_by = NULL, claimed_at = NULL, updated_at = ?,
           failure_message = CASE WHEN attempts < ? THEN NULL ELSE 'Worker lease expired' END
       WHERE status = 'running' AND executor IN ('local', 'sbuild') AND claimed_at < ?`
    ).run(this.config.maxBuildAttempts, now.toISOString(), this.config.maxBuildAttempts, threshold);
    for (const build of staleBuilds) {
      logBuildState(
        "build-worker",
        build.id,
        build.package_name,
        "running",
        build.attempts < this.config.maxBuildAttempts ? "queued" : "failed",
        "worker lease expired"
      );
    }
  }

  private executorFor(executor: string): LocalBuildExecutor {
    return executor === "sbuild" ? this.sbuildExecutor : this.executor;
  }

  private async completeBuild(
    build: BuildWorkItem & { attempts: number },
    result: BuildExecutionResult,
    logPath: string
  ): Promise<void> {
    await persistSuccessfulBuild(
      this.database,
      this.config,
      this.metadataReader,
      build.id,
      result,
      logPath,
      this.now()
    );
    logBuildState("build-worker", build.id, build.packageName, "running", "succeeded");
  }

  private async failBuild(
    buildId: number,
    packageName: string,
    message: string,
    logPath: string,
    details: string
  ): Promise<void> {
    await persistFailedBuild(this.database, buildId, message, logPath, this.now(), details);
    logBuildState("build-worker", buildId, packageName, "running", "failed");
  }
}

interface ClaimRow {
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
  created_at: string;
  updated_at: string;
  attempts: number;
}

function toBuildWorkItem(row: ClaimRow): BuildWorkItem {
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
    updatedAt: row.updated_at
  };
}

async function sha256(filePath: string): Promise<string> {
  const crypto = await import("node:crypto");
  const contents = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(contents).digest("hex");
}

export async function persistSuccessfulBuild(
  database: DatabaseSync,
  config: AppConfig,
  metadataReader: PackageMetadataReader,
  buildId: number,
  result: BuildExecutionResult,
  logPath: string,
  nowDate = new Date()
): Promise<void> {
  const artifactDirectory = path.join(config.artifactsDirectory, `build-${buildId}`);
  await fs.mkdir(artifactDirectory, { recursive: true });
  const outputRows: Array<PackageMetadata & { filePath: string; sha256: string }> = [];
  for (const sourcePath of result.packageFiles) {
    const targetPath = path.join(artifactDirectory, path.basename(sourcePath));
    await fs.copyFile(sourcePath, targetPath);
    const metadata = await metadataReader.read(targetPath);
    const checksum = await sha256(targetPath);
    outputRows.push({ ...metadata, filePath: targetPath, sha256: checksum });
  }

  await fs.writeFile(logPath, result.log, "utf8");
  const now = nowDate.toISOString();
  database.exec("BEGIN");
  try {
    const insert = database.prepare(
      `INSERT INTO build_outputs
       (build_id, package_name, version, architecture, file_path, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const output of outputRows) {
      insert.run(buildId, output.packageName, output.version, output.architecture, output.filePath, output.sha256, now);
    }
    database.prepare(
      `UPDATE builds
       SET status = 'succeeded', resolved_commit = ?, completed_at = ?, updated_at = ?,
           claimed_by = NULL, claimed_at = NULL, log_path = ?, failure_message = NULL
       WHERE id = ?`
    ).run(result.resolvedCommit, now, now, logPath, buildId);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  new LogAnalyzer(database).persist(buildId, result.log, nowDate);
}

export async function persistFailedBuild(
  database: DatabaseSync,
  buildId: number,
  message: string,
  logPath: string,
  nowDate = new Date(),
  logOutput = message
): Promise<void> {
  await fs.writeFile(logPath, logOutput, "utf8");
  const now = nowDate.toISOString();
  database.prepare(
    `UPDATE builds SET status = 'failed', completed_at = ?, updated_at = ?, claimed_by = NULL,
     claimed_at = NULL, log_path = ?, failure_message = ? WHERE id = ?`
  ).run(now, now, logPath, message, buildId);
  new LogAnalyzer(database).persist(buildId, logOutput, nowDate);
}

export function formatFailure(prefix: string, error: unknown): string {
  const details = error instanceof Error ? error.stack ?? error.message : String(error);
  return `${prefix}: ${details}`;
}

export function logBuildState(
  worker: string,
  buildId: number,
  packageName: string,
  previousState: string,
  nextState: string,
  details?: string
): void {
  const suffix = details ? ` (${details})` : "";
  console.info(
    `[${worker}] Build ${buildId} (${packageName}) state ${previousState} -> ${nextState}${suffix}`
  );
}

class LiveBuildLog {
  private pending = Promise.resolve();

  constructor(private readonly path: string) {}

  async open(): Promise<void> {
    await fs.writeFile(this.path, "", "utf8");
  }

  append(chunk: string): void {
    this.pending = this.pending.then(() => fs.appendFile(this.path, chunk, "utf8"));
  }

  async flush(): Promise<void> {
    await this.pending;
  }
}
