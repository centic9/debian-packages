import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export class CommandError extends Error {
  constructor(
    message: string,
    public readonly stdout: string,
    public readonly stderr: string
  ) {
    super(message);
  }
}

export async function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<CommandResult> {
  try {
    const result = await execFileAsync(command, args, {
      cwd: options.cwd,
      env: options.env,
      maxBuffer: 64 * 1024 * 1024
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr
    };
  } catch (error: unknown) {
    const commandError = error as { stdout?: string; stderr?: string; message?: string };
    throw new CommandError(
      commandError.message ?? `Command failed: ${command}`,
      commandError.stdout ?? "",
      commandError.stderr ?? ""
    );
  }
}
