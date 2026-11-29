import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDb>["db"];

export function createDb(url = process.env.DATABASE_URL, max = 20) {
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString: url, max });
  return { pool, db: drizzle(pool, { schema }) };
}

const g = globalThis as unknown as { __wsDb?: ReturnType<typeof createDb> };

/** Process-wide handle (survives Next.js hot reload in dev). */
export function getDb(): Db {
  g.__wsDb ??= createDb();
  return g.__wsDb.db;
}

export * from "./schema";
