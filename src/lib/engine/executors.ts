import type { DagNode } from "../dag";

export type ExecContext = { inputs: Record<string, unknown>; attempt: number; generation: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

export async function execute(node: DagNode, ctx: ExecContext): Promise<unknown> {
  const p = node.params;
  switch (node.type) {
    case "noop":
      return { ok: true };
    case "emit":
      return p.value ?? null;
    case "sleep":
      await sleep(Math.min(num(p.ms, 100), 60_000));
      return { slept: num(p.ms, 100) };
    case "flaky": {
      // fails the first `failTimes` attempts, then succeeds: exercises retry and backoff
      // failGenerations: fail until the node has been requeued from the dead letter queue that many times
      if (typeof p.failGenerations === "number" && ctx.generation < p.failGenerations) throw new Error(`transient failure (generation ${ctx.generation})`);
      if (typeof p.failGenerations === "number") return { recoveredInGeneration: ctx.generation };
      const failTimes = num(p.failTimes, 2);
      if (ctx.attempt <= failTimes) throw new Error(`flaky failure on attempt ${ctx.attempt} of ${failTimes + 1}`);
      return { succeededOnAttempt: ctx.attempt };
    }
    case "fail":
      throw new Error(typeof p.message === "string" ? p.message : "node failed on purpose");
    case "http": {
      if (process.env.WORKFLOW_ALLOW_HTTP !== "1") throw new Error("http nodes are disabled (set WORKFLOW_ALLOW_HTTP=1)");
      const url = String(p.url ?? "");
      if (!/^https?:\/\//.test(url)) throw new Error("http node needs an http(s) url");
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`GET ${url} returned ${res.status}`);
      return { status: res.status };
    }
  }
}
