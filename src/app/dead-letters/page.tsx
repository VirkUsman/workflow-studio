"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";

type DL = { id: string; runId: string; nodeId: string; attempts: number; error: string; payload: unknown; createdAt: string };

export default function DeadLetters() {
  const [rows, setRows] = useState<DL[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => setRows(await (await fetch("/api/dead-letters")).json()), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function requeue(id: string) {
    const res = await fetch(`/api/dead-letters/${id}/requeue`, { method: "POST" });
    setNote(res.ok ? "Requeued" : "Could not requeue (already handled?)");
    await load();
  }

  return (
    <div>
      <h1>Dead letters</h1>
      <p className="muted">Nodes that used up every attempt. Requeue gives a node a fresh attempt budget and resumes the run behind it.</p>
      {note && <p data-testid="note">{note}</p>}
      {rows === null ? <p>Loading…</p> : rows.length === 0 ? <p data-testid="empty">Nothing here.</p> : (
        <table className="table">
          <thead><tr><th>Node</th><th>Run</th><th>Attempts</th><th>Error</th><th>When</th><th /></tr></thead>
          <tbody>
            {rows.map((d) => (
              <Fragment key={d.id}>
                <tr data-testid={`dl-${d.nodeId}`}>
                  <td>{d.nodeId}</td>
                  <td><Link href={`/runs/${d.runId}`}>{d.runId.slice(0, 8)}</Link></td>
                  <td>{d.attempts}</td>
                  <td>{d.error}</td>
                  <td>{new Date(d.createdAt).toLocaleTimeString()}</td>
                  <td className="actions">
                    <button onClick={() => setOpen(open === d.id ? null : d.id)}>{open === d.id ? "Hide" : "Inspect"}</button>
                    <button className="primary" onClick={() => requeue(d.id)}>Requeue</button>
                  </td>
                </tr>
                {open === d.id && (
                  <tr><td colSpan={6}><pre data-testid="payload">{JSON.stringify(d.payload, null, 2)}</pre></td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
