import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface DatabaseConnection {
  connection: DatabaseSync;
  close: () => void;
}

interface Migration {
  version: number;
  fileName: string;
}

const MIGRATIONS: Migration[] = [
  { version: 1, fileName: "001_initial.sql" },
  { version: 2, fileName: "002_domain.sql" },
  { version: 3, fileName: "003_worker.sql" },
  { version: 4, fileName: "004_remote_worker.sql" },
  { version: 5, fileName: "005_log_analysis.sql" },
  { version: 6, fileName: "006_initial_packages.sql" },
  { version: 7, fileName: "007_sbuild_executor.sql" }
];

export function openDatabase(databasePath: string): DatabaseConnection {
  const connection = new DatabaseSync(databasePath);
  connection.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  applyMigrations(connection);

  return {
    connection,
    close: () => connection.close()
  };
}

function applyMigrations(connection: DatabaseSync): void {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const migrationDirectory = path.join(path.dirname(new URL(import.meta.url).pathname), "migrations");
  const applied = connection
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all() as Array<{ version: number }>;
  const appliedVersions = new Set(applied.map((row) => row.version));

  const insertMigration = connection.prepare(
    "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)"
  );

  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationDirectory, migration.fileName), "utf8");
    connection.exec("BEGIN");
    try {
      connection.exec(sql);
      insertMigration.run(migration.version, new Date().toISOString());
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  }
}
