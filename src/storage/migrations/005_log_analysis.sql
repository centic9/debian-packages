ALTER TABLE log_findings ADD COLUMN confidence REAL NOT NULL DEFAULT 1.0;
ALTER TABLE log_findings ADD COLUMN suggested_action TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS log_findings_signature_idx ON log_findings(signature, created_at DESC);
