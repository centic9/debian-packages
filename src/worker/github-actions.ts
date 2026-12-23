import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import type { BuildWorkItem } from "../domain/repository.js";
import { runCommand } from "./command.js";
import type { BuildExecutionResult } from "./local-executor.js";

export interface RemoteRunStatus {
  status: string;
  conclusion: string | null;
  headSha: string | null;
}

export interface RemoteBuildClient {
  dispatch(build: BuildWorkItem): Promise<{ dispatchedAt: string; runId?: number }>;
  findRun(build: BuildWorkItem, dispatchedAt: string): Promise<number | undefined>;
  getRunStatus(runId: number): Promise<RemoteRunStatus>;
  downloadArtifacts(build: BuildWorkItem, runId: number, targetDirectory: string): Promise<BuildExecutionResult>;
}

interface GitHubRun {
  id: number;
  name: string | null;
  status: string;
  conclusion: string | null;
  head_sha: string | null;
  created_at: string;
}

const RUN_LOOKUP_ATTEMPTS = 10;
const RUN_LOOKUP_DELAY_MS = 1_000;

export class GitHubActionsClient implements RemoteBuildClient {
  constructor(
    private readonly config: AppConfig,
    private readonly fetcher: typeof fetch = fetch,
    private readonly command = runCommand,
    private readonly sleep: (milliseconds: number) => Promise<void> = delay
  ) {}

  async dispatch(build: BuildWorkItem): Promise<{ dispatchedAt: string; runId?: number }> {
    const dispatchedAt = new Date().toISOString();
    await this.request(
      `/repos/${this.config.githubRepository}/actions/workflows/${encodeURIComponent(this.config.githubWorkflow)}/dispatches`,
      {
        method: "POST",
        body: JSON.stringify({
          ref: this.config.githubRef,
          inputs: {
            build_id: String(build.id),
            source_provider: build.provider,
            source_repository: build.repository,
            source_ref: build.sourceRef,
            distribution: build.distribution,
            architecture: build.architecture,
            debcraft_repository: githubRepositoryPath(this.config.debcraftRepository),
            debcraft_ref: build.debcraftRef ?? this.config.debcraftRef
          }
        })
      }
    );
    return {
      dispatchedAt,
      runId: await this.findRunWithRetry(build, dispatchedAt)
    };
  }

  async findRun(build: BuildWorkItem, dispatchedAt: string): Promise<number | undefined> {
    const payload = await this.request<{ workflow_runs: GitHubRun[] }>(
      `/repos/${this.config.githubRepository}/actions/workflows/${encodeURIComponent(this.config.githubWorkflow)}/runs?event=workflow_dispatch&per_page=50`
    );
    const lowerBound = new Date(dispatchedAt).getTime() - 120_000;
    return payload.workflow_runs
      .filter((run) => (run.name ?? "").includes(`build-${build.id} -`))
      .filter((run) => new Date(run.created_at).getTime() >= lowerBound)
      .sort((left, right) => right.id - left.id)[0]?.id;
  }

  private async findRunWithRetry(
    build: BuildWorkItem,
    dispatchedAt: string
  ): Promise<number | undefined> {
    for (let attempt = 0; attempt < RUN_LOOKUP_ATTEMPTS; attempt += 1) {
      try {
        const runId = await this.findRun(build, dispatchedAt);
        if (runId) {
          return runId;
        }
      } catch {
        // The dispatch succeeded, so a temporary lookup failure must not turn
        // the build into a false dispatch failure. The periodic synchronizer
        // will retry the lookup.
      }
      if (attempt < RUN_LOOKUP_ATTEMPTS - 1) {
        await this.sleep(RUN_LOOKUP_DELAY_MS);
      }
    }
    return undefined;
  }

  async getRunStatus(runId: number): Promise<RemoteRunStatus> {
    const run = await this.request<GitHubRun>(`/repos/${this.config.githubRepository}/actions/runs/${runId}`);
    return {
      status: run.status,
      conclusion: run.conclusion,
      headSha: run.head_sha
    };
  }

  async downloadArtifacts(
    build: BuildWorkItem,
    runId: number,
    targetDirectory: string
  ): Promise<BuildExecutionResult> {
    const payload = await this.request<{ artifacts: Array<{ name: string; archive_download_url: string }> }>(
      `/repos/${this.config.githubRepository}/actions/runs/${runId}/artifacts?per_page=100`
    );
    const artifacts = payload.artifacts.filter((artifact) => artifact.name.startsWith(`build-${build.id}-`));
    if (artifacts.length === 0) {
      throw new Error(`No artifacts found for GitHub Actions run ${runId}`);
    }

    await fs.mkdir(targetDirectory, { recursive: true });
    const logs: string[] = [];
    for (const artifact of artifacts) {
      const archive = path.join(targetDirectory, `${sanitize(artifact.name)}.zip`);
      const response = await this.fetcher(artifact.archive_download_url, {
        headers: this.headers()
      });
      if (!response.ok) {
        throw new Error(`GitHub artifact download failed with HTTP ${response.status}`);
      }
      await fs.writeFile(archive, Buffer.from(await response.arrayBuffer()));
      await this.command("unzip", ["-q", "-o", archive, "-d", targetDirectory]);
      logs.push(`Downloaded artifact ${artifact.name}`);
    }

    const packageFiles = await findFiles(targetDirectory, (file) => file.endsWith(".deb"));
    if (packageFiles.length === 0) {
      throw new Error(`GitHub Actions run ${runId} completed without a .deb artifact`);
    }
    const logFiles = await findFiles(targetDirectory, (file) => path.basename(file) === "build.log");
    for (const logFile of logFiles) {
      logs.push(await fs.readFile(logFile, "utf8"));
    }
    const commitFiles = await findFiles(targetDirectory, (file) => path.basename(file) === "commit.txt");
    const resolvedCommit = commitFiles.length > 0
      ? (await fs.readFile(commitFiles[0], "utf8")).trim()
      : "";

    return {
      resolvedCommit,
      packageFiles,
      log: logs.join("\n")
    };
  }

  private async request<T = unknown>(
    resource: string,
    init: RequestInit = {},
    allowEmpty = true
  ): Promise<T> {
    const response = await this.fetcher(`${this.config.githubApiBaseUrl}${resource}`, {
      ...init,
      headers: {
        ...this.headers(),
        ...(init.headers ?? {})
      }
    });
    if (!response.ok) {
      throw new Error(`GitHub API request failed with HTTP ${response.status}`);
    }
    if (allowEmpty && response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  private headers(): Record<string, string> {
    if (!this.config.githubToken) {
      throw new Error("GITHUB_TOKEN is required for GitHub Actions builds");
    }
    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.config.githubToken}`,
      "X-GitHub-Api-Version": "2022-11-28"
    };
  }
}

function githubRepositoryPath(repository: string): string {
  const trimmed = repository.trim();
  const match = trimmed.match(
    /^(?:https?:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i
  );
  return match?.[1] ?? trimmed.replace(/\.git$/, "");
}

async function findFiles(
  directory: string,
  predicate: (filePath: string) => boolean
): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findFiles(fullPath, predicate)));
    } else if (entry.isFile() && predicate(fullPath)) {
      files.push(fullPath);
    }
  }
  return files;
}

function sanitize(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
