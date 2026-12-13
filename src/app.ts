import Fastify, { type FastifyInstance } from "fastify";
import type { AppConfig } from "./config.js";
import type { DatabaseConnection } from "./storage/database.js";

export function buildApp(config: AppConfig, database: DatabaseConnection): FastifyInstance {
  const app = Fastify({ logger: { level: config.logLevel } });

  app.get("/health", async () => ({
    status: "ok",
    service: "debian-package-build-system",
    database: database.connection.isOpen ? "ok" : "closed"
  }));

  return app;
}
