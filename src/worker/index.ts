import { createDb } from "../lib/db";
import { Engine } from "../lib/engine";

const { db, pool } = createDb(undefined, 30);
const engine = new Engine(db, process.env.REDIS_URL ?? "redis://localhost:6379");
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 20);
engine.startWorker(concurrency);
console.log(`worker started, concurrency ${concurrency}`);

async function shutdown() {
  await engine.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
