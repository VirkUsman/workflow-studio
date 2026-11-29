"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type W = { id: string; name: string; nodes: number; edges: number };
type R = { id: string; status: string; workflowName: string; startedAt: string };

export default function Home() {
  const [ws, setWs] = useState<W[]>([]);
  const [rs, setRs] = useState<R[]>([]);
  useEffect(() => {
    void fetch("/api/workflows").then((r) => r.json()).then(setWs);
    void fetch("/api/runs").then((r) => r.json()).then(setRs);
  }, []);
  return (
    <div>
      <h1>Workflows</h1>
      <p><Link className="btn primary" href="/editor">New workflow</Link></p>
      <table className="table">
        <thead><tr><th>Name</th><th>Nodes</th><th>Edges</th></tr></thead>
        <tbody>{ws.map((w) => <tr key={w.id}><td><Link href={`/editor/${w.id}`}>{w.name}</Link></td><td>{w.nodes}</td><td>{w.edges}</td></tr>)}</tbody>
      </table>
      <h2>Recent runs</h2>
      <table className="table">
        <thead><tr><th>Run</th><th>Workflow</th><th>Status</th><th>Started</th></tr></thead>
        <tbody>{rs.map((r) => <tr key={r.id}><td><Link href={`/runs/${r.id}`}>{r.id.slice(0, 8)}</Link></td><td>{r.workflowName}</td><td>{r.status}</td><td>{new Date(r.startedAt).toLocaleString()}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
