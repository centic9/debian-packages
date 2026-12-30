import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "../config.js";
import { DomainRepository } from "../domain/repository.js";
import { CommandError, runCommand, type CommandResult } from "../worker/command.js";

export interface PublicationCandidate {
  buildId: number;
  packageName: string;
  version: string;
  architecture: string;
  filePath: string;
  distribution: string;
}

export interface VersionComparator {
  compare(left: string, right: string): Promise<number>;
}

export interface PublicationResult {
  publicationId: number;
  distribution: string;
  dryRun: boolean;
  candidates: PublicationCandidate[];
  output: string;
}

export class DpkgVersionComparator implements VersionComparator {
  private verified = false;

  constructor(private readonly command = runCommand) {}

  async compare(left: string, right: string): Promise<number> {
    if (!this.verified) {
      await this.command("dpkg", ["--version"]);
      this.verified = true;
    }
    if (left === right) {
      return 0;
    }
    try {
      await this.command("dpkg", ["--compare-versions", left, "lt", right]);
      return -1;
    } catch {
      await this.command("dpkg", ["--compare-versions", left, "gt", right]);
      return 1;
    }
  }
}

export class RepreproPublisher {
  private readonly repository: DomainRepository;
  private readonly comparator: VersionComparator;
  private readonly command: (command: string, args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv }) => Promise<CommandResult>;

  constructor(
    private readonly database: DatabaseSync,
    private readonly config: AppConfig,
    options: {
      comparator?: VersionComparator;
      command?: typeof runCommand;
    } = {}
  ) {
    this.repository = new DomainRepository(database, config);
    this.comparator = options.comparator ?? new DpkgVersionComparator(options.command);
    this.command = options.command ?? runCommand;
  }

  async publishAll(distribution?: string, dryRun = false): Promise<PublicationResult[]> {
    const distributions = distribution ? [distribution] : this.config.supportedDistributions;
    const results: PublicationResult[] = [];
    for (const code of distributions) {
      const publicationId = this.repository.createPublication(code);
      results.push(await this.publishPublication(publicationId, code, dryRun));
    }
    return results;
  }

  async publishExisting(publicationId: number, distribution: string, dryRun = false): Promise<PublicationResult> {
    return this.publishPublication(publicationId, distribution, dryRun);
  }

  async selectLatestSuccessful(distribution: string): Promise<PublicationCandidate[]> {
    const rows = this.database.prepare(
      `SELECT b.id AS build_id, o.package_name, o.version, o.architecture,
              o.file_path, b.distribution_code
       FROM builds b
       JOIN packages p ON p.id = b.package_id
       JOIN build_outputs o ON o.build_id = b.id
       WHERE b.status = 'succeeded' AND b.distribution_code = ? AND p.enabled = 1
       ORDER BY p.name, o.architecture, b.id`
    ).all(distribution) as unknown as CandidateRow[];

    const selected = new Map<string, PublicationCandidate>();
    for (const row of rows) {
      const candidate = toCandidate(row);
      const key = `${candidate.packageName}:${candidate.architecture}`;
      const current = selected.get(key);
      if (!current || (await this.comparator.compare(current.version, candidate.version)) < 0 ||
        (current.version === candidate.version && candidate.buildId > current.buildId)) {
        selected.set(key, candidate);
      }
    }
    return [...selected.values()].sort((left, right) =>
      `${left.packageName}:${left.architecture}`.localeCompare(`${right.packageName}:${right.architecture}`)
    );
  }

  private async publishPublication(
    publicationId: number,
    distribution: string,
    dryRun: boolean
  ): Promise<PublicationResult> {
    const output: string[] = [];
    try {
      const candidates = await this.selectLatestSuccessful(distribution);
      if (dryRun) {
        output.push(`Dry run: ${candidates.length} package(s) selected`);
      } else {
        const repositoryPath = await this.ensureRepository(distribution, candidates);
        const publishedNames = new Set(
          await findFiles(repositoryPath, (filePath) => path.extname(filePath) === ".deb")
        );
        const unpublished = candidates.filter((candidate) => {
          const names = [
            path.basename(candidate.filePath),
            `${candidate.packageName}_${candidate.version}_${candidate.architecture}.deb`,
            `${candidate.packageName}_${candidate.version.replaceAll(":", "%3a")}_${candidate.architecture}.deb`
          ];
          return !names.some((name) => publishedNames.has(name));
        });
        if (unpublished.length !== candidates.length) {
          output.push(`Skipped ${candidates.length - unpublished.length} already published package(s)`);
        }
        for (const candidate of unpublished) {
          await validateArtifactPath(candidate.filePath, this.config.artifactsDirectory);
          const result = await this.command("reprepro", [
            "-b",
            repositoryPath,
            "--component",
            "main",
            "--priority",
            "optional",
            "includedeb",
            distribution,
            candidate.filePath
          ]);
          output.push(result.stdout, result.stderr);
        }
        const check = await this.command("reprepro", ["-b", repositoryPath, "check"]);
        const poolCheck = await this.command("reprepro", ["-b", repositoryPath, "checkpool"]);
        output.push(check.stdout, check.stderr, poolCheck.stdout, poolCheck.stderr);
        const cleanup = await this.cleanupReplacedArtifacts(distribution, candidates);
        if (cleanup.artifactCount > 0 || cleanup.directoryCount > 0) {
          output.push(
            `Removed ${cleanup.artifactCount} replaced artifact(s) from ${cleanup.directoryCount} build director${cleanup.directoryCount === 1 ? "y" : "ies"}`
          );
        }
      }
      const result = {
        publicationId,
        distribution,
        dryRun,
        candidates,
        output: output.join("\n")
      };
      this.repository.updatePublication(publicationId, "succeeded", result.output);
      return result;
    } catch (error: unknown) {
      const details = [
        output.join("\n"),
        error instanceof CommandError ? error.stdout : "",
        error instanceof CommandError ? error.stderr : "",
        error instanceof Error ? error.stack ?? error.message : String(error)
      ].filter(Boolean).join("\n");
      this.repository.updatePublication(
        publicationId,
        "failed",
        details || "Repository publication failed"
      );
      throw error;
    }
  }

  private async ensureRepository(
    distribution: string,
    candidates: PublicationCandidate[]
  ): Promise<string> {
    const repositoryPath = path.join(this.config.repositoriesDirectory, "debian", distribution);
    const configDirectory = path.join(repositoryPath, "conf");
    await fs.mkdir(configDirectory, { recursive: true });
    const architectures = [...new Set(
      candidates
        .map((candidate) => candidate.architecture)
        .filter((architecture) => architecture !== "all")
    )];
    await fs.writeFile(
      path.join(configDirectory, "distributions"),
      [
        `Origin: Custom Package Build System`,
        `Label: Custom Debian Repository - ${distribution}`,
        `Codename: ${distribution}`,
        `Architectures: ${architectures.length > 0 ? architectures.join(" ") : "amd64"}`,
        "Components: main",
        `Description: Packages built for ${distribution}`,
        ...(this.config.repreproSignWith ? [`SignWith: ${this.config.repreproSignWith}`] : []),
        ""
      ].join("\n"),
      "utf8"
    );
    return repositoryPath;
  }

  private async cleanupReplacedArtifacts(
    distribution: string,
    candidates: PublicationCandidate[]
  ): Promise<{ artifactCount: number; directoryCount: number }> {
    const replacementByPackage = new Map(
      candidates.map((candidate) => [
        `${candidate.packageName}:${candidate.architecture}`,
        candidate.buildId
      ])
    );
    const rows = this.database.prepare(
      `SELECT b.id AS build_id, o.package_name, o.architecture, o.file_path
       FROM builds b
       JOIN build_outputs o ON o.build_id = b.id
       WHERE b.status = 'succeeded' AND b.distribution_code = ?
       ORDER BY b.id`
    ).all(distribution) as unknown as ArtifactRow[];
    const outputsByBuild = new Map<number, ArtifactRow[]>();
    for (const row of rows) {
      const outputs = outputsByBuild.get(row.build_id) ?? [];
      outputs.push(row);
      outputsByBuild.set(row.build_id, outputs);
    }

    let artifactCount = 0;
    let directoryCount = 0;
    for (const [buildId, outputs] of outputsByBuild) {
      const fullyReplaced = outputs.every((output) => {
        const replacementBuildId = replacementByPackage.get(
          `${output.package_name}:${output.architecture}`
        );
        return replacementBuildId !== undefined && replacementBuildId > buildId;
      });
      if (!fullyReplaced) {
        continue;
      }

      for (const output of outputs) {
        const artifactPath = path.resolve(output.file_path);
        const artifactsRoot = path.resolve(this.config.artifactsDirectory);
        if (
          artifactPath !== artifactsRoot &&
          !artifactPath.startsWith(`${artifactsRoot}${path.sep}`)
        ) {
          continue;
        }
        await fs.rm(artifactPath, { force: true });
        artifactCount += 1;
      }
      const buildDirectory = path.join(this.config.artifactsDirectory, `build-${buildId}`);
      if (await removeEmptyDirectories(buildDirectory)) {
        directoryCount += 1;
      }
    }
    await removeEmptyDirectories(this.config.artifactsDirectory, false);
    return { artifactCount, directoryCount };
  }
}

interface CandidateRow {
  build_id: number;
  package_name: string;
  version: string;
  architecture: string;
  file_path: string;
  distribution_code: string;
}

interface ArtifactRow {
  build_id: number;
  package_name: string;
  architecture: string;
  file_path: string;
}

function toCandidate(row: CandidateRow): PublicationCandidate {
  return {
    buildId: row.build_id,
    packageName: row.package_name,
    version: row.version,
    architecture: row.architecture,
    filePath: row.file_path,
    distribution: row.distribution_code
  };
}

async function validateArtifactPath(filePath: string, artifactsDirectory: string): Promise<void> {
  if (path.extname(filePath) !== ".deb") {
    throw new Error(`Publication artifact is not a Debian package: ${filePath}`);
  }
  const resolvedFile = path.resolve(filePath);
  const resolvedDirectory = path.resolve(artifactsDirectory);
  if (resolvedFile !== resolvedDirectory && !resolvedFile.startsWith(`${resolvedDirectory}${path.sep}`)) {
    throw new Error(`Artifact path is outside the configured artifact storage: ${filePath}`);
  }
  const stat = await fs.stat(resolvedFile);
  if (!stat.isFile()) {
    throw new Error(`Artifact path is not a regular file: ${filePath}`);
  }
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
      files.push(...await findFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(fullPath)) {
      files.push(path.basename(fullPath));
    }
  }
  return files;
}

async function removeEmptyDirectories(directory: string, removeSelf = true): Promise<boolean> {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await removeEmptyDirectories(path.join(directory, entry.name));
    }
  }
  const remaining = await fs.readdir(directory);
  if (remaining.length !== 0 || !removeSelf) {
    return false;
  }
  await fs.rmdir(directory);
  return true;
}
