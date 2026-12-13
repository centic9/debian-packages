import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./storage/database.js";

describe("health endpoint", () => {
  it("reports a healthy application and database", async () => {
    const database = openDatabase(":memory:");
    const app = buildApp(loadConfig({ DATA_DIR: "/tmp/build-system-test" }), database);

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "ok",
      service: "debian-package-build-system",
      database: "ok"
    });

    await app.close();
    database.close();
  });
});
