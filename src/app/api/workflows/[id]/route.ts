import { eq } from "drizzle-orm";
import { z } from "zod";
import { validateDag } from "@/lib/dag";
import { getDb, workflows } from "@/lib/db";
import { bad, isUuid, json } from "@/lib/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return bad("not found", 404);
  const [row] = await getDb().select().from(workflows).where(eq(workflows.id, id));
  return row ? json(row) : bad("not found", 404);
}

const body = z.object({ name: z.string().min(1).max(120), definition: z.unknown() });

export async function PUT(req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return bad("not found", 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad("name and definition are required");
  const v = validateDag(parsed.data.definition);
  if (!v.ok) return bad("invalid workflow", 422, { issues: v.issues });
  const [row] = await getDb().update(workflows).set({ name: parsed.data.name, definition: v.dag, updatedAt: new Date() }).where(eq(workflows.id, id)).returning();
  return row ? json(row) : bad("not found", 404);
}
