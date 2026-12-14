import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { DomainRepository, initializeDomain } from "../domain/repository.js";
import { openDatabase } from "../storage/database.js";
import { LogAnalyzer, analyzeLog, redactSecrets } from "./log-analyzer.js";

describe("log analysis", () => {
  it("detects root-cause signatures and redacts credentials", () => {
    const log = [
      "E: Unable to locate package libexample-dev",
      "Authorization: Bearer ghp_123456789012345678901234567890",
      "password=super-secret"
    ].join("\n");

    const findings = analyzeLog(log);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: "v1/missing-build-dependency",
      severity: "error"
    });
    expect(redactSecrets(log)).not.toContain("super-secret");
    expect(redactSecrets(log)).not.toContain("ghp_123456789012345678901234567890");
  });

  it("persists findings and aggregates recurring signatures", () => {
    const database = openDatabase(":memory:");
    const config = loadConfig({ DATA_DIR: "/tmp/log-analysis-test" });
    initializeDomain(database.connection, config);
    const repository = new DomainRepository(database.connection, config);
    const packageRecord = repository.createPackage({
      name: "example",
      provider: "github",
      repository: "owner/example",
      ref: "main"
    });
    const [firstBuild] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["bookworm"]
    });
    const [secondBuild] = repository.createBuilds({
      packageId: packageRecord.id,
      distributions: ["noble"]
    });
    const analyzer = new LogAnalyzer(database.connection);
    const log = "dh_auto_test: error: 1 tests failed";

    analyzer.persist(firstBuild.id, log);
    analyzer.persist(secondBuild.id, log);

    expect(analyzer.listForBuild(firstBuild.id)).toHaveLength(1);
    expect(analyzer.listRecurring()).toEqual([
      expect.objectContaining({
        ruleId: "v1/test-failure",
        occurrences: 2
      })
    ]);

    database.close();
  });

  it("identifies missing executable failures", () => {
    const findings = analyzeLog(
      "spawn /var/lib/build/debcraft-home/.local/bin/debcraft ENOENT"
    );

    expect(findings).toEqual([
      expect.objectContaining({
        ruleId: "v1/executable-not-found",
        severity: "error"
      })
    ]);
  });
});
