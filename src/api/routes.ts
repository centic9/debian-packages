import type { FastifyInstance } from "fastify";
import type { LogAnalyzer } from "../analysis/log-analyzer.js";
import {
  DomainError,
  type BuildInput,
  type DomainRepository,
  type PackageInput
} from "../domain/repository.js";
import type { RemoteBuildWorker } from "../worker/remote-worker.js";

interface IdParams {
  id: string;
}

interface PublicationInput {
  distribution: string;
}

function parseId(value: string, type: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new DomainError(400, `${type} id must be a positive integer`);
  }
  return id;
}

export function registerApiRoutes(
  app: FastifyInstance,
  repository: DomainRepository,
  remoteWorker?: RemoteBuildWorker,
  logAnalyzer?: LogAnalyzer
): void {
  app.get("/api/distributions", async () => repository.listDistributions());
  app.get("/api/settings", async () => repository.getSettings());

  app.get("/api/packages", async () => repository.listPackages());
  app.get<{ Params: IdParams }>("/api/packages/:id", async (request) => {
    return repository.getPackage(parseId(request.params.id, "Package"));
  });
  app.post<{ Body: PackageInput }>("/api/packages", async (request, reply) => {
    const result = repository.createPackage(request.body);
    return reply.code(201).send(result);
  });
  app.patch<{ Params: IdParams; Body: Partial<PackageInput> }>("/api/packages/:id", async (request) => {
    return repository.updatePackage(parseId(request.params.id, "Package"), request.body);
  });
  app.delete<{ Params: IdParams }>("/api/packages/:id", async (request, reply) => {
    repository.deletePackage(parseId(request.params.id, "Package"));
    return reply.code(204).send();
  });

  app.get("/api/builds", async () => repository.listBuilds());
  app.get<{ Params: IdParams }>("/api/builds/:id", async (request) => {
    return repository.getBuild(parseId(request.params.id, "Build"));
  });
  app.get<{ Params: IdParams }>("/api/builds/:id/findings", async (request) => {
    const buildId = parseId(request.params.id, "Build");
    repository.getBuild(buildId);
    if (!logAnalyzer) {
      throw new DomainError(503, "Log analyzer is not available");
    }
    return logAnalyzer.listForBuild(buildId);
  });
  app.get<{ Params: IdParams }>("/api/builds/:id/log", async (request, reply) => {
    const logPath = repository.getBuildLogPath(parseId(request.params.id, "Build"));
    if (!logPath) {
      throw new DomainError(404, "Build log is not available");
    }
    try {
      return reply.type("text/plain").send(await fs.readFile(logPath, "utf8"));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        throw new DomainError(404, "Build log is not available");
      }
      throw error;
    }
  });
  app.get<{ Params: IdParams }>("/api/builds/:id/outputs", async (request) => {
    return repository.listBuildOutputs(parseId(request.params.id, "Build"));
  });
  app.get("/api/findings", async () => {
    if (!logAnalyzer) {
      throw new DomainError(503, "Log analyzer is not available");
    }
    return logAnalyzer.listRecurring();
  });
  app.post<{ Body: BuildInput }>("/api/builds", async (request, reply) => {
    const builds = repository.createBuilds(request.body);
    return reply.code(202).send({ builds });
  });
  app.post<{ Params: IdParams }>("/api/builds/:id/sync", async (request) => {
    if (!remoteWorker) {
      throw new DomainError(503, "Remote build worker is not available");
    }
    await remoteWorker.synchronizeBuild(parseId(request.params.id, "Build"));
    return repository.getBuild(parseId(request.params.id, "Build"));
  });

  app.post<{ Body: PublicationInput }>("/api/publications", async (request, reply) => {
    const id = repository.createPublication(request.body.distribution);
    return reply.code(202).send({ id, status: "queued" });
  });
  app.get("/api/publications", async () => repository.listPublications());
}
import fs from "node:fs/promises";
