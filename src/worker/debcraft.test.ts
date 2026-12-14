import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { GitDebcraftToolProvider } from "./debcraft.js";
import type { CommandResult } from "./command.js";

describe("GitDebcraftToolProvider", () => {
  it("uses the executable from the checked-out debcraft source", async () => {
    const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "debcraft-provider-"));
    const workspace = path.join(dataDirectory, "workspace");
    const command = async (_command: string, args: string[]): Promise<CommandResult> => {
      const sourceDirectory = args[args.length - 1];
      await fs.mkdir(sourceDirectory, { recursive: true });
      await fs.writeFile(sourceDirectory + "/debcraft.sh", "#!/bin/bash\n");
      await fs.chmod(sourceDirectory + "/debcraft.sh", 0o755);
      return { stdout: "", stderr: "", exitCode: 0 };
    };

    const provider = new GitDebcraftToolProvider(loadConfig({ DATA_DIR: dataDirectory }), command);
    const executable = await provider.prepare(workspace, "debian/0.9.5");

    expect(executable).toEqual({
      command: "./debcraft.sh",
      workingDirectory: path.join(workspace, "debcraft-source"),
      checkoutDirectory: path.join(workspace, "debcraft-source")
    });
    await expect(fs.access(path.join(workspace, "debcraft-source", "debcraft.sh"))).resolves.toBeUndefined();
  });
});
