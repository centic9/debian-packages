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
  logLevel: string;
  supportedDistributions: string[];
  remoteSyncIntervalSeconds: number;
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
    logLevel: environment.LOG_LEVEL ?? "info",
    supportedDistributions: distributions(environment.SUPPORTED_DISTRIBUTIONS),
    remoteSyncIntervalSeconds: positiveInteger(
      environment.REMOTE_SYNC_INTERVAL_SECONDS,
      60,
      "REMOTE_SYNC_INTERVAL_SECONDS"
    )
  };
}
