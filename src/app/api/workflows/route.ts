import { desc } from "drizzle-orm";
import { z } from "zod";
import { validateDag } from "@/lib/dag";
import { getDb, workflows } from "@/lib/db";
import { bad, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await getDb().select({ id: workflows.id, name: workflows.name, updatedAt: workflows.updatedAt, definition: workflows.definition }).from(workflows).orderBy(desc(workflows.updatedAt)).limit(100);
  return json(rows.map((r) => ({ id: r.id, name: r.name, updatedAt: r.updatedAt, nodes: r.definition.nodes.length, edges: r.definition.edges.length })));
}

const body = z.object({ name: z.string().min(1).max(120), definition: z.unknown() });

export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad("name and definition are required");
  const v = validateDag(parsed.data.definition);
  if (!v.ok) return bad("invalid workflow", 422, { issues: v.issues });
  const [row] = await getDb().insert(workflows).values({ name: parsed.data.name, definition: v.dag }).returning();
  return json(row, 201);
}
