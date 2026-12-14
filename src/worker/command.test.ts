import { describe, expect, it } from "vitest";
import { runCommand } from "./command.js";

describe("runCommand", () => {
  it("reports exit code zero for a successful command", async () => {
    const result = await runCommand(process.execPath, ["-e", "process.stdout.write('ok')"]);

    expect(result).toEqual({ stdout: "ok", stderr: "", exitCode: 0 });
  });

  it("reports a non-zero exit code as a command failure", async () => {
    const failure = runCommand(process.execPath, ["-e", "process.stderr.write('failed'); process.exit(7)"]);

    await expect(failure).rejects.toMatchObject({
      stderr: "failed",
      exitCode: 7
    });
  });
});
