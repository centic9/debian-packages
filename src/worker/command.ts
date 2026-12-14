import { execFile } from "node:child_process";

export interface CommandResult {
  stdout: string;
  stderr: string;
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
    public readonly stderr: string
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
      if (error) {
        reject(new CommandError(
          error.message ?? `Command failed: ${command}`,
          stdout,
          stderr
        ));
        return;
      }
      resolve({ stdout, stderr });
    });

    child.stdout?.on("data", (chunk: Buffer | string) => {
      options.onOutput?.(chunk.toString());
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      options.onOutput?.(chunk.toString());
    });
  });
}
