import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { runCommand } from "./command.js";

export interface DebcraftToolProvider {
  prepare(workspace: string, requestedRef: string | null): Promise<string>;
}

export class GitDebcraftToolProvider implements DebcraftToolProvider {
  constructor(
    private readonly config: AppConfig,
    private readonly command = runCommand
  ) {}

  async prepare(workspace: string, requestedRef: string | null): Promise<string> {
    if (this.config.debcraftCommand) {
      return this.config.debcraftCommand;
    }

    const toolSource = path.join(workspace, "debcraft-source");
    const toolHome = path.join(workspace, "debcraft-home");
    await fs.mkdir(toolHome, { recursive: true });
    const ref = requestedRef ?? this.config.debcraftRef;

    await this.command("git", [
      "clone",
      "--depth",
      "1",
      "--branch",
      ref,
      this.config.debcraftRepository,
      toolSource
    ]);
    await this.command("make", ["install-local"], {
      cwd: toolSource,
      env: { ...process.env, HOME: toolHome }
    });

    return path.join(toolHome, ".local", "bin", "debcraft");
  }
}
