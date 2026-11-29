import { eq } from "drizzle-orm";
import { getDb, runNodes, runs } from "@/lib/db";
import { bad, isUuid, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return bad("not found", 404);
  const db = getDb();
  const [run] = await db.select().from(runs).where(eq(runs.id, id));
  if (!run) return bad("not found", 404);
  const nodes = await db.select().from(runNodes).where(eq(runNodes.runId, id));
  return json({ run, nodes });
}
