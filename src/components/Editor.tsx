"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { NODE_TYPES, validateDag, type Dag, type DagNode, type NodeType } from "@/lib/dag";
import { autoLayout } from "@/lib/layout";
import { DagCanvas, type Selection } from "./DagCanvas";

const DEFAULT_PARAMS: Record<NodeType, Record<string, unknown>> = {
  noop: {},
  emit: { value: "hello" },
  sleep: { ms: 200 },
  flaky: { failTimes: 2 },
  fail: { message: "boom" },
  http: { url: "https://example.com" },
};

export function Editor({ workflowId }: { workflowId?: string }) {
  const router = useRouter();
  const [name, setName] = useState("Untitled workflow");
  const [nodes, setNodes] = useState<DagNode[]>([]);
  const [edges, setEdges] = useState<Dag["edges"]>([]);
  const [selected, setSelected] = useState<Selection>(null);
  const [pendingFrom, setPendingFrom] = useState<string | null>(null);
  const [addType, setAddType] = useState<NodeType>("noop");
  const [message, setMessage] = useState<string>("");
  const [paramsText, setParamsText] = useState("");
  const [paramsError, setParamsError] = useState("");
  const [loaded, setLoaded] = useState(!workflowId);

  useEffect(() => {
    if (!workflowId) return;
    fetch(`/api/workflows/${workflowId}`)
      .then((r) => r.json())
      .then((w) => {
        const laid = autoLayout(w.definition);
        setName(w.name);
        setNodes(laid.nodes);
        setEdges(laid.edges);
        setLoaded(true);
      });
  }, [workflowId]);

  const sel = selected?.kind === "node" ? nodes.find((n) => n.id === selected.id) : undefined;
  useEffect(() => {
    setParamsText(sel ? JSON.stringify(sel.params) : "");
    setParamsError("");
    // only reset the text when the selection changes, not on every keystroke in params
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.kind === "node" ? selected.id : null]);

  const definition = useMemo(() => ({ nodes, edges }), [nodes, edges]);
  const verdict = useMemo(() => (nodes.length ? validateDag(definition) : null), [definition, nodes.length]);
  const issues = verdict && !verdict.ok ? verdict.issues : [];
  const badNodes = issues.flatMap((i) => i.nodes ?? []);
  const valid = verdict?.ok === true;

  const patch = (id: string, p: Partial<DagNode>) => setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, ...p } : n)));

  function addNode() {
    let i = nodes.length + 1;
    while (nodes.some((n) => n.id === `n${i}`)) i++;
    const id = `n${i}`;
    const col = nodes.length % 4;
    const row = Math.floor(nodes.length / 4);
    setNodes([...nodes, { id, type: addType, label: id, params: DEFAULT_PARAMS[addType], retry: { attempts: 3, backoffMs: 500 }, x: 40 + col * 250, y: 40 + row * 100 }]);
    setSelected({ kind: "node", id });
  }

  function connect(to: string) {
    if (!pendingFrom) return;
    if (!edges.some((e) => e.from === pendingFrom && e.to === to)) setEdges([...edges, { from: pendingFrom, to }]);
    setPendingFrom(null);
  }

  function removeSelected() {
    if (selected?.kind === "node") {
      setNodes(nodes.filter((n) => n.id !== selected.id));
      setEdges(edges.filter((e) => e.from !== selected.id && e.to !== selected.id));
    } else if (selected?.kind === "edge") {
      setEdges(edges.filter((e) => `${e.from}->${e.to}` !== selected.id));
    }
    setSelected(null);
  }

  async function save(): Promise<string | null> {
    const res = await fetch(workflowId ? `/api/workflows/${workflowId}` : "/api/workflows", {
      method: workflowId ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, definition }),
    });
    const body = await res.json();
    if (!res.ok) {
      setMessage(`Save failed: ${body.error}`);
      return null;
    }
    setMessage("Saved");
    return body.id as string;
  }

  async function saveAndRun() {
    const id = await save();
    if (!id) return;
    const res = await fetch(`/api/workflows/${id}/runs`, { method: "POST" });
    const body = await res.json();
    if (!res.ok) return setMessage(`Run failed: ${body.error}`);
    router.push(`/runs/${body.runId}`);
  }

  if (!loaded) return <p>Loading…</p>;

  return (
    <div className="editor">
      <div className="toolbar">
        <input aria-label="Workflow name" value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="Node type" value={addType} onChange={(e) => setAddType(e.target.value as NodeType)}>
          {NODE_TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <button onClick={addNode}>Add node</button>
        <button onClick={removeSelected} disabled={!selected}>Delete selected</button>
        <span className="spacer" />
        <button onClick={async () => void (await save())} disabled={!valid}>Save</button>
        <button className="primary" onClick={saveAndRun} disabled={!valid}>Save and run</button>
      </div>
      <p className="hint" data-testid="hint">
        {pendingFrom ? `Connecting from ${pendingFrom}: click the left port of the target node.` : "Drag nodes to move them. Click a right port, then a left port, to connect."}
      </p>
      <div className="editor-body">
        <div className="canvas-wrap">
          <DagCanvas
            nodes={nodes}
            edges={edges}
            editable
            selected={selected}
            pendingFrom={pendingFrom}
            badNodes={badNodes}
            onSelect={setSelected}
            onMove={(id, x, y) => patch(id, { x, y })}
            onOutPort={(id) => setPendingFrom(pendingFrom === id ? null : id)}
            onInPort={connect}
          />
        </div>
        <aside className="side">
          <h3>Validation</h3>
          {nodes.length === 0 ? <p className="muted">Add a node to start.</p> : valid ? <p data-testid="valid" className="ok">Valid DAG</p> : (
            <ul data-testid="issues" className="errs">
              {issues.map((i, k) => (
                <li key={k}>{i.message}</li>
              ))}
            </ul>
          )}
          <h3>Node</h3>
          {sel ? (
            <div className="form">
              <label>Id<input value={sel.id} readOnly /></label>
              <label>Label<input value={sel.label ?? ""} onChange={(e) => patch(sel.id, { label: e.target.value })} /></label>
              <label>
                Type
                <select value={sel.type} onChange={(e) => patch(sel.id, { type: e.target.value as NodeType, params: DEFAULT_PARAMS[e.target.value as NodeType] })}>
                  {NODE_TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label>Max attempts<input type="number" min={1} max={20} value={sel.retry.attempts} onChange={(e) => patch(sel.id, { retry: { ...sel.retry, attempts: Number(e.target.value) || 1 } })} /></label>
              <label>Backoff base (ms)<input type="number" min={0} value={sel.retry.backoffMs} onChange={(e) => patch(sel.id, { retry: { ...sel.retry, backoffMs: Number(e.target.value) || 0 } })} /></label>
              <label>
                Params (JSON)
                <textarea
                  value={paramsText}
                  rows={3}
                  onChange={(e) => {
                    setParamsText(e.target.value);
                    try {
                      const v = JSON.parse(e.target.value);
                      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("must be an object");
                      patch(sel.id, { params: v });
                      setParamsError("");
                    } catch (err) {
                      setParamsError(String(err instanceof Error ? err.message : err));
                    }
                  }}
                />
              </label>
              {paramsError && <p className="errs">{paramsError}</p>}
            </div>
          ) : (
            <p className="muted">Select a node to edit it.</p>
          )}
          {message && <p data-testid="message" className="muted">{message}</p>}
        </aside>
      </div>
    </div>
  );
}
