import { Queue, Worker, type Job } from "bullmq";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { validateDag, type Dag } from "../dag";
import { deadLetters, runNodes, runs, workflows, type Db } from "../db";
import { execute } from "./executors";

export const QUEUE_NAME = "workflow-nodes";
export type NodeJob = { runId: string; nodeId: string; generation: number };

function graphIndex(dag: Dag) {
  const deps = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const n of dag.nodes) {
    deps.set(n.id, []);
    children.set(n.id, []);
  }
  for (const e of dag.edges) {
    deps.get(e.to)!.push(e.from);
    children.get(e.from)!.push(e.to);
  }
  return { deps, children, byId: new Map(dag.nodes.map((n) => [n.id, n])) };
}

function descendants(children: Map<string, string[]>, from: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...from];
  while (stack.length) {
    for (const c of children.get(stack.pop()!) ?? []) {
      if (!seen.has(c)) {
        seen.add(c);
        stack.push(c);
      }
    }
  }
  return seen;
}

export class Engine {
  readonly queue: Queue<NodeJob>;
  private readonly connections: Redis[] = [];
  private readonly workers: Worker<NodeJob>[] = [];
  private readonly defCache = new Map<string, ReturnType<typeof graphIndex>>();

  constructor(
    readonly db: Db,
    readonly redisUrl: string,
    readonly queueName: string = QUEUE_NAME,
  ) {
    this.queue = new Queue<NodeJob>(queueName, { connection: this.connect() });
  }

  private connect() {
    const c = new Redis(this.redisUrl, { maxRetriesPerRequest: null });
    this.connections.push(c);
    return c;
  }

  private async graph(runId: string) {
    let g = this.defCache.get(runId);
    if (!g) {
      const [row] = await this.db.select({ definition: runs.definition }).from(runs).where(eq(runs.id, runId));
      if (!row) throw new Error(`run ${runId} not found`);
      g = graphIndex(row.definition);
      if (this.defCache.size > 500) this.defCache.delete(this.defCache.keys().next().value!);
      this.defCache.set(runId, g);
    }
    return g;
  }

  private async enqueue(runId: string, items: { nodeId: string; generation: number }[]) {
    if (!items.length) return;
    const g = await this.graph(runId);
    await this.queue.addBulk(
      items.map(({ nodeId, generation }) => {
        const retry = g.byId.get(nodeId)!.retry;
        return {
          name: "node",
          data: { runId, nodeId, generation },
          opts: {
            jobId: `${runId}__${nodeId}__${generation}`,
            attempts: retry.attempts,
            backoff: { type: "exponential" as const, delay: retry.backoffMs },
            removeOnComplete: true,
            removeOnFail: true,
          },
        };
      }),
    );
  }

  async startRun(workflowId: string): Promise<string> {
    const [wf] = await this.db.select().from(workflows).where(eq(workflows.id, workflowId));
    if (!wf) throw new Error("workflow not found");
    const v = validateDag(wf.definition);
    if (!v.ok) throw new Error(`workflow is invalid: ${v.issues.map((i) => i.message).join("; ")}`);
    const g = graphIndex(v.dag);
    const roots = v.dag.nodes.filter((n) => g.deps.get(n.id)!.length === 0).map((n) => n.id);
    const runId = await this.db.transaction(async (tx) => {
      const [run] = await tx.insert(runs).values({ workflowId, definition: v.dag }).returning({ id: runs.id });
      await tx.insert(runNodes).values(
        v.dag.nodes.map((n) => ({ runId: run.id, nodeId: n.id, status: roots.includes(n.id) ? ("queued" as const) : ("pending" as const) })),
      );
      return run.id;
    });
    await this.enqueue(runId, roots.map((nodeId) => ({ nodeId, generation: 0 })));
    return runId;
  }

  /** Flip pending children whose dependencies have all succeeded to queued, in one statement. */
  private async releaseDependents(runId: string, nodeId: string) {
    const g = await this.graph(runId);
    const kids = g.children.get(nodeId) ?? [];
    if (!kids.length) return;
    const map = JSON.stringify(Object.fromEntries(kids.map((k) => [k, g.deps.get(k)!])));
    const res = await this.db.execute<{ node_id: string; generation: number }>(sql`
      UPDATE run_nodes rn SET status = 'queued'
      FROM jsonb_each(${map}::jsonb) AS m(child, deps)
      WHERE rn.run_id = ${runId} AND rn.node_id = m.child AND rn.status = 'pending'
        AND NOT EXISTS (
          SELECT 1 FROM run_nodes d
          WHERE d.run_id = rn.run_id AND d.status <> 'succeeded'
            AND d.node_id IN (SELECT jsonb_array_elements_text(m.deps))
        )
      RETURNING rn.node_id, rn.generation`);
    await this.enqueue(runId, res.rows.map((r) => ({ nodeId: r.node_id, generation: r.generation })));
  }

  /** Close the run once nothing is pending, queued or running. */
  private async finalize(runId: string) {
    await this.db.execute(sql`
      UPDATE runs SET finished_at = now(),
        status = CASE WHEN EXISTS (SELECT 1 FROM run_nodes WHERE run_id = ${runId} AND status IN ('dead','skipped')) THEN 'failed' ELSE 'succeeded' END
      WHERE id = ${runId} AND status = 'running'
        AND NOT EXISTS (SELECT 1 FROM run_nodes WHERE run_id = ${runId} AND status IN ('pending','queued','running'))`);
  }

  private async process(job: Job<NodeJob>) {
    const { runId, nodeId, generation } = job.data;
    const [row] = await this.db
      .update(runNodes)
      .set({ status: "running", attempts: sql`${runNodes.attempts} + 1`, startedAt: sql`coalesce(${runNodes.startedAt}, now())` })
      .where(and(eq(runNodes.runId, runId), eq(runNodes.nodeId, nodeId), eq(runNodes.generation, generation), inArray(runNodes.status, ["queued", "running"])))
      .returning({ attempts: runNodes.attempts });
    if (!row) return; // stale job from a previous generation

    const g = await this.graph(runId);
    const node = g.byId.get(nodeId)!;
    const depIds = g.deps.get(nodeId)!;
    const inputs: Record<string, unknown> = {};
    if (depIds.length) {
      const outs = await this.db
        .select({ nodeId: runNodes.nodeId, output: runNodes.output })
        .from(runNodes)
        .where(and(eq(runNodes.runId, runId), inArray(runNodes.nodeId, depIds)));
      for (const o of outs) inputs[o.nodeId] = o.output;
    }

    try {
      const output = await execute(node, { inputs, attempt: row.attempts, generation });
      await this.db
        .update(runNodes)
        .set({ status: "succeeded", output: output ?? null, error: null, finishedAt: sql`now()` })
        .where(and(eq(runNodes.runId, runId), eq(runNodes.nodeId, nodeId)));
      await this.releaseDependents(runId, nodeId);
      await this.finalize(runId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (!lastAttempt) {
        await this.db.update(runNodes).set({ error: message }).where(and(eq(runNodes.runId, runId), eq(runNodes.nodeId, nodeId)));
        throw err; // BullMQ schedules the retry with exponential backoff
      }
      await this.buryNode(runId, nodeId, row.attempts, message, g);
      // not rethrown: the job is finished from the queue's point of view, the dead letter lives in Postgres
    }
  }

  private async buryNode(runId: string, nodeId: string, attempts: number, error: string, g: ReturnType<typeof graphIndex>) {
    const skip = [...descendants(g.children, [nodeId])];
    await this.db.transaction(async (tx) => {
      await tx.update(runNodes).set({ status: "dead", error, finishedAt: sql`now()` }).where(and(eq(runNodes.runId, runId), eq(runNodes.nodeId, nodeId)));
      if (skip.length) {
        await tx.update(runNodes).set({ status: "skipped" }).where(and(eq(runNodes.runId, runId), inArray(runNodes.nodeId, skip), eq(runNodes.status, "pending")));
      }
      await tx.insert(deadLetters).values({ runId, nodeId, attempts, error, payload: { runId, nodeId, type: g.byId.get(nodeId)!.type, params: g.byId.get(nodeId)!.params } });
    });
    await this.finalize(runId);
  }

  /** Put a dead node back on the queue with a fresh attempt budget. Downstream nodes resume when it succeeds. */
  async requeueDeadLetter(id: string): Promise<{ runId: string; nodeId: string } | null> {
    const claimed = await this.db.transaction(async (tx) => {
      const [dl] = await tx.update(deadLetters).set({ requeuedAt: sql`now()` }).where(and(eq(deadLetters.id, id), isNull(deadLetters.requeuedAt))).returning();
      if (!dl) return null;
      const g = await this.graph(dl.runId);
      const [node] = await tx
        .update(runNodes)
        .set({ status: "queued", attempts: 0, generation: sql`${runNodes.generation} + 1`, error: null, startedAt: null, finishedAt: null })
        .where(and(eq(runNodes.runId, dl.runId), eq(runNodes.nodeId, dl.nodeId), eq(runNodes.status, "dead")))
        .returning({ generation: runNodes.generation });
      if (!node) return null;
      // un-skip descendants unless another dead node still blocks them
      const otherDead = await tx.select({ nodeId: runNodes.nodeId }).from(runNodes).where(and(eq(runNodes.runId, dl.runId), eq(runNodes.status, "dead")));
      const stillBlocked = descendants(g.children, otherDead.map((r) => r.nodeId));
      const release = [...descendants(g.children, [dl.nodeId])].filter((n) => !stillBlocked.has(n));
      if (release.length) {
        await tx.update(runNodes).set({ status: "pending" }).where(and(eq(runNodes.runId, dl.runId), inArray(runNodes.nodeId, release), eq(runNodes.status, "skipped")));
      }
      await tx.update(runs).set({ status: "running", finishedAt: null }).where(eq(runs.id, dl.runId));
      return { runId: dl.runId, nodeId: dl.nodeId, generation: node.generation };
    });
    if (!claimed) return null;
    await this.enqueue(claimed.runId, [{ nodeId: claimed.nodeId, generation: claimed.generation }]);
    return { runId: claimed.runId, nodeId: claimed.nodeId };
  }

  startWorker(concurrency = 20): Worker<NodeJob> {
    const w = new Worker<NodeJob>(this.queueName, (job) => this.process(job), { connection: this.connect(), concurrency });
    w.on("error", (e) => console.error("worker error", e));
    this.workers.push(w);
    return w;
  }

  ping() {
    return this.connections[0].ping();
  }

  async close() {
    await Promise.all(this.workers.map((w) => w.close()));
    await this.queue.close();
    for (const c of this.connections) c.disconnect();
  }
}
