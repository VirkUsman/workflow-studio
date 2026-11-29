import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { Dag } from "../dag";

export const workflows = pgTable("workflows", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  definition: jsonb("definition").$type<Dag>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type RunStatus = "running" | "succeeded" | "failed";
export type NodeStatus = "pending" | "queued" | "running" | "succeeded" | "dead" | "skipped";

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
    status: text("status").$type<RunStatus>().notNull().default("running"),
    // snapshot of the definition at start time, so edits do not change a run in flight
    definition: jsonb("definition").$type<Dag>().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("runs_workflow_idx").on(t.workflowId, t.startedAt)],
);

export const runNodes = pgTable(
  "run_nodes",
  {
    runId: uuid("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    status: text("status").$type<NodeStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    generation: integer("generation").notNull().default(0),
    output: jsonb("output"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.runId, t.nodeId] }), index("run_nodes_status_idx").on(t.runId, t.status)],
);

export const deadLetters = pgTable(
  "dead_letters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    attempts: integer("attempts").notNull(),
    error: text("error").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    requeuedAt: timestamp("requeued_at", { withTimezone: true }),
  },
  (t) => [index("dead_letters_open_idx").on(t.createdAt).where(sql`requeued_at is null`)],
);
