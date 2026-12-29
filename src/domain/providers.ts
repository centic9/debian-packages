export const SOURCE_PROVIDERS = ["github", "salsa", "codeberg", "local"] as const;
export type SourceProvider = (typeof SOURCE_PROVIDERS)[number];

export interface SourceLocation {
  provider: SourceProvider;
  repository: string;
  ref: string;
}

export interface SourceProviderAdapter {
  provider: SourceProvider;
  cloneUrl(repository: string): string;
  webUrl(repository: string, ref: string): string;
}

function encodeRef(ref: string): string {
  return encodeURIComponent(ref).replaceAll("%2F", "/");
}

const adapters: Record<SourceProvider, SourceProviderAdapter> = {
  github: {
    provider: "github",
    cloneUrl: (repository) => `https://github.com/${repository}.git`,
    webUrl: (repository, ref) => `https://github.com/${repository}/tree/${encodeRef(ref)}`
  },
  salsa: {
    provider: "salsa",
    cloneUrl: (repository) => `https://salsa.debian.org/${repository}.git`,
    webUrl: (repository, ref) =>
      `https://salsa.debian.org/${repository}/-/tree/${encodeRef(ref)}?ref_type=heads`
  },
  codeberg: {
    provider: "codeberg",
    cloneUrl: (repository) => `https://codeberg.org/${repository}.git`,
    webUrl: (repository, ref) => `https://codeberg.org/${repository}/src/tag/${encodeRef(ref)}`
  },
  local: {
    provider: "local",
    cloneUrl: (repository) => repository,
    webUrl: (repository) => repository
  }
};

export function getSourceProvider(provider: string): SourceProviderAdapter {
  if (!isSourceProvider(provider)) {
    throw new Error(`Unsupported source provider: ${provider}`);
  }
  return adapters[provider];
}

export function isSourceProvider(value: string): value is SourceProvider {
  return SOURCE_PROVIDERS.includes(value as SourceProvider);
}

export function validateSourceLocation(source: SourceLocation): void {
  if (!isSourceProvider(source.provider)) {
    throw new Error(`Unsupported source provider: ${source.provider}`);
  }
  if (source.repository.trim() === "") {
    throw new Error("Repository must not be empty");
  }
  if (source.ref.trim() === "") {
    throw new Error("Source ref must not be empty");
  }

  if (source.provider !== "local" && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+$/.test(source.repository)) {
    throw new Error("Hosted repository must use a safe owner/project path");
  }
}
