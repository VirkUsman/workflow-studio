import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { deadLetters } from "../../src/lib/db";
import { edge, node, nodeStates, openDeadLetters, saveWorkflow, setup, waitFor, waitRunDone, type Ctx } from "./helpers";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await ctx.close();
});

describe("execution", () => {
  it("runs a diamond in dependency order and finishes succeeded", async () => {
    const id = await saveWorkflow(ctx, {
      nodes: [node("a", "emit", { value: 1 }), node("b"), node("c"), node("d")],
      edges: [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")],
    });
    const runId = await ctx.engine.startRun(id);
    const run = await waitRunDone(ctx, runId);
    expect(run.status).toBe("succeeded");
    const s = await nodeStates(ctx, runId);
    expect(Object.values(s).every((r) => r.status === "succeeded")).toBe(true);
    expect(s.a.output).toBe(1);
    expect(s.d.startedAt!.getTime()).toBeGreaterThanOrEqual(Math.max(s.b.finishedAt!.getTime(), s.c.finishedAt!.getTime()));
  });

  it("runs the join node exactly once when parents finish together", async () => {
    const parents = Array.from({ length: 30 }, (_, i) => `p${i}`);
    const id = await saveWorkflow(ctx, {
      nodes: [node("root"), ...parents.map((p) => node(p)), node("join")],
      edges: [...parents.map((p) => edge("root", p)), ...parents.map((p) => edge(p, "join"))],
    });
    for (let i = 0; i < 5; i++) {
      const runId = await ctx.engine.startRun(id);
      expect((await waitRunDone(ctx, runId)).status).toBe("succeeded");
      const s = await nodeStates(ctx, runId);
      expect(s.join.attempts).toBe(1);
      expect(s.join.generation).toBe(0);
    }
  });

  it("passes upstream output to executors", async () => {
    const id = await saveWorkflow(ctx, { nodes: [node("a", "emit", { value: "hi" }), node("b")], edges: [edge("a", "b")] });
    const runId = await ctx.engine.startRun(id);
    await waitRunDone(ctx, runId);
    expect((await nodeStates(ctx, runId)).a.output).toBe("hi");
  });

  it("refuses to start an invalid workflow", async () => {
    const id = await saveWorkflow(ctx, { nodes: [node("a"), node("b")], edges: [edge("a", "b"), edge("b", "a")] });
    await expect(ctx.engine.startRun(id)).rejects.toThrow(/cycle/);
  });
});

describe("retry with exponential backoff", () => {
  it("retries a flaky node until it succeeds and spaces attempts out", async () => {
    const id = await saveWorkflow(ctx, {
      nodes: [node("f", "flaky", { failTimes: 2 }, { attempts: 4, backoffMs: 150 }), node("after")],
      edges: [edge("f", "after")],
    });
    const t0 = Date.now();
    const runId = await ctx.engine.startRun(id);
    const run = await waitRunDone(ctx, runId);
    const elapsed = Date.now() - t0;
    expect(run.status).toBe("succeeded");
    const s = await nodeStates(ctx, runId);
    expect(s.f.attempts).toBe(3);
    expect(s.f.output).toEqual({ succeededOnAttempt: 3 });
    // two failures: waits of 150ms and 300ms before the third attempt
    expect(elapsed).toBeGreaterThanOrEqual(450);
    expect(await openDeadLetters(ctx, runId)).toHaveLength(0);
  });
});

describe("dead letters", () => {
  it("buries a node that exhausts its attempts and skips its descendants", async () => {
    const id = await saveWorkflow(ctx, {
      nodes: [node("ok"), node("bad", "fail", { message: "boom" }, { attempts: 2, backoffMs: 10 }), node("child"), node("grandchild"), node("sibling")],
      edges: [edge("ok", "bad"), edge("bad", "child"), edge("child", "grandchild"), edge("ok", "sibling")],
    });
    const runId = await ctx.engine.startRun(id);
    const run = await waitRunDone(ctx, runId);
    expect(run.status).toBe("failed");
    const s = await nodeStates(ctx, runId);
    expect(s.bad.status).toBe("dead");
    expect(s.bad.attempts).toBe(2);
    expect(s.child.status).toBe("skipped");
    expect(s.grandchild.status).toBe("skipped");
    expect(s.sibling.status).toBe("succeeded");
    const dl = await openDeadLetters(ctx, runId);
    expect(dl).toHaveLength(1);
    expect(dl[0].error).toBe("boom");
    expect(dl[0].attempts).toBe(2);
  });

  it("requeue resumes the run, and requeueing twice is a no-op", async () => {
    const id = await saveWorkflow(ctx, {
      nodes: [node("f", "flaky", { failGenerations: 1 }, { attempts: 2, backoffMs: 10 }), node("down")],
      edges: [edge("f", "down")],
    });
    const runId = await ctx.engine.startRun(id);
    expect((await waitRunDone(ctx, runId)).status).toBe("failed");
    const [dl] = await openDeadLetters(ctx, runId);
    expect(dl.nodeId).toBe("f");

    const a = await ctx.engine.requeueDeadLetter(dl.id);
    const b = await ctx.engine.requeueDeadLetter(dl.id);
    expect(a).toEqual({ runId, nodeId: "f" });
    expect(b).toBeNull();
    const run = await waitFor(async () => {
      const r = await waitRunDone(ctx, runId);
      return r.status === "succeeded" ? r : undefined;
    });
    expect(run.finishedAt).not.toBeNull();
    const s = await nodeStates(ctx, runId);
    expect(s.f.status).toBe("succeeded");
    expect(s.f.generation).toBe(1);
    expect(s.down.status).toBe("succeeded");
  });

  it("keeps descendants skipped while another dead node still blocks them", async () => {
    const id = await saveWorkflow(ctx, {
      nodes: [node("x", "fail", {}, { attempts: 1, backoffMs: 0 }), node("y", "fail", {}, { attempts: 1, backoffMs: 0 }), node("join")],
      edges: [edge("x", "join"), edge("y", "join")],
    });
    const runId = await ctx.engine.startRun(id);
    await waitRunDone(ctx, runId);
    const dls = await openDeadLetters(ctx, runId);
    expect(dls).toHaveLength(2);
    const x = dls.find((d) => d.nodeId === "x")!;
    await ctx.engine.requeueDeadLetter(x.id);
    // x dies again (still a fail node); join must still be skipped because y is dead
    await waitFor(async () => {
      const open = await ctx.db.select().from(deadLetters).where(and(eq(deadLetters.runId, runId), isNull(deadLetters.requeuedAt)));
      return open.length === 2 ? true : undefined;
    });
    const run = await waitRunDone(ctx, runId);
    expect(run.status).toBe("failed");
    expect((await nodeStates(ctx, runId)).join.status).toBe("skipped");
  });
});
