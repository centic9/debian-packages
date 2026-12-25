import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "../config.js";
import { getSourceProvider, isSourceProvider, validateSourceLocation, type SourceProvider } from "./providers.js";

export interface PackageRecord {
  id: number;
  name: string;
  provider: SourceProvider;
  repository: string;
  ref: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  cloneUrl: string;
  sourceUrl: string;
}

export interface PackageInput {
  name: string;
  provider: string;
  repository: string;
  ref: string;
  enabled?: boolean;
}

export interface BuildRecord {
  id: number;
  packageId: number;
  packageName: string;
  distribution: string;
  architecture: string;
  requestedRef: string;
  resolvedCommit: string | null;
  debcraftRef: string | null;
  executor: string;
  status: string;
  version: string | null;
  failureMessage: string | null;
  remoteRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type BuildExecutor = "local" | "sbuild" | "github-actions";

export interface BuildWorkItem extends BuildRecord {
  provider: SourceProvider;
  repository: string;
  sourceRef: string;
}

export interface BuildInput {
  packageId: number;
  distributions?: string[];
  architecture?: string;
  executor?: BuildExecutor;
  debcraftRef?: string;
}

export class DomainError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
  }
}

export function initializeDomain(database: DatabaseSync, config: AppConfig): void {
  const now = new Date().toISOString();
  const setSetting = database.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  setSetting.run("supported_distributions", JSON.stringify(config.supportedDistributions), now);
  setSetting.run("reprepro_repository_path", config.repositoriesDirectory, now);
  setSetting.run("remote_sync_interval_seconds", String(config.remoteSyncIntervalSeconds), now);
  setSetting.run("keep_workspaces", String(config.keepWorkspaces), now);
  setSetting.run("github_repository", config.githubRepository, now);
  setSetting.run("github_workflow", config.githubWorkflow, now);

  const upsertDistribution = database.prepare(
    `INSERT INTO distributions (code, family, enabled, created_at, updated_at) VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(code) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at`
  );
  for (const distribution of config.supportedDistributions) {
    upsertDistribution.run(distribution, distribution === "noble" || distribution === "resolute" ? "ubuntu" : "debian", now, now);
  }
}

export class DomainRepository {
  constructor(
    private readonly database: DatabaseSync,
    private readonly config: AppConfig
  ) {}

  listDistributions(): Array<{ code: string; family: string; enabled: boolean }> {
    const order = new Map(this.config.supportedDistributions.map((code, index) => [code, index]));
    const rows = this.database.prepare(
      "SELECT code, family, enabled FROM distributions"
    ).all() as Array<{ code: string; family: string; enabled: number }>;
    return rows.sort((left, right) => {
      const leftIndex = order.get(left.code) ?? Number.MAX_SAFE_INTEGER;
      const rightIndex = order.get(right.code) ?? Number.MAX_SAFE_INTEGER;
      return leftIndex - rightIndex || left.code.localeCompare(right.code);
    }).map((row) => ({
      ...row,
      enabled: row.enabled === 1
    }));
  }

  getSettings(): Record<string, string> {
    const rows = this.database.prepare("SELECT key, value FROM system_settings ORDER BY key").all() as Array<{
      key: string;
      value: string;
    }>;
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }

  listPackages(): PackageRecord[] {
    const rows = this.database.prepare(
      "SELECT id, name, provider, repository, ref, enabled, created_at, updated_at FROM packages ORDER BY name"
    ).all() as unknown as PackageRow[];
    return rows.map((row) => this.toPackageRecord(row));
  }

  getPackage(id: number): PackageRecord {
    const row = this.database.prepare(
      "SELECT id, name, provider, repository, ref, enabled, created_at, updated_at FROM packages WHERE id = ?"
    ).get(id) as PackageRow | undefined;
    if (!row) {
      throw new DomainError(404, `Package ${id} was not found`);
    }
    return this.toPackageRecord(row);
  }

  createPackage(input: PackageInput): PackageRecord {
    validatePackageInput(input);
    const now = new Date().toISOString();
    try {
      const result = this.database.prepare(
        `INSERT INTO packages (name, provider, repository, ref, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(input.name.trim(), input.provider, input.repository.trim(), input.ref.trim(), input.enabled === false ? 0 : 1, now, now);
      return this.getPackage(Number(result.lastInsertRowid));
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        throw new DomainError(409, `Package ${input.name} already exists`);
      }
      throw error;
    }
  }

  updatePackage(id: number, input: Partial<PackageInput>): PackageRecord {
    const existing = this.getPackage(id);
    const updated: PackageInput = {
      name: input.name ?? existing.name,
      provider: input.provider ?? existing.provider,
      repository: input.repository ?? existing.repository,
      ref: input.ref ?? existing.ref,
      enabled: input.enabled ?? existing.enabled
    };
    validatePackageInput(updated);
    this.database.prepare(
      `UPDATE packages SET name = ?, provider = ?, repository = ?, ref = ?, enabled = ?, updated_at = ?
       WHERE id = ?`
    ).run(updated.name.trim(), updated.provider, updated.repository.trim(), updated.ref.trim(), updated.enabled === false ? 0 : 1, new Date().toISOString(), id);
    return this.getPackage(id);
  }

  deletePackage(id: number): void {
    this.getPackage(id);
    const builds = this.database.prepare("SELECT 1 FROM builds WHERE package_id = ? LIMIT 1").get(id);
    if (builds) {
      throw new DomainError(409, "Packages with build history cannot be deleted; disable the package instead");
    }
    this.database.prepare("DELETE FROM packages WHERE id = ?").run(id);
  }

  createBuilds(input: BuildInput): BuildRecord[] {
    const packageRecord = this.getPackage(input.packageId);
    const architecture = input.architecture ?? "amd64";
    const executor = input.executor ?? "local";
    if (!/^[a-z0-9][a-z0-9+.-]*$/.test(architecture)) {
      throw new DomainError(400, "Architecture must be a valid Debian architecture");
    }
    if (executor !== "local" && executor !== "sbuild" && executor !== "github-actions") {
      throw new DomainError(400, "Executor must be local, sbuild, or github-actions");
    }
    const requestedDistributions = input.distributions ?? this.config.supportedDistributions;
    const supported = new Set(this.config.supportedDistributions);
    if (requestedDistributions.length === 0 || requestedDistributions.some((item) => !supported.has(item))) {
      throw new DomainError(400, "All requested distributions must be globally supported");
    }

    const now = new Date().toISOString();
    const insert = this.database.prepare(
      `INSERT INTO builds
       (package_id, distribution_code, architecture, requested_ref, debcraft_ref, executor, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`
    );
    const buildIds: number[] = [];
    for (const distribution of [...new Set(requestedDistributions)]) {
      const result = insert.run(
        packageRecord.id,
        distribution,
        architecture,
        packageRecord.ref,
        input.debcraftRef ?? null,
        executor,
        now,
        now
      );
      buildIds.push(Number(result.lastInsertRowid));
    }
    return buildIds.map((id) => this.getBuild(id));
  }

  listBuilds(): BuildRecord[] {
    const rows = this.database.prepare(
      `SELECT b.id, b.package_id, p.name AS package_name, b.distribution_code, b.architecture,
              b.requested_ref, b.resolved_commit, b.debcraft_ref, b.executor, b.status,
              (SELECT o.version FROM build_outputs o WHERE o.build_id = b.id ORDER BY o.id LIMIT 1) AS version,
              b.failure_message, b.remote_run_id, b.created_at, b.updated_at
       FROM builds b JOIN packages p ON p.id = b.package_id
       ORDER BY b.created_at DESC`
    ).all() as unknown as BuildRow[];
    return rows.map((row) => toBuildRecord(row));
  }

  getBuild(id: number): BuildRecord {
    const row = this.database.prepare(
      `SELECT b.id, b.package_id, p.name AS package_name, b.distribution_code, b.architecture,
              b.requested_ref, b.resolved_commit, b.debcraft_ref, b.executor, b.status,
              (SELECT o.version FROM build_outputs o WHERE o.build_id = b.id ORDER BY o.id LIMIT 1) AS version,
              b.failure_message, b.remote_run_id, b.created_at, b.updated_at
       FROM builds b JOIN packages p ON p.id = b.package_id WHERE b.id = ?`
    ).get(id) as BuildRow | undefined;
    if (!row) {
      throw new DomainError(404, `Build ${id} was not found`);
    }
    return toBuildRecord(row);
  }

  getBuildLogPath(id: number): string | null {
    this.getBuild(id);
    const row = this.database.prepare("SELECT log_path FROM builds WHERE id = ?").get(id) as { log_path: string | null } | undefined;
    return row?.log_path ?? null;
  }

  listBuildOutputs(id: number): Array<{
    packageName: string;
    version: string;
    architecture: string;
    filePath: string;
    sha256: string;
  }> {
    this.getBuild(id);
    const rows = this.database.prepare(
      `SELECT package_name, version, architecture, file_path, sha256
       FROM build_outputs WHERE build_id = ? ORDER BY package_name, version`
    ).all(id) as unknown as OutputRow[];
    return rows.map((row) => ({
      packageName: row.package_name,
      version: row.version,
      architecture: row.architecture,
      filePath: row.file_path,
      sha256: row.sha256
    }));
  }

  getBuildWorkItem(id: number): BuildWorkItem {
    const row = this.database.prepare(
      `SELECT b.id, b.package_id, p.name AS package_name, p.provider, p.repository, p.ref AS source_ref,
              b.distribution_code, b.architecture, b.requested_ref, b.resolved_commit, b.debcraft_ref,
              b.executor, b.status,
              (SELECT o.version FROM build_outputs o WHERE o.build_id = b.id ORDER BY o.id LIMIT 1) AS version,
              b.failure_message, b.remote_run_id, b.created_at, b.updated_at
       FROM builds b JOIN packages p ON p.id = b.package_id WHERE b.id = ?`
    ).get(id) as unknown as (BuildRow & {
      provider: SourceProvider;
      repository: string;
      source_ref: string;
    }) | undefined;
    if (!row) {
      throw new DomainError(404, `Build ${id} was not found`);
    }
    return {
      ...toBuildRecord(row),
      provider: row.provider,
      repository: row.repository,
      sourceRef: row.source_ref
    };
  }

  createPublication(distribution: string): number {
    if (!this.config.supportedDistributions.includes(distribution)) {
      throw new DomainError(400, `Distribution ${distribution} is not globally supported`);
    }
    const result = this.database.prepare(
      `INSERT INTO publishes (distribution_code, repository_path, status, created_at, updated_at)
       VALUES (?, ?, 'queued', ?, ?)`
    ).run(distribution, this.config.repositoriesDirectory, new Date().toISOString(), new Date().toISOString());
    return Number(result.lastInsertRowid);
  }

  updatePublication(id: number, status: "queued" | "running" | "succeeded" | "failed", output: string): void {
    this.database.prepare(
      "UPDATE publishes SET status = ?, output = ?, updated_at = ? WHERE id = ?"
    ).run(status, output, new Date().toISOString(), id);
  }

  listPublications(): Array<{
    id: number;
    distribution: string;
    repositoryPath: string;
    status: string;
    output: string | null;
    createdAt: string;
    updatedAt: string;
  }> {
    const rows = this.database.prepare(
      `SELECT id, distribution_code, repository_path, status, output, created_at, updated_at
       FROM publishes ORDER BY created_at DESC`
    ).all() as unknown as PublicationRow[];
    return rows.map((row) => ({
      id: row.id,
      distribution: row.distribution_code,
      repositoryPath: row.repository_path,
      status: row.status,
      output: row.output,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  private toPackageRecord(row: PackageRow): PackageRecord {
    const adapter = getSourceProvider(row.provider);
    return {
      id: row.id,
      name: row.name,
      provider: row.provider,
      repository: row.repository,
      ref: row.ref,
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      cloneUrl: adapter.cloneUrl(row.repository),
      sourceUrl: adapter.webUrl(row.repository, row.ref)
    };
  }
}

interface PackageRow {
  id: number;
  name: string;
  provider: SourceProvider;
  repository: string;
  ref: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

interface BuildRow {
  id: number;
  package_id: number;
  package_name: string;
  distribution_code: string;
  architecture: string;
  requested_ref: string;
  resolved_commit: string | null;
  debcraft_ref: string | null;
  executor: string;
  status: string;
  version: string | null;
  failure_message: string | null;
  remote_run_id: string | null;
  created_at: string;
  updated_at: string;
}

interface PublicationRow {
  id: number;
  distribution_code: string;
  repository_path: string;
  status: string;
  output: string | null;
  created_at: string;
  updated_at: string;
}

interface OutputRow {
  package_name: string;
  version: string;
  architecture: string;
  file_path: string;
  sha256: string;
}

function toBuildRecord(row: BuildRow): BuildRecord {
  return {
    id: row.id,
    packageId: row.package_id,
    packageName: row.package_name,
    distribution: row.distribution_code,
    architecture: row.architecture,
    requestedRef: row.requested_ref,
    resolvedCommit: row.resolved_commit,
    debcraftRef: row.debcraft_ref,
    executor: row.executor,
    status: row.status,
    version: row.version,
    failureMessage: row.failure_message,
    remoteRunId: row.remote_run_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function validatePackageInput(input: PackageInput): void {
  if (input.name.trim() === "") {
    throw new DomainError(400, "Package name must not be empty");
  }
  if (!isSourceProvider(input.provider)) {
    throw new DomainError(400, `Unsupported source provider: ${input.provider}`);
  }
  try {
    validateSourceLocation({
      provider: input.provider,
      repository: input.repository,
      ref: input.ref
    });
  } catch (error) {
    throw new DomainError(400, error instanceof Error ? error.message : "Invalid source location");
  }
}
