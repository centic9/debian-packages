import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseConnection } from "./database.js";

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

describe("openDatabase", () => {
  it("applies migrations and enables foreign keys", () => {
    const databasePath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "debian-package-build-system-")),
      "test.db"
    );
    const database = openDatabase(databasePath);
    databases.push(database);

    expect(database.connection.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(database.connection.prepare("SELECT version FROM schema_migrations").all()).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 }
    ]);
    expect(database.connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
      .toEqual(
        expect.arrayContaining([
          { name: "schema_migrations" },
          { name: "system_settings" }
        ])
      );
  });
});
