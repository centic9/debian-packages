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
    const releaseDirectory = path.join(request.workspace, "release");
    const log: string[] = [];

    await fs.mkdir(releaseDirectory, { recursive: true });
    const { sourceDirectory, resolvedCommit } = await checkoutSource(
      this.command,
      request,
      log
    );

    const debcraft = await this.toolProvider.prepare(request.workspace, request.build.debcraftRef);
    if (debcraft.checkoutDirectory) {
      const debcraftCommit = (await runAndLog(
        this.command,
        log,
        request.onOutput,
        "git",
        ["rev-parse", "HEAD"],
        debcraft.checkoutDirectory
      )).stdout.trim();
      log.push(`Debcraft commit: ${debcraftCommit}`);
    }
    await runAndLog(
      this.command,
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

}

export class LocalSbuildExecutor implements LocalBuildExecutor {
  private readonly command: typeof runCommand;

  constructor(
    commandRunner: typeof runCommand = runCommand
  ) {
    this.command = commandRunner;
  }

  async execute(request: BuildExecutionRequest): Promise<BuildExecutionResult> {
    const log: string[] = [];
    const { sourceDirectory, resolvedCommit } = await checkoutSource(
      this.command,
      request,
      log
    );

    await runAndLog(
      this.command,
      log,
      request.onOutput,
      "sbuild",
      ["-d", request.build.distribution],
      sourceDirectory
    );

    const packageFiles = await findDebianPackages(request.workspace);
    if (packageFiles.length === 0) {
      throw new Error("sbuild completed without producing a .deb file");
    }

    return {
      resolvedCommit,
      packageFiles,
      log: log.join("\n")
    };
  }
}

async function checkoutSource(
  command: typeof runCommand,
  request: BuildExecutionRequest,
  log: string[]
): Promise<{ sourceDirectory: string; resolvedCommit: string }> {
  const sourceDirectory = path.join(request.workspace, "source");
  const source = getSourceProvider(request.build.provider);
  await runAndLog(
    command,
    log,
    request.onOutput,
    "git",
    ["clone", "--progress", source.cloneUrl(request.build.repository), sourceDirectory]
  );
  await runAndLog(command, log, request.onOutput, "git", ["fetch", "--tags", "--progress", "origin"], sourceDirectory);
  await checkoutRepository(command, log, request.onOutput, request.build.sourceRef, sourceDirectory);
  const resolvedCommit = (await runAndLog(
    command,
    log,
    request.onOutput,
    "git",
    ["rev-parse", "HEAD"],
    sourceDirectory
  )).stdout.trim();
  log.push(`Package commit: ${resolvedCommit}`);
  return { sourceDirectory, resolvedCommit };
}

async function checkoutRepository(
  command: typeof runCommand,
  log: string[],
  onOutput: ((chunk: string) => void) | undefined,
  sourceRef: string,
  sourceDirectory: string
): Promise<void> {
  const remoteRef = `refs/remotes/origin/${sourceRef}`;
  let checkoutRef = sourceRef;
  try {
    await runAndLog(command, log, onOutput, "git", ["rev-parse", "--verify", `${remoteRef}^{commit}`], sourceDirectory);
    checkoutRef = remoteRef;
  } catch {
    log.push(`Remote branch ${sourceRef} was not found; checking out ${sourceRef} directly`);
  }
  if (checkoutRef === remoteRef) {
    await runAndLog(command, log, onOutput, "git", ["checkout", "-B", sourceRef, checkoutRef], sourceDirectory);
  } else {
    await runAndLog(command, log, onOutput, "git", ["checkout", checkoutRef], sourceDirectory);
  }
}

async function runAndLog(
  commandRunner: typeof runCommand,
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
    const result = await commandRunner(command, args, {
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
