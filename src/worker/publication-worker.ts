import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "../config.js";
import { RepreproPublisher } from "../publishing/publisher.js";

export interface PublicationWorkerOptions {
  publisher?: RepreproPublisher;
}

export class PublicationWorker {
  private readonly publisher: RepreproPublisher;

  constructor(
    private readonly database: DatabaseSync,
    private readonly config: AppConfig,
    options: PublicationWorkerOptions = {}
  ) {
    this.publisher = options.publisher ?? new RepreproPublisher(database, config);
  }

  async runOnce(): Promise<boolean> {
    const publication = this.claimNext();
    if (!publication) {
      return false;
    }

    console.info(
      `[publication-worker] Starting publication ${publication.id} for repository ${publication.distribution}`
    );
    try {
      const result = await this.publisher.publishExisting(publication.id, publication.distribution);
      console.info(
        `[publication-worker] Publication ${publication.id} for repository ${publication.distribution} succeeded`
        + ` (${result.candidates.length} package(s))`
      );
    } catch (error: unknown) {
      // The publisher persists the failure and output for inspection.
      const details = error instanceof Error ? error.message : String(error);
      console.error(
        `[publication-worker] Publication ${publication.id} for repository ${publication.distribution} failed: ${details}`
      );
    }
    return true;
  }

  private claimNext(): PublicationWorkItem | undefined {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare(
        `SELECT id, distribution_code AS distribution
         FROM publishes
         WHERE status = 'queued'
         ORDER BY created_at, id
         LIMIT 1`
      ).get() as PublicationWorkItem | undefined;
      if (!row) {
        this.database.exec("COMMIT");
        return undefined;
      }

      const result = this.database.prepare(
        `UPDATE publishes
         SET status = 'running', updated_at = ?
         WHERE id = ? AND status = 'queued'`
      ).run(new Date().toISOString(), row.id);
      this.database.exec("COMMIT");
      return Number(result.changes) === 1 ? row : undefined;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

interface PublicationWorkItem {
  id: number;
  distribution: string;
}
