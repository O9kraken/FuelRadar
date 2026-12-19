import { catalogs, connect, migrate } from "../apps/api/db.ts";
const db = await connect(process.env.DIRECT_DATABASE_URL, ".local/catalog");
try {
  await migrate(db, await catalogs(false));
  console.log("Catalog migration complete");
} finally {
  await db.close();
}
