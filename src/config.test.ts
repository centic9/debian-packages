import { describe, expect, it } from "vitest";
import { DEFAULT_DISTRIBUTIONS, loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("uses the supported distributions and derived storage paths by default", () => {
    const config = loadConfig({ DATA_DIR: "/tmp/debian-package-build-system" });

    expect(config.supportedDistributions).toEqual([...DEFAULT_DISTRIBUTIONS]);
    expect(config.databasePath).toBe("/tmp/debian-package-build-system/build-system.db");
    expect(config.artifactsDirectory).toBe("/tmp/debian-package-build-system/artifacts");
    expect(config.repositoriesDirectory).toBe("/tmp/debian-package-build-system/repositories");
    expect(config.keepWorkspaces).toBe(true);
    expect(config.maxBuildAttempts).toBe(1);
    expect(config.remoteSyncIntervalSeconds).toBe(1);
    expect(config.logLevel).toBe("warn");
    expect(config.repreproSignWith).toBe("");
  });

  it("deduplicates configured distributions", () => {
    const config = loadConfig({
      DATA_DIR: "/tmp/build-system",
      SUPPORTED_DISTRIBUTIONS: "bookworm, trixie, bookworm"
    });

    expect(config.supportedDistributions).toEqual(["bookworm", "trixie"]);
  });

  it("rejects invalid numeric settings", () => {
    expect(() => loadConfig({ PORT: "0" })).toThrow("PORT must be a positive integer");
  });

  it("parses the workspace retention setting", () => {
    expect(loadConfig({ KEEP_WORKSPACES: "false" }).keepWorkspaces).toBe(false);
    expect(loadConfig({ KEEP_WORKSPACES: "yes" }).keepWorkspaces).toBe(true);
    expect(() => loadConfig({ KEEP_WORKSPACES: "sometimes" })).toThrow("KEEP_WORKSPACES must be a boolean");
  });

  it("reads the reprepro signing key from the environment", () => {
    expect(loadConfig({ REPREPRO_SIGN_WITH: "test-signing-key" }).repreproSignWith)
      .toBe("test-signing-key");
  });
});
