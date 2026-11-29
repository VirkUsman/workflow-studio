import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, runs, workflows } from "../src/lib/db";
import { Engine } from "../src/lib/engine";
import type { Dag } from "../src/lib/dag";

const node = (id: string) => ({ id, type: "noop" as const, params: {}, retry: { attempts: 1, backoffMs: 0 } });
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

function chain(n: number): Dag {
  const ids = Array.from({ length: n }, (_, i) => `c${i}`);
  return { nodes: ids.map(node), edges: ids.slice(1).map((id, i) => ({ from: ids[i], to: id })) };
}
function fan(width: number): Dag {
  const mid = Array.from({ length: width }, (_, i) => `m${i}`);
  return { nodes: [node("root"), ...mid.map(node), node("join")], edges: [...mid.map((m) => ({ from: "root", to: m })), ...mid.map((m) => ({ from: m, to: "join" }))] };
}

async function main() {
  const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 50);
  const { db, pool } = createDb(process.env.DATABASE_URL, 40);
  await migrate(db, { migrationsFolder: "drizzle" });
  const engine = new Engine(db, process.env.REDIS_URL!, `bench-${randomUUID()}`);
  engine.startWorker(concurrency);

  const save = async (dag: Dag) => (await db.insert(workflows).values({ name: "bench", definition: dag }).returning({ id: workflows.id }))[0].id;
  const waitAll = async (ids: string[]) => {
    const done = new Map<string, number>();
    while (done.size < ids.length) {
      const rows = await db.select({ id: runs.id, status: runs.status, f: runs.finishedAt }).from(runs).where(inArray(runs.id, ids));
      for (const r of rows) if (r.status !== "running" && !done.has(r.id)) done.set(r.id, r.f!.getTime());
      if (done.size < ids.length) await new Promise((r) => setTimeout(r, 5));
    }
    return done;
  };
  const results: Record<string, unknown> = {};

  // warm up the connections and the JIT
  await waitAll([await engine.startRun(await save(chain(5)))]);

  // 1. sequential chain: each hop costs one DB claim, one executor call, one DB write, one release, one enqueue
  {
    const id = await save(chain(100));
    const lat: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = Date.now();
      await waitAll([await engine.startRun(id)]);
      lat.push(Date.now() - t);
    }
    results["chain-100"] = { runMs: pct(lat, 50), msPerNode: +(pct(lat, 50) / 100).toFixed(2) };
  }

  // 2. wide fan-out and fan-in: 1 root, 450 parallel nodes, 1 join (500 nodes is the validator's cap)
  {
    const id = await save(fan(450));
    const rates: number[] = [];
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = Date.now();
      await waitAll([await engine.startRun(id)]);
      const ms = Date.now() - t;
      times.push(ms);
      rates.push(Math.round((452 / ms) * 1000));
    }
    results["fan-450"] = { nodes: 452, runMsMedian: pct(times, 50), nodesPerSecMedian: pct(rates, 50), nodesPerSecRange: [Math.min(...rates), Math.max(...rates)] };
  }

  // 3. many small runs at once: 200 runs of a 10 node chain = 2000 nodes
  {
    const id = await save(chain(10));
    const t = Date.now();
    const starts = new Map<string, number>();
    const ids: string[] = [];
    for (let i = 0; i < 200; i++) {
      const s = Date.now();
      const rid = await engine.startRun(id);
      starts.set(rid, s);
      ids.push(rid);
    }
    const done = await waitAll(ids);
    const ms = Date.now() - t;
    const lat = ids.map((r) => done.get(r)! - starts.get(r)!);
    results["200-runs-x-10-chain"] = { nodes: 2000, totalMs: ms, nodesPerSec: Math.round((2000 / ms) * 1000), runLatencyMs: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99) } };
  }

  console.log(JSON.stringify({ workerConcurrency: concurrency, node: process.version, results }, null, 2));
  await db.delete(workflows).where(eq(workflows.name, "bench"));
  await engine.queue.obliterate({ force: true });
  await engine.close();
  await pool.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
