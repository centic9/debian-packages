import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { BuildWorkItem } from "../domain/repository.js";
import { GitHubActionsClient } from "./github-actions.js";

describe("GitHubActionsClient", () => {
  it("passes the debcraft owner/repository path to workflow dispatch", async () => {
    const requests: RequestInit[] = [];
    const client = new GitHubActionsClient(
      loadConfig({
        DATA_DIR: "/tmp/debian-package-build-system-test",
        GITHUB_TOKEN: "test-token",
        DEBCRAFT_REPOSITORY: "https://github.com/ottok/debcraft.git"
      }),
      async (_url, init) => {
        requests.push(init ?? {});
        return new Response(null, { status: 204 });
      }
    );
    const build: BuildWorkItem = {
      id: 7,
      packageId: 1,
      packageName: "example",
      provider: "github",
      repository: "owner/example",
      sourceRef: "main",
      distribution: "bookworm",
      architecture: "amd64",
      requestedRef: "main",
      resolvedCommit: null,
      debcraftRef: null,
      executor: "github-actions",
      status: "queued",
      version: null,
      failureMessage: null,
      remoteRunId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    await client.dispatch(build);

    const body = JSON.parse(String(requests[0].body)) as {
      inputs: { debcraft_repository: string };
    };
    expect(body.inputs.debcraft_repository).toBe("ottok/debcraft");
  });
});
