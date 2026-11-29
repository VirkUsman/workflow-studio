import { getEngine } from "@/lib/engine/singleton";
import { bad, isUuid, json } from "@/lib/http";

export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return bad("not found", 404);
  try {
    return json({ runId: await getEngine().startRun(id) }, 201);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return bad(message, message === "workflow not found" ? 404 : 422);
  }
}
