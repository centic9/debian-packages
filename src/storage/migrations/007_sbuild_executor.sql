ALTER TABLE build_outputs RENAME TO build_outputs_old;
ALTER TABLE log_findings RENAME TO log_findings_old;
DROP INDEX IF EXISTS log_findings_signature_idx;
DROP INDEX IF EXISTS builds_package_idx;
DROP INDEX IF EXISTS builds_status_idx;
ALTER TABLE builds RENAME TO builds_old;

CREATE TABLE builds (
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
  updated_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  claimed_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  log_path TEXT,
  failure_message TEXT,
  remote_dispatched_at TEXT,
  remote_status TEXT
);

INSERT INTO builds (
  id, package_id, distribution_code, architecture, requested_ref, resolved_commit,
  debcraft_ref, executor, status, remote_run_id, created_at, updated_at, attempts,
  claimed_by, claimed_at, started_at, completed_at, log_path, failure_message,
  remote_dispatched_at, remote_status
)
SELECT
  id, package_id, distribution_code, architecture, requested_ref, resolved_commit,
  debcraft_ref, executor, status, remote_run_id, created_at, updated_at, attempts,
  claimed_by, claimed_at, started_at, completed_at, log_path, failure_message,
  remote_dispatched_at, remote_status
FROM builds_old;

CREATE TABLE build_outputs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  build_id INTEGER NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  package_name TEXT NOT NULL,
  version TEXT NOT NULL,
  architecture TEXT NOT NULL,
  file_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO build_outputs (id, build_id, package_name, version, architecture, file_path, sha256, created_at)
SELECT id, build_id, package_name, version, architecture, file_path, sha256, created_at
FROM build_outputs_old;

CREATE TABLE log_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  build_id INTEGER NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  severity TEXT NOT NULL,
  explanation TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1.0,
  suggested_action TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

INSERT INTO log_findings (
  id, build_id, rule_id, signature, severity, explanation, confidence, suggested_action, created_at
)
SELECT
  id, build_id, rule_id, signature, severity, explanation, confidence, suggested_action, created_at
FROM log_findings_old;

DROP TABLE build_outputs_old;
DROP TABLE log_findings_old;
DROP TABLE builds_old;

CREATE INDEX builds_package_idx ON builds(package_id, created_at DESC);
CREATE INDEX builds_status_idx ON builds(status, updated_at DESC);
CREATE INDEX log_findings_signature_idx ON log_findings(signature, created_at DESC);
