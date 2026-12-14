import Fastify, { type FastifyInstance } from "fastify";
import { LogAnalyzer } from "./analysis/log-analyzer.js";
import type { AppConfig } from "./config.js";
import { registerApiRoutes } from "./api/routes.js";
import {
  DomainError,
  DomainRepository,
  initializeDomain
} from "./domain/repository.js";
import type { DatabaseConnection } from "./storage/database.js";
import { RemoteBuildWorker } from "./worker/remote-worker.js";

export function buildApp(config: AppConfig, database: DatabaseConnection): FastifyInstance {
  const app = Fastify({ logger: { level: config.logLevel } });
  initializeDomain(database.connection, config);
  registerApiRoutes(
    app,
    new DomainRepository(database.connection, config),
    new RemoteBuildWorker(database.connection, config),
    new LogAnalyzer(database.connection)
  );

  app.get("/health", async () => ({
    status: "ok",
    service: "debian-package-build-system",
    database: database.connection.isOpen ? "ok" : "closed"
  }));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }

    request.log.error(error);
    return reply.code(500).send({ error: "Internal server error" });
  });

  return app;
}
