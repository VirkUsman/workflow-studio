import { desc, eq } from "drizzle-orm";
import { getDb, runs, workflows } from "@/lib/db";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await getDb()
    .select({ id: runs.id, status: runs.status, startedAt: runs.startedAt, finishedAt: runs.finishedAt, workflowId: runs.workflowId, workflowName: workflows.name })
    .from(runs)
    .innerJoin(workflows, eq(workflows.id, runs.workflowId))
    .orderBy(desc(runs.startedAt))
    .limit(50);
  return json(rows);
}
