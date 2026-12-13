import fs from "node:fs/promises";
import path from "node:path";
import type { BuildWorkItem } from "../domain/repository.js";
import { getSourceProvider } from "../domain/providers.js";
import { runCommand, type CommandResult } from "./command.js";
import { GitDebcraftToolProvider, type DebcraftToolProvider } from "./debcraft.js";
import type { AppConfig } from "../config.js";

export interface BuildExecutionRequest {
  build: BuildWorkItem;
  workspace: string;
}

export interface BuildExecutionResult {
  resolvedCommit: string;
  packageFiles: string[];
  log: string;
}

export interface LocalBuildExecutor {
  execute(request: BuildExecutionRequest): Promise<BuildExecutionResult>;
}

export class LocalDebcraftExecutor implements LocalBuildExecutor {
  constructor(
    private readonly config: AppConfig,
    private readonly toolProvider: DebcraftToolProvider = new GitDebcraftToolProvider(config)
  ) {}

  async execute(request: BuildExecutionRequest): Promise<BuildExecutionResult> {
    const sourceDirectory = path.join(request.workspace, "source");
    const source = getSourceProvider(request.build.provider);
    const log: string[] = [];

    await this.runAndLog(log, "git", ["clone", source.cloneUrl(request.build.repository), sourceDirectory]);
    await this.runAndLog(log, "git", ["checkout", "--detach", request.build.sourceRef], sourceDirectory);
    const resolvedCommit = (await this.runAndLog(
      log,
      "git",
      ["rev-parse", "HEAD"],
      sourceDirectory
    )).stdout.trim();

    const debcraft = await this.toolProvider.prepare(request.workspace, request.build.debcraftRef);
    await this.runAndLog(
      log,
      debcraft,
      ["build", "--distribution", request.build.distribution],
      sourceDirectory
    );

    const packageFiles = await findDebianPackages(sourceDirectory);
    if (packageFiles.length === 0) {
      throw new Error("debcraft completed without producing a .deb file");
    }

    return {
      resolvedCommit,
      packageFiles,
      log: log.join("\n")
    };
  }

  private async runAndLog(
    log: string[],
    command: string,
    args: string[],
    cwd?: string
  ): Promise<CommandResult> {
    log.push(`$ ${command} ${args.join(" ")}`);
    try {
      const result = await runCommand(command, args, { cwd });
      log.push(result.stdout, result.stderr);
      return result;
    } catch (error) {
      if (error instanceof Error && "stdout" in error && "stderr" in error) {
        const commandError = error as { stdout: string; stderr: string };
        log.push(commandError.stdout, commandError.stderr);
      }
      throw error;
    }
  }
}

async function findDebianPackages(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findDebianPackages(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".deb")) {
      files.push(fullPath);
    }
  }
  return files;
}
