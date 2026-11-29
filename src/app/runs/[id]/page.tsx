"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { DagCanvas } from "@/components/DagCanvas";
import { autoLayout } from "@/lib/layout";
import type { Dag } from "@/lib/dag";

type NodeRow = { nodeId: string; status: string; attempts: number; error: string | null; output: unknown; generation: number };
type RunData = { run: { id: string; status: string; startedAt: string; finishedAt: string | null; definition: Dag }; nodes: NodeRow[] };

export default function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<RunData | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const res = await fetch(`/api/runs/${id}`);
      if (res.ok && !stop) {
        const d: RunData = await res.json();
        setData(d);
        if (d.run.status === "running") timer = setTimeout(tick, 400);
        else timer = setTimeout(tick, 2000); // a dead letter requeue can revive a finished run
      }
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (!data) return <p>Loading…</p>;
  const laid = autoLayout(data.run.definition);
  const statuses = Object.fromEntries(data.nodes.map((n) => [n.nodeId, { status: n.status, attempts: n.attempts }]));
  const dur = data.run.finishedAt ? `${new Date(data.run.finishedAt).getTime() - new Date(data.run.startedAt).getTime()} ms` : "in progress";

  return (
    <div>
      <h1>Run <code>{id.slice(0, 8)}</code></h1>
      <p>
        Status: <strong data-testid="run-status">{data.run.status}</strong> · duration {dur} · <Link href="/dead-letters">dead letters</Link>
      </p>
      <DagCanvas nodes={laid.nodes} edges={laid.edges} statuses={statuses} />
      <table className="table">
        <thead><tr><th>Node</th><th>Status</th><th>Attempts</th><th>Generation</th><th>Error</th></tr></thead>
        <tbody>
          {data.nodes.sort((a, b) => a.nodeId.localeCompare(b.nodeId)).map((n) => (
            <tr key={n.nodeId} data-testid={`row-${n.nodeId}`}>
              <td>{n.nodeId}</td><td>{n.status}</td><td>{n.attempts}</td><td>{n.generation}</td><td>{n.error}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
