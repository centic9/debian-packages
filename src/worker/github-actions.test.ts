import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { BuildWorkItem } from "../domain/repository.js";
import { GitHubActionsClient } from "./github-actions.js";

describe("GitHubActionsClient", () => {
  it("returns the discovered workflow run id after dispatch", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const client = new GitHubActionsClient(
      loadConfig({
        DATA_DIR: "/tmp/debian-package-build-system-test",
        GITHUB_TOKEN: "test-token",
        DEBCRAFT_REPOSITORY: "https://github.com/ottok/debcraft.git"
      }),
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        if (String(url).endsWith("/dispatches")) {
          return new Response(null, { status: 204 });
        }
        return Response.json({
          workflow_runs: [{
            id: 123,
            name: "Build build-7 - github/owner/example@main - bookworm-amd64",
            status: "queued",
            conclusion: null,
            head_sha: null,
            created_at: new Date().toISOString()
          }]
        });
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

    const result = await client.dispatch(build);

    const body = JSON.parse(String(requests[0].init.body)) as {
      inputs: { debcraft_repository: string };
    };
    expect(body.inputs.debcraft_repository).toBe("ottok/debcraft");
    expect(result.runId).toBe(123);
    expect(requests).toHaveLength(2);
  });

  it("retries run discovery while GitHub makes the workflow visible", async () => {
    let runLookupCount = 0;
    const client = new GitHubActionsClient(
      loadConfig({
        DATA_DIR: "/tmp/debian-package-build-system-test",
        GITHUB_TOKEN: "test-token"
      }),
      async (url) => {
        if (String(url).endsWith("/dispatches")) {
          return new Response(null, { status: 204 });
        }
        runLookupCount += 1;
        return Response.json({
          workflow_runs: runLookupCount === 1
            ? []
            : [{
              id: 321,
              name: "Build build-7 - github/owner/example@main - bookworm-amd64",
              status: "queued",
              conclusion: null,
              head_sha: null,
              created_at: new Date().toISOString()
            }]
        });
      },
      undefined,
      async () => {}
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

    await expect(client.dispatch(build)).resolves.toMatchObject({ runId: 321 });
    expect(runLookupCount).toBe(2);
  });
});
