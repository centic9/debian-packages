CREATE TABLE IF NOT EXISTS distributions (
  code TEXT PRIMARY KEY,
  family TEXT NOT NULL CHECK (family IN ('debian', 'ubuntu')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'salsa', 'codeberg', 'local')),
  repository TEXT NOT NULL,
  ref TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS builds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  distribution_code TEXT NOT NULL REFERENCES distributions(code),
  architecture TEXT NOT NULL,
  requested_ref TEXT NOT NULL,
  resolved_commit TEXT,
  debcraft_ref TEXT,
  executor TEXT NOT NULL CHECK (executor IN ('local', 'sbuild', 'github-actions')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  remote_run_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS builds_package_idx ON builds(package_id, created_at DESC);
CREATE INDEX IF NOT EXISTS builds_status_idx ON builds(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS build_outputs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  build_id INTEGER NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  package_name TEXT NOT NULL,
  version TEXT NOT NULL,
  architecture TEXT NOT NULL,
  file_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS log_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  build_id INTEGER NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  severity TEXT NOT NULL,
  explanation TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS publishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  distribution_code TEXT NOT NULL REFERENCES distributions(code),
  repository_path TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  output TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
