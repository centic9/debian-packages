import { loadConfig } from "./config.js";
import { initializeDomain } from "./domain/repository.js";
import { RepreproPublisher } from "./publishing/publisher.js";
import { openDatabase } from "./storage/database.js";
import { ensureStorageDirectories } from "./storage/filesystem.js";

const config = loadConfig();
await ensureStorageDirectories(config);
const database = openDatabase(config.databasePath);
initializeDomain(database.connection, config);

try {
  const dryRun = process.argv.includes("--dry-run");
  const distribution = process.argv.find((argument) => argument.startsWith("--distribution="))
    ?.slice("--distribution=".length);
  const results = await new RepreproPublisher(database.connection, config).publishAll(distribution, dryRun);
  console.log(JSON.stringify(results, null, 2));
} finally {
  database.close();
}
