import { readFile, readdir, mkdir } from "node:fs/promises";
import pg from "pg";
import { z } from "zod";
import type { Catalog, City } from "../../packages/contracts/index.ts";
export type Query = <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<T[]>;
export type Db = {
  query: Query;
  tx: <T>(fn: (q: Query) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

export async function connect(url?: string, dir?: string): Promise<Db> {
  if (url) {
    if (
      process.env.NODE_ENV === "production" &&
      !["verify-full", "require"].includes(
        new URL(url).searchParams.get("sslmode") || "",
      )
    )
      throw Error("TLS required");
    const pool = new pg.Pool({
      connectionString: url,
      max: 4,
      connectionTimeoutMillis: 5000,
      statement_timeout: 8000,
      idleTimeoutMillis: 15000,
    });
    pool.on("error", () => console.error("PG_CONNECTION_LOST"));
    return {
      query: async (sql, params) => (await pool.query(sql, params)).rows,
      close: () => pool.end(),
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn(
            async (sql, params) => (await client.query(sql, params)).rows,
          );
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
    };
  }
  if (process.env.NODE_ENV === "production")
    throw Error("DATABASE_URL required");
  if (dir) await mkdir(dir, { recursive: true });
  const { PGlite } = await import("@electric-sql/pglite");
  const { postgis } = await import("@electric-sql/pglite-postgis");
  const db = new PGlite({ dataDir: dir, extensions: { postgis } });
  return {
    query: async <T>(sql: string, params?: unknown[]) =>
      (await db.query<T>(sql, params)).rows,
    tx: (fn) =>
      db.transaction((tx) =>
        fn(
          async <T>(sql: string, params?: unknown[]) =>
            (await tx.query<T>(sql, params)).rows,
        ),
      ),
    close: () => db.close(),
  };
}

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const point = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);
const catalogSchema = z.object({
  id,
  country: z.string(),
  region: z.string(),
  name: z.string(),
  center: point,
  timezone: z.string(),
  currency: z.string(),
  date: z.iso.date(),
  source: z.string(),
  fuels: z.array(z.object({ id, name: z.string() })).min(1),
  stations: z
    .array(
      z.object({
        id,
        name: z.string(),
        address: z.string(),
        point,
        entrance: point.optional(),
        phone: z
          .string()
          .regex(/^\+?[0-9 -]{5,22}$/)
          .optional(),
      }),
    )
    .min(1),
});
export async function catalogs(demo: boolean): Promise<Catalog[]> {
  const files = (await readdir("data"))
    .filter((f) => f.endsWith(".json") && (f === "demo.json") === demo)
    .sort()
    .reverse();
  const result: Catalog[] = [];
  for (const file of files)
    result.push(
      ...catalogSchema
        .array()
        .parse(JSON.parse(await readFile("data/" + file, "utf8"))),
    );
  const all = result.flatMap((c) => [c.id, ...c.stations.map((s) => s.id)]);
  if (
    !result.length ||
    new Set(all).size !== all.length ||
    all.some((k) => k.startsWith("demo-") !== demo)
  )
    throw Error("Invalid catalog or mixed modes");
  return result;
}
export async function migrate(db: Db, data: Catalog[]) {
  const ddl = await readFile("infra/001.sql", "utf8");
  await db.tx(async (q) => {
    await q("SELECT pg_advisory_xact_lock(5301247)");
    for (const sql of ddl.split(";").filter((s) => s.trim())) await q(sql);
    await q("UPDATE cities SET active=false");
    await q("UPDATE stations SET active=false");
    for (const { stations, ...city } of data) {
      await q(
        `INSERT INTO cities(id,metadata,center) VALUES($1,$2,ST_SetSRID(ST_Point($3,$4),4326))
    ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,center=excluded.center,active=true`,
        [
          city.id,
          JSON.stringify({ ...city, count: stations.length }),
          ...city.center,
        ],
      );
      await q(
        `INSERT INTO stations(id,city,metadata,point)
    SELECT s->>'id',$1,s,ST_SetSRID(ST_Point((s->'point'->>0)::float8,(s->'point'->>1)::float8),4326)
    FROM jsonb_array_elements($2::jsonb) AS s
    ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,point=excluded.point,active=true WHERE stations.city=excluded.city`,
        [city.id, JSON.stringify(stations)],
      );
      await q(
        `INSERT INTO station_fuels(station,fuel)
    SELECT id,unnest($2::text[]) FROM stations WHERE active AND city=$1 ON CONFLICT DO NOTHING`,
        [city.id, city.fuels.map((f) => f.id)],
      );
    }
    await q(
      "INSERT INTO sources(id) VALUES ('operator'),('api'),('driver') ON CONFLICT DO NOTHING",
    );
    await q(
      "INSERT INTO sources(id,enabled) VALUES ('atan',$1),('tes',$1) ON CONFLICT DO NOTHING",
      [data.length > 0 && data.every((c) => c.id.startsWith("demo-"))],
    );
  });
}
export async function getCities(db: Db, demo: boolean) {
  const rows = await db.query<{ metadata: City }>(
    "SELECT metadata FROM cities WHERE active ORDER BY id",
  );
  if (
    !rows.length ||
    rows.some((r) => r.metadata.id.startsWith("demo-") !== demo)
  )
    throw Error("Catalog mismatch");
  return rows.map((r) => r.metadata);
}
