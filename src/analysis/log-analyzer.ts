import type { DatabaseSync } from "node:sqlite";

export type FindingSeverity = "error" | "warning" | "info";

export interface LogFinding {
  ruleId: string;
  signature: string;
  severity: FindingSeverity;
  explanation: string;
  confidence: number;
  suggestedAction: string;
}

interface LogRule extends Omit<LogFinding, "signature"> {
  pattern: RegExp;
}

const RULES: LogRule[] = [
  {
    ruleId: "v1/missing-build-dependency",
    pattern: /unable to locate package|unmet dependencies|not installable|dependency problems/i,
    severity: "error",
    explanation: "The build environment is missing a required package dependency.",
    confidence: 0.95,
    suggestedAction: "Check the package build dependencies and availability in the target distribution."
  },
  {
    ruleId: "v1/test-failure",
    pattern: /\b(?:failed|failure)\b.*(?:test|tests)|(?:test|tests).*\b(?:failed|failure)\b|dh_auto_test:.*error/i,
    severity: "error",
    explanation: "A package test command failed during the build.",
    confidence: 0.9,
    suggestedAction: "Inspect the failing test output and verify compatibility with the target distribution."
  },
  {
    ruleId: "v1/source-checkout",
    pattern: /^fatal:|could not resolve host|repository .* not found|authentication failed/i,
    severity: "error",
    explanation: "The source repository could not be fetched or checked out.",
    confidence: 0.98,
    suggestedAction: "Verify the provider, repository path, ref, and credentials."
  },
  {
    ruleId: "v1/debcraft-or-gbp",
    pattern: /\b(?:debcraft|gbp)\b.*\b(?:error|failed|failure)\b/i,
    severity: "error",
    explanation: "The debcraft or git-buildpackage tooling reported a build error.",
    confidence: 0.9,
    suggestedAction: "Check the debcraft version and the package's Debian source layout."
  },
  {
    ruleId: "v1/executable-not-found",
    pattern: /\bspawn .* ENOENT\b|\bENOENT\b.*(?:debcraft|executable|command)/i,
    severity: "error",
    explanation: "The worker could not start a required executable.",
    confidence: 0.98,
    suggestedAction: "Verify that the tool was installed at the configured path and that the worker user can execute it."
  },
  {
    ruleId: "v1/unsupported-toolchain",
    pattern: /command not found|no such file or directory|unsupported .*distribution|not available for this release/i,
    severity: "warning",
    explanation: "The build likely requires a tool or platform capability unavailable in this release.",
    confidence: 0.75,
    suggestedAction: "Compare toolchain availability and package metadata across supported releases."
  },
  {
    ruleId: "v1/package-output",
    pattern: /without producing a \.deb|no .*\.deb|invalid .*debian package/i,
    severity: "error",
    explanation: "The build completed without producing a valid Debian package.",
    confidence: 0.92,
    suggestedAction: "Inspect debcraft output paths and Debian package metadata generation."
  }
];

export class LogAnalyzer {
  constructor(private readonly database: DatabaseSync) {}

  analyze(log: string): LogFinding[] {
    const redacted = redactSecrets(log);
    return analyzeLog(redacted);
  }

  persist(buildId: number, log: string, now = new Date()): LogFinding[] {
    const findings = this.analyze(log);
    const timestamp = now.toISOString();
    this.database.exec("BEGIN");
    try {
      this.database.prepare("DELETE FROM log_findings WHERE build_id = ?").run(buildId);
      const insert = this.database.prepare(
        `INSERT INTO log_findings
         (build_id, rule_id, signature, severity, explanation, confidence, suggested_action, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const finding of findings) {
        insert.run(
          buildId,
          finding.ruleId,
          finding.signature,
          finding.severity,
          finding.explanation,
          finding.confidence,
          finding.suggestedAction,
          timestamp
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    return findings;
  }

  listForBuild(buildId: number): Array<LogFinding & { id: number; createdAt: string }> {
    const rows = this.database.prepare(
      `SELECT id, rule_id, signature, severity, explanation, confidence, suggested_action, created_at
       FROM log_findings WHERE build_id = ? ORDER BY id`
    ).all(buildId) as unknown as FindingRow[];
    return rows.map(toFinding);
  }

  listRecurring(): Array<{ signature: string; ruleId: string; occurrences: number; lastSeenAt: string }> {
    const rows = this.database.prepare(
      `SELECT signature, rule_id, COUNT(*) AS occurrences, MAX(created_at) AS last_seen_at
       FROM log_findings GROUP BY signature, rule_id ORDER BY occurrences DESC, last_seen_at DESC`
    ).all() as unknown as RecurringFindingRow[];
    return rows.map((row) => ({
      signature: row.signature,
      ruleId: row.rule_id,
      occurrences: row.occurrences,
      lastSeenAt: row.last_seen_at
    }));
  }
}

export function analyzeLog(log: string): LogFinding[] {
  const lines = redactSecrets(log).split(/\r?\n/);
  const findings: LogFinding[] = [];
  for (const rule of RULES) {
    const matchingLine = lines.find((line) => rule.pattern.test(line));
    if (matchingLine) {
      findings.push({
        ruleId: rule.ruleId,
        signature: `${rule.ruleId}:${normalizeSignature(matchingLine)}`,
        severity: rule.severity,
        explanation: rule.explanation,
        confidence: rule.confidence,
        suggestedAction: rule.suggestedAction
      });
    }
  }
  return findings;
}

export function redactSecrets(log: string): string {
  return log
    .replace(/(gh[pousr]_[A-Za-z0-9_]{20,})/g, "[REDACTED_GITHUB_TOKEN]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+/gi, "$1[REDACTED]")
    .replace(/((?:token|password|secret)\s*[=:]\s*)\S+/gi, "$1[REDACTED]");
}

function normalizeSignature(line: string): string {
  return line.trim().replace(/\s+/g, " ").slice(0, 240);
}

interface FindingRow {
  id: number;
  rule_id: string;
  signature: string;
  severity: FindingSeverity;
  explanation: string;
  confidence: number;
  suggested_action: string;
  created_at: string;
}

interface RecurringFindingRow {
  signature: string;
  rule_id: string;
  occurrences: number;
  last_seen_at: string;
}

function toFinding(row: FindingRow): LogFinding & { id: number; createdAt: string } {
  return {
    id: row.id,
    ruleId: row.rule_id,
    signature: row.signature,
    severity: row.severity,
    explanation: row.explanation,
    confidence: row.confidence,
    suggestedAction: row.suggested_action,
    createdAt: row.created_at
  };
}
