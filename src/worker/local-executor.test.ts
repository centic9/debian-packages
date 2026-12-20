import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { BuildWorkItem } from "../domain/repository.js";
import type { CommandResult } from "./command.js";
import { LocalDebcraftExecutor, LocalSbuildExecutor } from "./local-executor.js";

describe("LocalDebcraftExecutor", () => {
  it("fetches all tags and checks out remote branches as local branches", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "local-executor-"));
    const workspace = path.join(dataDirectory, "workspace");
    const calls: Array<{ command: string | undefined; args: string[]; cwd?: string }> = [];
    const command = async (
      commandName: string,
      args: string[],
      options?: { cwd?: string; onOutput?: (chunk: string) => void }
    ): Promise<CommandResult> => {
      calls.push({ command: commandName, args, cwd: options?.cwd });
      options?.onOutput?.(`${commandName} ${args[0]}\n`);
      if (commandName === "git" && args[0] === "clone") {
        await fs.mkdir(args[args.length - 1], { recursive: true });
      }
      if (commandName === "./debcraft.sh") {
        const releaseDirectory = args[args.indexOf("--release-to") + 1];
        await fs.mkdir(releaseDirectory, { recursive: true });
        await fs.writeFile(path.join(releaseDirectory, "example.deb"), "package");
      }
      return {
        stdout: commandName === "git" && args[0] === "rev-parse"
          ? "0123456789abcdef0123456789abcdef01234567\n"
          : "",
        stderr: "",
        exitCode: 0
      };
    };
    const build: BuildWorkItem = {
      id: 1,
      packageId: 1,
      packageName: "example",
      provider: "github",
      repository: "owner/example",
      sourceRef: "ppa/3.1.8+ds-1",
      distribution: "bookworm",
      architecture: "amd64",
      requestedRef: "ppa/3.1.8+ds-1",
      resolvedCommit: null,
      debcraftRef: null,
      executor: "local",
      status: "queued",
      version: null,
      failureMessage: null,
      remoteRunId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const executor = new LocalDebcraftExecutor(
      loadConfig({ DATA_DIR: dataDirectory }),
      {
        prepare: async () => ({
          command: "./debcraft.sh",
          workingDirectory: path.join(workspace, "debcraft-source"),
          checkoutDirectory: path.join(workspace, "debcraft-source")
        })
      },
      command
    );

    const streamed: string[] = [];
    const result = await executor.execute({
      build,
      workspace,
      onOutput: (chunk) => streamed.push(chunk)
    });

    expect(calls).toContainEqual({
      command: "git",
      args: ["rev-parse", "HEAD"],
      cwd: path.join(workspace, "source")
    });
    expect(calls).toContainEqual({
      command: "git",
      args: ["fetch", "--tags", "--progress", "origin"],
      cwd: path.join(workspace, "source")
    });
    expect(calls).toContainEqual({
      command: "git",
      args: ["checkout", "-B", "ppa/3.1.8+ds-1", "refs/remotes/origin/ppa/3.1.8+ds-1"],
      cwd: path.join(workspace, "source")
    });
    expect(calls).toContainEqual({
      command: "./debcraft.sh",
      args: [
        "build",
        "--debug",
        "--distribution",
        "bookworm",
        "--release-to",
        path.join(workspace, "release"),
        path.join(workspace, "source")
      ],
      cwd: path.join(workspace, "debcraft-source")
    });
    expect(result.log).toContain("Package commit: 0123456789abcdef0123456789abcdef01234567");
    expect(result.log).toContain("Debcraft commit: 0123456789abcdef0123456789abcdef01234567");
    expect(streamed.join("")).toContain("./debcraft.sh build");
  });
});

describe("LocalSbuildExecutor", () => {
  it("checks out the source and runs sbuild for the requested distribution", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "sbuild-executor-"));
    const workspace = path.join(dataDirectory, "workspace");
    const calls: Array<{ command: string; args: string[]; cwd?: string }> = [];
    const command = async (
      commandName: string,
      args: string[],
      options?: { cwd?: string; onOutput?: (chunk: string) => void }
    ): Promise<CommandResult> => {
      calls.push({ command: commandName, args, cwd: options?.cwd });
      options?.onOutput?.(`${commandName} ${args.join(" ")}\n`);
      if (commandName === "git" && args[0] === "clone") {
        await fs.mkdir(args[args.length - 1], { recursive: true });
      }
      if (commandName === "sbuild") {
        await fs.writeFile(path.join(workspace, "example_1.0_amd64.deb"), "package");
      }
      return {
        stdout: commandName === "git" && args[0] === "rev-parse"
          ? "0123456789abcdef0123456789abcdef01234567\n"
          : "",
        stderr: "",
        exitCode: 0
      };
    };
    const build: BuildWorkItem = {
      id: 1,
      packageId: 1,
      packageName: "example",
      provider: "github",
      repository: "owner/example",
      sourceRef: "main",
      distribution: "trixie",
      architecture: "amd64",
      requestedRef: "main",
      resolvedCommit: null,
      debcraftRef: null,
      executor: "sbuild",
      status: "queued",
      version: null,
      failureMessage: null,
      remoteRunId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const executor = new LocalSbuildExecutor(command);

    const result = await executor.execute({ build, workspace });

    expect(calls).toContainEqual({
      command: "sbuild",
      args: ["-d", "trixie"],
      cwd: path.join(workspace, "source")
    });
    expect(result.packageFiles).toEqual([path.join(workspace, "example_1.0_amd64.deb")]);
    expect(result.resolvedCommit).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(result.log).toContain("$ sbuild -d trixie");
  });
});
