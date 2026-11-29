"use client";

import { useRef, useState } from "react";
import type { DagEdge, DagNode } from "@/lib/dag";
import { NODE_H, NODE_W } from "@/lib/layout";

export type Selection = { kind: "node"; id: string } | { kind: "edge"; id: string } | null;

type Props = {
  nodes: DagNode[];
  edges: DagEdge[];
  statuses?: Record<string, { status: string; attempts?: number }>;
  editable?: boolean;
  selected?: Selection;
  pendingFrom?: string | null;
  badNodes?: string[];
  onSelect?: (s: Selection) => void;
  onMove?: (id: string, x: number, y: number) => void;
  onOutPort?: (id: string) => void;
  onInPort?: (id: string) => void;
};

const edgeKey = (e: DagEdge) => `${e.from}->${e.to}`;

export function DagCanvas({ nodes, edges, statuses, editable, selected, pendingFrom, badNodes = [], onSelect, onMove, onOutPort, onInPort }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const width = Math.max(900, ...nodes.map((n) => (n.x ?? 0) + NODE_W + 60));
  const height = Math.max(420, ...nodes.map((n) => (n.y ?? 0) + NODE_H + 60));

  const point = (e: React.PointerEvent) => {
    const m = svg.current!.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return { x: p.x, y: p.y };
  };

  return (
    <svg
      ref={svg}
      className="canvas"
      data-testid="canvas"
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      style={{ minHeight: 360 }}
      onPointerMove={(e) => {
        if (!drag || !onMove) return;
        const p = point(e);
        onMove(drag.id, Math.max(0, Math.round(p.x - drag.dx)), Math.max(0, Math.round(p.y - drag.dy)));
      }}
      onPointerUp={() => setDrag(null)}
      onPointerLeave={() => setDrag(null)}
      onPointerDown={(e) => {
        if (e.target === svg.current) onSelect?.(null);
      }}
    >
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="#64748b" />
        </marker>
      </defs>
      {edges.map((e) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        if (!a || !b) return null;
        const x1 = (a.x ?? 0) + NODE_W;
        const y1 = (a.y ?? 0) + NODE_H / 2;
        const x2 = b.x ?? 0;
        const y2 = (b.y ?? 0) + NODE_H / 2;
        const c = Math.max(40, Math.abs(x2 - x1) / 2);
        const d = `M${x1} ${y1} C${x1 + c} ${y1} ${x2 - c} ${y2} ${x2} ${y2}`;
        const isSel = selected?.kind === "edge" && selected.id === edgeKey(e);
        return (
          <g key={edgeKey(e)} data-testid={`edge-${e.from}-${e.to}`}>
            <path d={d} fill="none" stroke={isSel ? "#2563eb" : "#64748b"} strokeWidth={isSel ? 3 : 1.8} markerEnd="url(#arrow)" />
            {editable && <path d={d} fill="none" stroke="transparent" strokeWidth={14} style={{ cursor: "pointer" }} onClick={() => onSelect?.({ kind: "edge", id: edgeKey(e) })} />}
          </g>
        );
      })}
      {nodes.map((n) => {
        const st = statuses?.[n.id];
        const isSel = selected?.kind === "node" && selected.id === n.id;
        const bad = badNodes.includes(n.id);
        return (
          <g
            key={n.id}
            data-testid={`node-${n.id}`}
            data-status={st?.status}
            transform={`translate(${n.x ?? 0} ${n.y ?? 0})`}
            style={{ cursor: editable ? "grab" : "default" }}
            onPointerDown={(e) => {
              if (!editable) return;
              e.stopPropagation();
              onSelect?.({ kind: "node", id: n.id });
              const p = point(e);
              setDrag({ id: n.id, dx: p.x - (n.x ?? 0), dy: p.y - (n.y ?? 0) });
            }}
          >
            <rect width={NODE_W} height={NODE_H} rx={8} className={`node-rect ${st ? `st-${st.status}` : ""}`} stroke={bad ? "#dc2626" : isSel ? "#2563eb" : "#94a3b8"} strokeWidth={isSel || bad ? 3 : 1.5} />
            <text x={12} y={23} className="node-title">{n.label || n.id}</text>
            <text x={12} y={43} className="node-sub">{st ? `${n.type} · ${st.status}${st.attempts ? ` · x${st.attempts}` : ""}` : n.type}</text>
            {editable && (
              <>
                <circle data-testid={`port-in-${n.id}`} cx={0} cy={NODE_H / 2} r={7} className="port" onPointerDown={(e) => e.stopPropagation()} onClick={() => onInPort?.(n.id)} />
                <circle data-testid={`port-out-${n.id}`} cx={NODE_W} cy={NODE_H / 2} r={7} className={`port ${pendingFrom === n.id ? "port-active" : ""}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => onOutPort?.(n.id)} />
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}
