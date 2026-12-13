import fs from "node:fs/promises";
import type { AppConfig } from "../config.js";

export async function ensureStorageDirectories(config: AppConfig): Promise<void> {
  await Promise.all([
    fs.mkdir(config.dataDirectory, { recursive: true }),
    fs.mkdir(config.artifactsDirectory, { recursive: true }),
    fs.mkdir(config.repositoriesDirectory, { recursive: true }),
    fs.mkdir(config.logsDirectory, { recursive: true }),
    fs.mkdir(config.workspacesDirectory, { recursive: true })
  ]);
}
