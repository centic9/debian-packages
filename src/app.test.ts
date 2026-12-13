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

  it("supports package creation and build requests", async () => {
    const database = openDatabase(":memory:");
    const app = buildApp(loadConfig({ DATA_DIR: "/tmp/build-system-test" }), database);

    const packageResponse = await app.inject({
      method: "POST",
      url: "/api/packages",
      payload: {
        name: "example",
        provider: "github",
        repository: "owner/example",
        ref: "main"
      }
    });
    expect(packageResponse.statusCode).toBe(201);
    const packageRecord = packageResponse.json();

    const buildResponse = await app.inject({
      method: "POST",
      url: "/api/builds",
      payload: {
        packageId: packageRecord.id,
        distributions: ["bookworm", "noble"]
      }
    });
    expect(buildResponse.statusCode).toBe(202);
    expect(buildResponse.json().builds).toHaveLength(2);

    const invalidResponse = await app.inject({
      method: "POST",
      url: "/api/packages",
      payload: {
        name: "invalid",
        provider: "unknown",
        repository: "owner/example",
        ref: "main"
      }
    });
    expect(invalidResponse.statusCode).toBe(400);

    await app.close();
    database.close();
  });
});
