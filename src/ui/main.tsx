import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

type PackageRecord = {
  id: number; name: string; provider: string; repository: string; ref: string; enabled: boolean; sourceUrl: string;
};
type BuildRecord = {
  id: number; packageId: number; packageName: string; distribution: string; architecture: string;
  requestedRef: string; resolvedCommit: string | null; executor: string; status: string; version: string | null;
  failureMessage: string | null; remoteRunId: string | null; createdAt: string;
};
type Publication = { id: number; distribution: string; status: string; createdAt: string; output: string | null };
type Distribution = { code: string; family: string; enabled: boolean };
type SystemSettings = Record<string, string>;
const queueStatuses = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
const queueLabels: Record<typeof queueStatuses[number], string> = {
  queued: "Pending",
  running: "Underway",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled"
};
const QUEUE_PAGE_SIZE = 10;
const PUBLICATION_PAGE_SIZE = 3;

function BuildLog({ buildId }: { buildId: number }) {
  const [log, setLog] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const showLog = async () => {
    if (log !== null) {
      setLog(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`api/builds/${buildId}/log`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? `Unable to load log (${response.status})`);
      }
      setLog(await response.text());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load log");
    } finally {
      setLoading(false);
    }
  };

  return <div>
    <button className="secondary" type="button" onClick={() => void showLog()} disabled={loading}>
      {loading ? "Loading..." : log === null ? "View log" : "Hide log"}
    </button>
    {error && <div className="error">{error}</div>}
    {log !== null && <pre>{log}</pre>}
  </div>;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (options?.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `Request failed (${response.status})`);
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export function App() {
  const [packages, setPackages] = useState<PackageRecord[]>([]);
  const [builds, setBuilds] = useState<BuildRecord[]>([]);
  const [distributions, setDistributions] = useState<Distribution[]>([]);
  const [publications, setPublications] = useState<Publication[]>([]);
  const [settings, setSettings] = useState<SystemSettings>({});
  const [packageSearch, setPackageSearch] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [queuePage, setQueuePage] = useState(1);
  const [publicationPage, setPublicationPage] = useState(1);
  const [rebuilding, setRebuilding] = useState<string | null>(null);
  const [editingPackage, setEditingPackage] = useState<PackageRecord | null>(null);
  const [confirmDeletePackage, setConfirmDeletePackage] = useState<PackageRecord | null>(null);
  const [savingPackage, setSavingPackage] = useState(false);
  const [deletingPackage, setDeletingPackage] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const refresh = async () => {
    try {
      const [nextPackages, nextBuilds, nextDistributions, nextPublications, nextSettings] = await Promise.all([
        request<PackageRecord[]>("api/packages"),
        request<BuildRecord[]>("api/builds"),
        request<Distribution[]>("api/distributions"),
        request<Publication[]>("api/publications"),
        request<SystemSettings>("api/settings")
      ]);
      setPackages(nextPackages); setBuilds(nextBuilds);
      setDistributions(nextDistributions.filter((item) => item.enabled));
      setPublications(nextPublications);
      setSettings(nextSettings);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load application data");
    }
  };
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const latest = useMemo(() => {
    const result = new Map<string, BuildRecord>();
    for (const build of builds) {
      if (build.status !== "succeeded") {
        continue;
      }
      const key = `${build.packageId}:${build.distribution}`;
      if (!result.has(key) || result.get(key)!.id < build.id) result.set(key, build);
    }
    return result;
  }, [builds]);
  const latestAttempts = useMemo(() => {
    const result = new Map<string, BuildRecord>();
    for (const build of builds) {
      const key = `${build.packageId}:${build.distribution}`;
      if (!result.has(key) || result.get(key)!.id < build.id) result.set(key, build);
    }
    return result;
  }, [builds]);
  const queueCounts = useMemo(() => Object.fromEntries(
    queueStatuses.map((status) => [status, builds.filter((build) => build.status === status).length])
  ) as Record<typeof queueStatuses[number], number>, [builds]);
  const queueBuilds = useMemo(
    () => [...builds].sort((left, right) => right.id - left.id),
    [builds]
  );
  const queuePageCount = Math.max(1, Math.ceil(queueBuilds.length / QUEUE_PAGE_SIZE));
  const visibleQueueBuilds = queueBuilds.slice(
    (queuePage - 1) * QUEUE_PAGE_SIZE,
    queuePage * QUEUE_PAGE_SIZE
  );
  useEffect(() => {
    setQueuePage((current) => Math.min(current, queuePageCount));
  }, [queuePageCount]);
  const publicationPageCount = Math.max(1, Math.ceil(publications.length / PUBLICATION_PAGE_SIZE));
  const visiblePublications = publications.slice(
    (publicationPage - 1) * PUBLICATION_PAGE_SIZE,
    publicationPage * PUBLICATION_PAGE_SIZE
  );
  useEffect(() => {
    setPublicationPage((current) => Math.min(current, publicationPageCount));
  }, [publicationPageCount]);

  const createPackage = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await request("api/packages", { method: "POST", body: JSON.stringify({
        name: data.get("name"), provider: data.get("provider"), repository: data.get("repository"), ref: data.get("ref")
      })});
      event.currentTarget.reset(); setMessage("Package added"); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to add package"); }
  };

  const createBuild = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const selected = data.getAll("distribution") as string[];
    const packageRecord = packages.find((item) => item.name === packageSearch);
    if (!packageRecord) {
      setError("Please select a package from the package suggestions");
      return;
    }
    try {
      await request("api/builds", { method: "POST", body: JSON.stringify({
        packageId: packageRecord.id, distributions: selected,
        executor: data.get("executor"), architecture: data.get("architecture") || "amd64"
      })});
      setMessage("Build queued"); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to queue build"); }
  };

  const rebuild = async (packageId: number, distribution: string, architecture: string) => {
    const key = `${packageId}:${distribution}`;
    setRebuilding(key);
    try {
      await request("api/builds", {
        method: "POST",
        body: JSON.stringify({
          packageId,
          distributions: [distribution],
          architecture,
          executor: "github-actions"
        })
      });
      setMessage(`Rebuild queued for ${distribution} via GitHub Actions`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to queue rebuild");
    } finally {
      setRebuilding(null);
    }
  };

  const publish = async (distribution: string) => {
    try {
      await request("api/publications", { method: "POST", body: JSON.stringify({ distribution })});
      setMessage(`Publication queued for ${distribution}`); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to queue publication"); }
  };
  const savePackage = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingPackage) {
      return;
    }
    setSavingPackage(true);
    try {
      await request(`api/packages/${editingPackage.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editingPackage.name,
          provider: editingPackage.provider,
          repository: editingPackage.repository,
          ref: editingPackage.ref,
          enabled: editingPackage.enabled
        })
      });
      setEditingPackage(null);
      setMessage("Package updated");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update package");
    } finally {
      setSavingPackage(false);
    }
  };
  const deletePackage = async () => {
    if (!confirmDeletePackage) {
      return;
    }
    setDeleteError("");
    setDeletingPackage(true);
    try {
      await request(`api/packages/${confirmDeletePackage.id}`, { method: "DELETE" });
      if (expanded === confirmDeletePackage.id) {
        setExpanded(null);
      }
      setConfirmDeletePackage(null);
      setEditingPackage(null);
      setMessage("Package deleted");
      await refresh();
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : "Unable to delete package");
    } finally {
      setDeletingPackage(false);
    }
  };
  const remoteRunUrl = (build: BuildRecord): string | null => {
    if (build.executor !== "github-actions" || !build.remoteRunId || !settings.github_repository) {
      return null;
    }
    return `https://github.com/${settings.github_repository}/actions/runs/${encodeURIComponent(build.remoteRunId)}`;
  };
  const githubWorkflowUrl = (build: BuildRecord): string | null => {
    if (build.executor !== "github-actions" || !settings.github_repository || !settings.github_workflow) {
      return null;
    }
    return `https://github.com/${settings.github_repository}/actions/workflows/${encodeURIComponent(settings.github_workflow)}`;
  };
  const failureUrl = (build: BuildRecord): string =>
    remoteRunUrl(build) ?? `api/builds/${build.id}/log`;
  const activeBuildUrl = (build: BuildRecord): string =>
    remoteRunUrl(build) ?? githubWorkflowUrl(build) ?? `api/builds/${build.id}/log`;

  return <div>
    <header><h1>Debian Package Build System</h1><p className="muted">Build history, root-cause analysis, and reprepro publication.</p></header>
    {error && <p className="error">{error}</p>}
    {message && <p>{message}</p>}
    <section><h2>Queue build</h2><form onSubmit={createBuild}>
      <div className="grid">
        <label>Package
          <input
            name="packageSearch"
            list="package-options"
            value={packageSearch}
            onChange={(event) => setPackageSearch(event.target.value)}
            placeholder="Search packages..."
            required
          />
          <datalist id="package-options">
            {packages.map((item) => <option key={item.id} value={item.name}>{item.provider}:{item.repository}</option>)}
          </datalist>
        </label>
        <label>Executor<select name="executor" defaultValue="local"><option value="local">Local worker (debcraft)</option><option value="sbuild">Local worker (sbuild)</option><option value="github-actions">GitHub Actions</option></select></label>
        <label>Architecture<input name="architecture" defaultValue="amd64" /></label>
      </div>
      <p>Distributions</p><div className="checks">{distributions.map((item) => <label key={item.code}><input type="checkbox" name="distribution" value={item.code} defaultChecked />{item.code}</label>)}</div>
      <button type="submit">Queue build</button>
    </form></section>
    <section><h2>Build queue</h2>
      <div className="queue-grid">
        {queueStatuses.map((status) => <div className={`queue-card ${status}`} key={status}>
          <span>{queueLabels[status]}</span><strong>{queueCounts[status]}</strong>
        </div>)}
      </div>
      <table><thead><tr><th>Build</th><th>Package</th><th>Distribution</th><th>Status</th><th>Executor</th><th>Created</th><th>Remote run</th><th>Log</th></tr></thead><tbody>
        {visibleQueueBuilds.map((build) => <tr key={build.id}>
          <td>#{build.id}</td><td>{build.packageName}</td><td>{build.distribution}</td>
          <td className={`status ${build.status}`}>{queueLabels[build.status as typeof queueStatuses[number]] ?? build.status}</td>
          <td>{build.executor}</td><td>{new Date(build.createdAt).toLocaleString()}</td>
          <td>{remoteRunUrl(build) && <a href={remoteRunUrl(build)!} target="_blank" rel="noreferrer">GitHub Actions run</a>}</td>
          <td><BuildLog buildId={build.id} /></td>
        </tr>)}
      </tbody></table>
      {builds.length === 0 && <p className="muted">No builds have been queued yet.</p>}
      {queueBuilds.length > QUEUE_PAGE_SIZE && <nav className="pagination" aria-label="Build queue pages">
        <button
          className="secondary"
          type="button"
          disabled={queuePage === 1}
          onClick={() => setQueuePage((current) => Math.max(1, current - 1))}
        >
          Previous
        </button>
        <span>Page {queuePage} of {queuePageCount}</span>
        <button
          className="secondary"
          type="button"
          disabled={queuePage === queuePageCount}
          onClick={() => setQueuePage((current) => Math.min(queuePageCount, current + 1))}
        >
          Next
        </button>
      </nav>}
    </section>
    <section><h2>Packages</h2><table><thead><tr><th>Package</th><th>Source</th>{distributions.map((item) => <th key={item.code}>{item.code}</th>)}<th>Actions</th></tr></thead><tbody>
      {packages.map((item) => <tr key={item.id}><td><strong>{item.name}</strong><br /><span className="muted">{item.ref}</span></td><td><a href={item.sourceUrl} target="_blank" rel="noreferrer">{item.provider}:{item.repository}</a></td>{distributions.map((distribution) => {
        const build = latest.get(`${item.id}:${distribution.code}`);
        const latestAttempt = latestAttempts.get(`${item.id}:${distribution.code}`);
        const rebuildKey = `${item.id}:${distribution.code}`;
        return <td key={distribution.code}><div className="distribution-cell">
          {build
            ? <span className="status succeeded package-version">{build.version ?? "Succeeded"}</span>
            : latestAttempt?.status === "failed"
              ? <a
                className="status failed"
                href={failureUrl(latestAttempt)}
                target="_blank"
                rel="noreferrer"
              >
                Failed
              </a>
              : latestAttempt?.status === "queued" || latestAttempt?.status === "running"
                ? <a
                  className={`status ${latestAttempt.status}`}
                  href={activeBuildUrl(latestAttempt)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {latestAttempt.status === "queued" ? "Pending" : "Building"}
                </a>
              : <span className="muted">—</span>}
          <button
            className="secondary rebuild-button"
            type="button"
            title={`Rebuild ${item.name} for ${distribution.code} via GitHub Actions`}
            aria-label={`Rebuild ${item.name} for ${distribution.code} via GitHub Actions`}
            disabled={rebuilding === rebuildKey}
            onClick={() => void rebuild(item.id, distribution.code, build?.architecture ?? "amd64")}
          >
            ↻
          </button>
        </div></td>;
      })}<td><div className="package-actions">
        <button className="secondary" onClick={() => setExpanded(expanded === item.id ? null : item.id)}>{expanded === item.id ? "Hide history" : "Build history"}</button>
        <button
          className="secondary icon-button"
          type="button"
          title={`Edit ${item.name}`}
          aria-label={`Edit ${item.name}`}
          onClick={() => setEditingPackage(item)}
        >
          ⚙
        </button>
      </div></td></tr>)}
    </tbody></table></section>
    {expanded !== null && <section><h2>Build history: {packages.find((item) => item.id === expanded)?.name}</h2><table><thead><tr><th>ID</th><th>Distribution</th><th>Status</th><th>Executor</th><th>Commit</th><th>Log</th></tr></thead><tbody>
      {builds.filter((item) => item.packageId === expanded).map((build) => <tr key={build.id}>      <td>{build.id}</td><td>{build.distribution}</td><td className={`status ${build.status}`}>{build.status}</td><td>{build.executor}</td><td>{build.resolvedCommit ?? "pending"}</td><td>{build.failureMessage && <div className="error">{build.failureMessage}</div>}<BuildLog buildId={build.id} /></td></tr>)}
    </tbody></table></section>}
    <section><h2>Publications</h2><div className="checks">{distributions.map((item) => <button key={item.code} onClick={() => void publish(item.code)}>Publish {item.code}</button>)}</div>
      {publications.length > 0 && <table><thead><tr><th>Distribution</th><th>Status</th><th>Created</th><th>Details</th></tr></thead><tbody>
        {visiblePublications.map((publication) => <tr key={publication.id}>
          <td>{publication.distribution}</td>
          <td className={`status ${publication.status}`}>{publication.status}</td>
          <td>{new Date(publication.createdAt).toLocaleString()}</td>
          <td>{publication.output ? <details open={publication.status === "failed"}>
            <summary>{publication.status === "failed" ? "Show error details" : "Show output"}</summary>
            <pre>{publication.output}</pre>
          </details> : <span className="muted">No output recorded</span>}</td>
        </tr>)}
      </tbody></table>}
      {publications.length > PUBLICATION_PAGE_SIZE && <nav className="pagination" aria-label="Publication pages">
        <button
          className="secondary"
          type="button"
          disabled={publicationPage === 1}
          onClick={() => setPublicationPage((current) => Math.max(1, current - 1))}
        >
          Previous
        </button>
        <span>Page {publicationPage} of {publicationPageCount}</span>
        <button
          className="secondary"
          type="button"
          disabled={publicationPage === publicationPageCount}
          onClick={() => setPublicationPage((current) => Math.min(publicationPageCount, current + 1))}
        >
          Next
        </button>
      </nav>}
    </section>
    <section><h2>Register package</h2><form onSubmit={createPackage} className="grid">
      <label>Name<input name="name" required /></label>
      <label>Provider<select name="provider" defaultValue="github"><option>github</option><option>salsa</option><option>codeberg</option><option>local</option></select></label>
      <label>Repository<input name="repository" placeholder="owner/project" required /></label>
      <label>Branch/tag/commit<input name="ref" defaultValue="main" required /></label>
      <button type="submit">Add package</button>
    </form></section>
    {editingPackage && <div className="modal-backdrop">
      <div className="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-package-title">
        <h2 id="edit-package-title">Edit package</h2>
        <form onSubmit={(event) => void savePackage(event)}>
          <div className="grid">
            <label>Name<input value={editingPackage.name} onChange={(event) => setEditingPackage({ ...editingPackage, name: event.target.value })} required /></label>
            <label>Provider<select value={editingPackage.provider} onChange={(event) => setEditingPackage({ ...editingPackage, provider: event.target.value })}>
              <option value="github">github</option><option value="salsa">salsa</option><option value="codeberg">codeberg</option><option value="local">local</option>
            </select></label>
            <label>Repository<input value={editingPackage.repository} onChange={(event) => setEditingPackage({ ...editingPackage, repository: event.target.value })} required /></label>
            <label>Branch/tag/commit<input value={editingPackage.ref} onChange={(event) => setEditingPackage({ ...editingPackage, ref: event.target.value })} required /></label>
          </div>
          <label className="checkbox-label"><input type="checkbox" checked={editingPackage.enabled} onChange={(event) => setEditingPackage({ ...editingPackage, enabled: event.target.checked })} /> Enabled</label>
          <div className="dialog-actions">
            <button className="danger" type="button"             onClick={() => {
              setDeleteError("");
              setConfirmDeletePackage(editingPackage);
            }}>Delete</button>
            <span className="dialog-actions-spacer" />
            <button className="secondary" type="button" onClick={() => setEditingPackage(null)} disabled={savingPackage}>Cancel</button>
            <button type="submit" disabled={savingPackage}>{savingPackage ? "Saving..." : "Ok"}</button>
          </div>
        </form>
      </div>
    </div>}
    {confirmDeletePackage && <div className="modal-backdrop">
      <div className="modal-dialog confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-package-title">
        <h2 id="delete-package-title">Delete package?</h2>
        <p>Are you sure you want to delete <strong>{confirmDeletePackage.name}</strong>?</p>
        {deleteError && <p className="error">{deleteError}</p>}
        <div className="dialog-actions">
          <span className="dialog-actions-spacer" />
          <button className="secondary" type="button" onClick={() => setConfirmDeletePackage(null)} disabled={deletingPackage}>Cancel</button>
          <button className="danger" type="button" onClick={() => void deletePackage()} disabled={deletingPackage}>{deletingPackage ? "Deleting..." : "Delete"}</button>
        </div>
      </div>
    </div>}
  </div>;
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("UI root element is missing");
}
createRoot(rootElement).render(<App />);
