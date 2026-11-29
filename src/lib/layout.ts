import type { Dag } from "./dag";

export const NODE_W = 168;
export const NODE_H = 56;

/** Place nodes without coordinates in columns by longest path from a root. */
export function autoLayout(dag: Dag): Dag {
  const depth = new Map<string, number>();
  const incoming = new Map<string, string[]>();
  for (const n of dag.nodes) incoming.set(n.id, []);
  for (const e of dag.edges) incoming.get(e.to)?.push(e.from);
  const visiting = new Set<string>();
  const d = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0; // cycle: the validator reports it, layout just must not loop
    visiting.add(id);
    const v = Math.max(-1, ...(incoming.get(id) ?? []).map(d)) + 1;
    visiting.delete(id);
    depth.set(id, v);
    return v;
  };
  const rows = new Map<number, number>();
  return {
    ...dag,
    nodes: dag.nodes.map((n) => {
      if (n.x !== undefined && n.y !== undefined) return n;
      const col = d(n.id);
      const row = rows.get(col) ?? 0;
      rows.set(col, row + 1);
      return { ...n, x: 40 + col * (NODE_W + 80), y: 40 + row * (NODE_H + 36) };
    }),
  };
}
