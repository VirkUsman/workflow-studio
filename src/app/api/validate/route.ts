import { validateDag } from "@/lib/dag";
import { json } from "@/lib/http";

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const r = validateDag(body);
  return json(r.ok ? { ok: true } : { ok: false, issues: r.issues }, r.ok ? 200 : 422);
}
