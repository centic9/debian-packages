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
  onOutput?: (chunk: string) => void;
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
  private readonly command: typeof runCommand;

  constructor(
    private readonly config: AppConfig,
    private readonly toolProvider: DebcraftToolProvider = new GitDebcraftToolProvider(config),
    commandRunner: typeof runCommand = runCommand
  ) {
    this.command = commandRunner;
  }

  async execute(request: BuildExecutionRequest): Promise<BuildExecutionResult> {
    const sourceDirectory = path.join(request.workspace, "source");
    const releaseDirectory = path.join(request.workspace, "release");
    const source = getSourceProvider(request.build.provider);
    const log: string[] = [];

    await fs.mkdir(releaseDirectory, { recursive: true });
    await this.runAndLog(
      log,
      request.onOutput,
      "git",
      ["clone", "--progress", source.cloneUrl(request.build.repository), sourceDirectory]
    );
    await this.runAndLog(log, request.onOutput, "git", ["fetch", "--tags", "--progress", "origin"], sourceDirectory);
    await this.checkoutSource(log, request.onOutput, request.build.sourceRef, sourceDirectory);
    const resolvedCommit = (await this.runAndLog(
      log,
      request.onOutput,
      "git",
      ["rev-parse", "HEAD"],
      sourceDirectory
    )).stdout.trim();
    log.push(`Package commit: ${resolvedCommit}`);

    const debcraft = await this.toolProvider.prepare(request.workspace, request.build.debcraftRef);
    if (debcraft.checkoutDirectory) {
      const debcraftCommit = (await this.runAndLog(
        log,
        request.onOutput,
        "git",
        ["rev-parse", "HEAD"],
        debcraft.checkoutDirectory
      )).stdout.trim();
      log.push(`Debcraft commit: ${debcraftCommit}`);
    }
    await this.runAndLog(
      log,
      request.onOutput,
      debcraft.command,
      [
        "build",
        "--debug",
        "--distribution",
        request.build.distribution,
        "--release-to",
        releaseDirectory,
        sourceDirectory
      ],
      debcraft.workingDirectory
    );

    const packageFiles = await findDebianPackages(releaseDirectory);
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
    onOutput: ((chunk: string) => void) | undefined,
    command: string,
    args: string[],
    cwd?: string
  ): Promise<CommandResult> {
    const append = (chunk: string): void => {
      log.push(chunk);
      onOutput?.(chunk);
    };
    append(`$ ${command} ${args.join(" ")}\n`);
    let streamed = false;
    try {
      const result = await this.command(command, args, {
        cwd,
        onOutput: (chunk) => {
          streamed = true;
          append(chunk);
        }
      });
      if (!streamed) {
        append(result.stdout);
        append(result.stderr);
      }
      return result;
    } catch (error) {
      if (!streamed && error instanceof Error && "stdout" in error && "stderr" in error) {
        const commandError = error as { stdout: string; stderr: string };
        append(commandError.stdout);
        append(commandError.stderr);
      }
      throw error;
    }
  }

  private async checkoutSource(
    log: string[],
    onOutput: ((chunk: string) => void) | undefined,
    sourceRef: string,
    sourceDirectory: string
  ): Promise<void> {
    const remoteRef = `refs/remotes/origin/${sourceRef}`;
    let checkoutRef = sourceRef;
    try {
      await this.runAndLog(log, onOutput, "git", ["rev-parse", "--verify", `${remoteRef}^{commit}`], sourceDirectory);
      checkoutRef = remoteRef;
    } catch {
      log.push(`Remote branch ${sourceRef} was not found; checking out ${sourceRef} directly`);
    }
    if (checkoutRef === remoteRef) {
      await this.runAndLog(log, onOutput, "git", ["checkout", "-B", sourceRef, checkoutRef], sourceDirectory);
    } else {
      await this.runAndLog(log, onOutput, "git", ["checkout", checkoutRef], sourceDirectory);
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
