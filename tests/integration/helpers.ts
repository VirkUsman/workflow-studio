import { randomUUID } from "node:crypto";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq } from "drizzle-orm";
import { createDb, deadLetters, runNodes, runs, workflows, type NodeStatus } from "../../src/lib/db";
import { Engine } from "../../src/lib/engine";
import type { Dag } from "../../src/lib/dag";

export async function setup(concurrency = 10) {
  const { DATABASE_URL, REDIS_URL } = process.env;
  if (!DATABASE_URL || !REDIS_URL) throw new Error("set DATABASE_URL and REDIS_URL (scripts/test-infra.sh up)");
  const { db, pool } = createDb(DATABASE_URL, 20);
  await migrate(db, { migrationsFolder: "drizzle" });
  // each test file gets its own queue so files cannot steal each other's jobs
  const engine = new Engine(db, REDIS_URL, `test-${randomUUID()}`);
  engine.startWorker(concurrency);
  return {
    db,
    engine,
    async close() {
      await engine.queue.obliterate({ force: true }).catch(() => undefined);
      await engine.close();
      await pool.end();
    },
  };
}

export type Ctx = Awaited<ReturnType<typeof setup>>;

export async function saveWorkflow(ctx: Ctx, dag: Dag, name = "test") {
  const [w] = await ctx.db.insert(workflows).values({ name, definition: dag }).returning({ id: workflows.id });
  return w.id;
}

export const node = (id: string, type: Dag["nodes"][number]["type"] = "noop", params: Record<string, unknown> = {}, retry = { attempts: 3, backoffMs: 20 }): Dag["nodes"][number] => ({ id, type, params, retry });
export const edge = (from: string, to: string) => ({ from, to });

export async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs = 15_000, every = 50): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, every));
  }
}

export async function waitRunDone(ctx: Ctx, runId: string, timeoutMs?: number) {
  return waitFor(async () => {
    const [r] = await ctx.db.select().from(runs).where(eq(runs.id, runId));
    return r.status !== "running" ? r : undefined;
  }, timeoutMs);
}

export async function nodeStates(ctx: Ctx, runId: string) {
  const rows = await ctx.db.select().from(runNodes).where(eq(runNodes.runId, runId));
  return Object.fromEntries(rows.map((r) => [r.nodeId, r])) as Record<string, (typeof rows)[number] & { status: NodeStatus }>;
}

export const openDeadLetters = (ctx: Ctx, runId: string) => ctx.db.select().from(deadLetters).where(eq(deadLetters.runId, runId));
