import express from "express";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { catalogs, connect, getCities, migrate } from "./db.ts";
import { server } from "./server.ts";
import { insert, ttl } from "./evidence.ts";

const dev = process.argv.includes("--dev");
const demo = process.argv.includes("--demo");
const prod = process.env.NODE_ENV === "production";
if (prod && (dev || demo || process.env.DEMO_MODE !== "false"))
  throw Error("Release requires DEMO_MODE=false");
const db = await connect(
  demo ? undefined : process.env.DATABASE_URL,
  demo ? undefined : process.env.LOCAL_DB_PATH || ".local/catalog",
);
if ((!prod && !process.env.DATABASE_URL) || demo)
  await migrate(db, await catalogs(demo));
const cities = await getCities(db, demo);
if (demo) {
  const { stations, fuels } = (await catalogs(true))[0];
  const statuses = [
    "AVAILABLE",
    "RECENTLY_REPORTED",
    "OUT_OF_STOCK",
    "UNKNOWN",
    "AVAILABLE",
    "LOW_STOCK",
  ] as const;
  await db.tx(async (q) => {
    for (const [index, s] of stations.entries()) {
      for (const fuel of fuels.slice(0, 2)) {
        const status = statuses[index];
        if (status === "UNKNOWN") continue;
        const source = status === "RECENTLY_REPORTED" ? "driver" : "operator";
        const observed = new Date();
        await insert(
          q,
          {
            station: s.id,
            fuel: fuel.id,
            source,
            event: "seed:" + randomUUID(),
            observed,
            expires: new Date(+observed + ttl[source]),
            body: {
              status,
              outcome: source === "driver" ? "success" : undefined,
              price_minor: status === "AVAILABLE" ? 6310 : undefined,
            },
          },
          cities[0].id,
        );
      }
    }
  });
}
const app = server(db, cities, demo, dev);
if (dev) {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false },
    appType: "spa",
  });
  app.use(vite.middlewares);
} else {
  app.use(
    express.static("dist", {
      setHeaders(res, file) {
        if (file.includes("assets"))
          res.set("Cache-Control", "public,max-age=31536000,immutable");
      },
    }),
  );
  app.get("/{*path}", (_, res) => res.sendFile(resolve("dist/index.html")));
}
const port = demo
  ? Number(process.env.DEMO_PORT || 4174)
  : Number(process.env.PORT || 4173);
const listener = app.listen(
  port,
  prod || process.env.CONTAINER ? "0.0.0.0" : "127.0.0.1",
  () =>
    console.log(
      "FuelRadar",
      demo ? "DEMO" : "CATALOG",
      "http://127.0.0.1:" + port,
    ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    listener.close();
    listener.closeAllConnections();
    await db.close();
    process.exit(0);
  });
