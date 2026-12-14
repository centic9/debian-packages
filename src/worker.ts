import { loadConfig } from "./config.js";
import { initializeDomain } from "./domain/repository.js";
import { openDatabase } from "./storage/database.js";
import { ensureStorageDirectories } from "./storage/filesystem.js";
import { BuildWorker } from "./worker/build-worker.js";
import { RemoteBuildWorker } from "./worker/remote-worker.js";

const config = loadConfig();
await ensureStorageDirectories(config);
const database = openDatabase(config.databasePath);
initializeDomain(database.connection, config);
const worker = new BuildWorker(database.connection, config);
const remoteWorker = new RemoteBuildWorker(database.connection, config);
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
    const processed = await worker.runOnce();
    const remoteDue = Date.now() - lastRemoteSync >= config.remoteSyncIntervalSeconds * 1000;
    const remoteProcessed = remoteDue ? await remoteWorker.runOnce() : false;
    if (remoteDue) {
      lastRemoteSync = Date.now();
    }
    if (oneShot || stopping) {
      break;
    }
    if (!processed && !remoteProcessed) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } while (!stopping);
} finally {
  database.close();
}
