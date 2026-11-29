import { getEngine } from "@/lib/engine/singleton";
import { bad, isUuid, json } from "@/lib/http";

export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return bad("not found", 404);
  const r = await getEngine().requeueDeadLetter(id);
  return r ? json(r) : bad("dead letter not found or already requeued", 409);
}
