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
let lastRemoteSync = 0;

const stop = (): void => {
  stopping = true;
};

process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  do {
    let processed = false;
    let remoteProcessed = false;
    let publicationProcessed = false;
    try {
      processed = await worker.runOnce();
      const remoteDue = Date.now() - lastRemoteSync >= config.remoteSyncIntervalSeconds * 1000;
      remoteProcessed = remoteDue ? await remoteWorker.runOnce() : false;
      publicationProcessed = await publicationWorker.runOnce();
      if (remoteDue) {
        lastRemoteSync = Date.now();
      }
    } catch (error) {
      console.error("[worker] Worker iteration failed", error);
    }
    if (oneShot || stopping) {
      break;
    }
    if (!processed && !remoteProcessed && !publicationProcessed) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } while (!stopping);
} finally {
  database.close();
}
