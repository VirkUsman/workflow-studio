import { describe, expect, it } from "vitest";
import { backoffDelay, findCycle, topologicalOrder, validateDag, type Dag } from "../../src/lib/dag";

const n = (id: string) => ({ id, type: "noop" as const, params: {}, retry: { attempts: 3, backoffMs: 100 } });
const dag = (ids: string[], edges: [string, string][]): Dag => ({ nodes: ids.map(n), edges: edges.map(([from, to]) => ({ from, to })) });

describe("validateDag", () => {
  it("accepts a diamond", () => {
    const r = validateDag(dag(["a", "b", "c", "d"], [["a", "b"], ["a", "c"], ["b", "d"], ["c", "d"]]));
    expect(r.ok).toBe(true);
  });

  it("reports unknown nodes", () => {
    const r = validateDag(dag(["a"], [["a", "ghost"]]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.code)).toContain("unknown-node");
  });

  it("reports duplicate nodes, self loops and duplicate edges", () => {
    const r = validateDag(dag(["a", "a", "b"], [["b", "b"], ["a", "b"], ["a", "b"]]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(new Set(r.issues.map((i) => i.code))).toEqual(new Set(["duplicate-node", "self-loop", "duplicate-edge"]));
  });

  it("detects a three node cycle and names it", () => {
    const r = validateDag(dag(["a", "b", "c"], [["a", "b"], ["b", "c"], ["c", "a"]]));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues[0].code).toBe("cycle");
      expect(r.issues[0].nodes?.[0]).toBe(r.issues[0].nodes?.at(-1));
    }
  });

  it("finds a cycle that hangs off an acyclic prefix", () => {
    const cycle = findCycle(dag(["root", "x", "y"], [["root", "x"], ["x", "y"], ["y", "x"]]));
    expect(cycle).not.toBeNull();
    expect(new Set(cycle)).toEqual(new Set(["x", "y"]));
  });

  it("rejects bad ids and empty graphs through the schema", () => {
    expect(validateDag({ nodes: [], edges: [] }).ok).toBe(false);
    expect(validateDag(dag(["has space"], [])).ok).toBe(false);
  });

  it("handles a 500 node chain without blowing the stack", () => {
    const ids = Array.from({ length: 500 }, (_, i) => `n${i}`);
    const edges = ids.slice(1).map((id, i) => [ids[i], id] as [string, string]);
    expect(validateDag(dag(ids, edges)).ok).toBe(true);
  });
});

describe("topologicalOrder", () => {
  it("puts every dependency before its dependent", () => {
    const d = dag(["a", "b", "c", "d", "e"], [["a", "c"], ["b", "c"], ["c", "d"], ["a", "e"]]);
    const order = topologicalOrder(d);
    const pos = new Map(order.map((id, i) => [id, i]));
    for (const e of d.edges) expect(pos.get(e.from)!).toBeLessThan(pos.get(e.to)!);
  });

  it("throws on a cycle", () => {
    expect(() => topologicalOrder(dag(["a", "b"], [["a", "b"], ["b", "a"]]))).toThrow(/cycle/);
  });
});

describe("backoffDelay", () => {
  it("doubles each attempt", () => {
    expect([1, 2, 3, 4].map((a) => backoffDelay(500, a))).toEqual([500, 1000, 2000, 4000]);
  });
});
