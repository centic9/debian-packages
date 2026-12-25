import { loadConfig } from "./config.js";
import { initializeDomain } from "./domain/repository.js";
import { openDatabase } from "./storage/database.js";
import { ensureStorageDirectories } from "./storage/filesystem.js";
import { BuildWorker } from "./worker/build-worker.js";
import { RemoteBuildWorker } from "./worker/remote-worker.js";
import { PublicationWorker } from "./worker/publication-worker.js";

const config = loadConfig();
await ensureStorageDirectories(config);
const database = openDatabase(config.databasePath);
initializeDomain(database.connection, config);
const worker = new BuildWorker(database.connection, config);
const remoteWorker = new RemoteBuildWorker(database.connection, config);
const publicationWorker = new PublicationWorker(database.connection, config);
const oneShot = process.argv.includes("--once");
let stopping = false;
let nextRemoteSync = 0;
let localWorkerRun: Promise<void> | undefined;

const stop = (): void => {
  stopping = true;
};

process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  do {
    if (!localWorkerRun) {
      localWorkerRun = worker.runOnce()
        .then(() => undefined)
        .catch((error) => {
          console.error("[worker] Local worker iteration failed", error);
        })
        .finally(() => {
          localWorkerRun = undefined;
        });
    }

    if (Date.now() >= nextRemoteSync) {
      try {
        await remoteWorker.runOnce();
      } catch (error) {
        console.error("[worker] Remote worker iteration failed", error);
      }
      nextRemoteSync = Date.now() + config.remoteSyncIntervalSeconds * 1000;
    }

    try {
      await publicationWorker.runOnce();
    } catch (error) {
      console.error("[worker] Publication worker iteration failed", error);
    }

    if (oneShot || stopping) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  } while (!stopping);
  await localWorkerRun;
} finally {
  database.close();
}
