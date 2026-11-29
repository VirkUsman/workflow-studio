import { desc, isNull } from "drizzle-orm";
import { deadLetters, getDb } from "@/lib/db";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const all = new URL(req.url).searchParams.get("all") === "1";
  const q = getDb().select().from(deadLetters);
  return json(await (all ? q : q.where(isNull(deadLetters.requeuedAt))).orderBy(desc(deadLetters.createdAt)).limit(200));
}
