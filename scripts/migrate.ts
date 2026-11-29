import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "../src/lib/db";

async function main() {
  const { db, pool } = createDb(undefined, 2);
  await migrate(db, { migrationsFolder: "drizzle" });
  await pool.end();
  console.log("migrations applied");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
