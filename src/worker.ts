import { loadConfig } from "./config.js";
import { initializeDomain } from "./domain/repository.js";
import { openDatabase } from "./storage/database.js";
import { ensureStorageDirectories } from "./storage/filesystem.js";
import { BuildWorker } from "./worker/build-worker.js";

const config = loadConfig();
await ensureStorageDirectories(config);
const database = openDatabase(config.databasePath);
initializeDomain(database.connection, config);
const worker = new BuildWorker(database.connection, config);
const oneShot = process.argv.includes("--once");
let stopping = false;

const stop = (): void => {
  stopping = true;
};

process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  do {
    const processed = await worker.runOnce();
    if (oneShot || stopping) {
      break;
    }
    if (!processed) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } while (!stopping);
} finally {
  database.close();
}
