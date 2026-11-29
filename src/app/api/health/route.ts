import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { getEngine } from "@/lib/engine/singleton";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await getDb().execute(sql`select 1`);
    const redis = await getEngine().ping();
    return json({ ok: true, postgres: "up", redis: redis.toLowerCase() });
  } catch (e) {
    return json({ ok: false, error: String(e) }, 503);
  }
}
