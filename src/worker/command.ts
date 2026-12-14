import { execFile } from "node:child_process";

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onOutput?: (chunk: string) => void;
}

export class CommandError extends Error {
  constructor(
    message: string,
    public readonly stdout: string,
    public readonly stderr: string,
    public readonly exitCode: number
  ) {
    super(message);
  }
}

export async function runCommand(
  command: string,
  args: string[],
  options: CommandOptions = {}
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      cwd: options.cwd,
      env: options.env,
      maxBuffer: 64 * 1024 * 1024
    }, (error, stdout, stderr) => {
      const exitCode = error
        ? (typeof error.code === "number" ? error.code : child.exitCode ?? 1)
        : child.exitCode ?? 0;
      if (error || exitCode !== 0) {
        reject(new CommandError(
          error?.message ?? `Command failed: ${command}`,
          stdout,
          stderr,
          exitCode
        ));
        return;
      }
      resolve({ stdout, stderr, exitCode });
    });

    child.stdout?.on("data", (chunk: Buffer | string) => {
      options.onOutput?.(chunk.toString());
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      options.onOutput?.(chunk.toString());
    });
  });
}
