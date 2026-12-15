import path from "node:path";

export const DEFAULT_DISTRIBUTIONS = [
  "bookworm",
  "trixie",
  "forky",
  "sid",
  "noble",
  "resolute"
] as const;

export interface AppConfig {
  host: string;
  port: number;
  dataDirectory: string;
  databasePath: string;
  artifactsDirectory: string;
  repositoriesDirectory: string;
  logsDirectory: string;
  workspacesDirectory: string;
  logLevel: string;
  supportedDistributions: string[];
  remoteSyncIntervalSeconds: number;
  workerLeaseSeconds: number;
  maxBuildAttempts: number;
  keepWorkspaces: boolean;
  debcraftCommand: string | undefined;
  debcraftRepository: string;
  debcraftRef: string;
  repreproSignWith: string;
  githubToken: string | undefined;
  githubRepository: string;
  githubWorkflow: string;
  githubRef: string;
  githubApiBaseUrl: string;
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function booleanSetting(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  if (["true", "1", "yes", "on"].includes(value.trim().toLowerCase())) {
    return true;
  }
  if (["false", "0", "no", "off"].includes(value.trim().toLowerCase())) {
    return false;
  }
  throw new Error(`${name} must be a boolean`);
}

function distributions(value: string | undefined): string[] {
  const configured = value
    ?.split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  return configured && configured.length > 0
    ? [...new Set(configured)]
    : [...DEFAULT_DISTRIBUTIONS];
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDirectory = path.resolve(environment.DATA_DIR ?? "./data");

  return {
    host: environment.HOST ?? "127.0.0.1",
    port: positiveInteger(environment.PORT, 8787, "PORT"),
    dataDirectory,
    databasePath: path.resolve(environment.DATABASE_PATH ?? path.join(dataDirectory, "build-system.db")),
    artifactsDirectory: path.resolve(
      environment.ARTIFACTS_DIR ?? path.join(dataDirectory, "artifacts")
    ),
    repositoriesDirectory: path.resolve(
      environment.REPOSITORIES_DIR ?? path.join(dataDirectory, "repositories")
    ),
    logsDirectory: path.resolve(environment.LOGS_DIR ?? path.join(dataDirectory, "logs")),
    workspacesDirectory: path.resolve(
      environment.WORKSPACES_DIR ?? path.join(dataDirectory, "workspaces")
    ),
    logLevel: environment.LOG_LEVEL ?? "warn",
    supportedDistributions: distributions(environment.SUPPORTED_DISTRIBUTIONS),
    remoteSyncIntervalSeconds: positiveInteger(
      environment.REMOTE_SYNC_INTERVAL_SECONDS,
      60,
      "REMOTE_SYNC_INTERVAL_SECONDS"
    ),
    workerLeaseSeconds: positiveInteger(environment.WORKER_LEASE_SECONDS, 1800, "WORKER_LEASE_SECONDS"),
    maxBuildAttempts: positiveInteger(environment.MAX_BUILD_ATTEMPTS, 1, "MAX_BUILD_ATTEMPTS"),
    keepWorkspaces: booleanSetting(environment.KEEP_WORKSPACES, true, "KEEP_WORKSPACES"),
    debcraftCommand: environment.DEBCRAFT_COMMAND?.trim() || undefined,
    debcraftRepository: environment.DEBCRAFT_REPOSITORY ?? "https://github.com/ottok/debcraft.git",
    debcraftRef: environment.DEBCRAFT_REF ?? "debian/0.9.5",
    repreproSignWith: environment.REPREPRO_SIGN_WITH?.trim() ?? "",
    githubToken: environment.GITHUB_TOKEN?.trim() || undefined,
    githubRepository: environment.GITHUB_REPOSITORY ?? "centic9/debian-packages",
    githubWorkflow: environment.GITHUB_WORKFLOW ?? "debian-package-debcraft-service.yml",
    githubRef: environment.GITHUB_REF ?? "main",
    githubApiBaseUrl: environment.GITHUB_API_BASE_URL ?? "https://api.github.com"
  };
}
