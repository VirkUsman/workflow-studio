import { z } from "zod";

export const NODE_TYPES = ["noop", "emit", "sleep", "flaky", "fail", "http"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const nodeSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "id may contain letters, digits, _ and -"),
  type: z.enum(NODE_TYPES),
  label: z.string().max(120).optional(),
  params: z.record(z.string(), z.unknown()).default({}),
  retry: z
    .object({
      attempts: z.number().int().min(1).max(20).default(3),
      backoffMs: z.number().int().min(0).max(600_000).default(500),
    })
    .default({ attempts: 3, backoffMs: 500 }),
  x: z.number().optional(),
  y: z.number().optional(),
});

export const edgeSchema = z.object({ from: z.string(), to: z.string() });

export const dagSchema = z.object({
  nodes: z.array(nodeSchema).min(1).max(500),
  edges: z.array(edgeSchema).max(5000),
});

export type DagNode = z.infer<typeof nodeSchema>;
export type DagEdge = z.infer<typeof edgeSchema>;
export type Dag = z.infer<typeof dagSchema>;

export type DagIssue = { code: "duplicate-node" | "unknown-node" | "self-loop" | "duplicate-edge" | "cycle" | "schema"; message: string; nodes?: string[] };

/** Validate structure and return every problem found (empty array means valid). */
export function validateDag(input: unknown): { ok: true; dag: Dag } | { ok: false; issues: DagIssue[] } {
  const parsed = dagSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => ({ code: "schema" as const, message: `${i.path.join(".")}: ${i.message}` })) };
  }
  const dag = parsed.data;
  const issues: DagIssue[] = [];
  const ids = new Set<string>();
  for (const n of dag.nodes) {
    if (ids.has(n.id)) issues.push({ code: "duplicate-node", message: `duplicate node id "${n.id}"`, nodes: [n.id] });
    ids.add(n.id);
  }
  const seen = new Set<string>();
  for (const e of dag.edges) {
    const key = `${e.from}->${e.to}`;
    if (!ids.has(e.from)) issues.push({ code: "unknown-node", message: `edge references unknown node "${e.from}"`, nodes: [e.from] });
    if (!ids.has(e.to)) issues.push({ code: "unknown-node", message: `edge references unknown node "${e.to}"`, nodes: [e.to] });
    if (e.from === e.to) issues.push({ code: "self-loop", message: `node "${e.from}" depends on itself`, nodes: [e.from] });
    if (seen.has(key)) issues.push({ code: "duplicate-edge", message: `duplicate edge ${key}` });
    seen.add(key);
  }
  if (issues.length === 0) {
    const cycle = findCycle(dag);
    if (cycle) issues.push({ code: "cycle", message: `cycle: ${cycle.join(" -> ")}`, nodes: cycle });
  }
  return issues.length ? { ok: false, issues } : { ok: true, dag };
}

/** Iterative DFS with colours. Returns the nodes on one cycle (first node repeated at the end), or null. */
export function findCycle(dag: Dag): string[] | null {
  const out = new Map<string, string[]>();
  for (const n of dag.nodes) out.set(n.id, []);
  for (const e of dag.edges) out.get(e.from)?.push(e.to);
  const colour = new Map<string, 0 | 1 | 2>();
  for (const root of out.keys()) {
    if (colour.get(root)) continue;
    const stack: { id: string; i: number }[] = [{ id: root, i: 0 }];
    const path: string[] = [root];
    colour.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const next = out.get(top.id)?.[top.i++];
      if (next === undefined) {
        colour.set(top.id, 2);
        stack.pop();
        path.pop();
        continue;
      }
      const c = colour.get(next) ?? 0;
      if (c === 1) return [...path.slice(path.indexOf(next)), next];
      if (c === 0) {
        colour.set(next, 1);
        stack.push({ id: next, i: 0 });
        path.push(next);
      }
    }
  }
  return null;
}

/** Kahn's algorithm. Throws if the graph has a cycle. */
export function topologicalOrder(dag: Dag): string[] {
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const n of dag.nodes) {
    indeg.set(n.id, 0);
    out.set(n.id, []);
  }
  for (const e of dag.edges) {
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    out.get(e.from)?.push(e.to);
  }
  const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const t of out.get(id) ?? []) {
      const d = (indeg.get(t) ?? 0) - 1;
      indeg.set(t, d);
      if (d === 0) queue.push(t);
    }
  }
  if (order.length !== dag.nodes.length) throw new Error("graph has a cycle");
  return order;
}

/** Delay before retry number `attempt` (1-based) with exponential backoff, matching BullMQ's exponential strategy. */
export function backoffDelay(baseMs: number, attempt: number): number {
  return baseMs * 2 ** (attempt - 1);
}
