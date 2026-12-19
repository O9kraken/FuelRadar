import express from "express";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import helmet from "helmet";
import compression from "compression";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { Failure, lookup, type Context } from "./access.ts";
import { operations } from "./operations.ts";
import { cityFeed } from "./signals.ts";
import { snapshot, pair, key } from "./evidence.ts";
import { point, route } from "./routing.ts";
import {
  statuses,
  distance,
  type City,
} from "../../packages/contracts/index.ts";
import type { Db } from "./db.ts";

const filters = z.object({
  city: key,
  fuel: key.optional(),
  bbox: z.string().optional(),
  status: z.enum(statuses).optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(2000),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lon: z.coerce.number().min(-180).max(180).optional(),
});
export function server(db: Db, cities: City[], demo: boolean, dev = false) {
  const app = express();
  const updates = new EventEmitter();
  updates.setMaxListeners(0);
  const ctx: Context = {
    db,
    cities,
    demo,
    changed: (city) => updates.emit("change", city),
  };
  const api = express.Router();
  app.disable("x-powered-by");
  const serverless = process.env.VERCEL === "1";
  // Vercel may append routing or deployment-protection parameters to GETs.
  // Strip all non-filter keys there. Always validate every accepted filter.
  const catalogFilters = serverless ? filters : filters.strict();
  if (serverless) app.set("trust proxy", 1);
  const tiles = "https://tiles.openfreemap.org";
  app.use(
    helmet({
      contentSecurityPolicy: dev
        ? false
        : {
            directives: {
              "worker-src": ["'self'", "blob:"],
              "connect-src": ["'self'", tiles],
              "img-src": ["'self'", "blob:", "data:", tiles],
              "upgrade-insecure-requests":
                process.env.NODE_ENV === "production" ? [] : null,
            },
          },
    }),
  );
  app.use(
    compression({
      filter: (req, res) =>
        !req.path.endsWith("/events") && compression.filter(req, res),
    }),
  );
  app.get("/health/live", (_, res) => res.json({ ok: true }));
  app.get("/health/ready", async (_, res) => {
    await db.query("SELECT 1 FROM stations LIMIT 1");
    res.json({ ok: true, demo });
  });
  app.use("/api/v1", api);
  api.use((req, res, next) => {
    res.locals.request_id = randomUUID();
    res
      .set("X-Request-ID", res.locals.request_id)
      .set("Cache-Control", "private, no-store");
    if (
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      !req.is("application/json")
    )
      throw new Failure(415, "JSON_REQUIRED");
    if (req.get("sec-fetch-site") === "cross-site" && req.method !== "GET")
      throw new Failure(403, "ORIGIN");
    next();
  });
  api.use(
    rateLimit({
      windowMs: 60000,
      limit: demo && process.env.NODE_ENV === "test" ? 600 : 180,
      standardHeaders: true,
      legacyHeaders: false,
      message: { code: "SLOW_DOWN" },
    }),
  );
  api.use(
    express.json({
      limit: "16kb",
      verify: (_req, res, buf) => {
        (res as express.Response).locals.raw = buf;
      },
    }),
  );
  const findCity = (id: unknown) => {
    const city = cities.find((c) => c.id === id);
    if (!city) throw new Failure(404, "CITY_NOT_FOUND");
    return city;
  };
  const fuelFor = (city: City, fuel: unknown) => {
    if (fuel === undefined) return "unspecified";
    if (typeof fuel !== "string" || !city.fuels.some((f) => f.id === fuel))
      throw new Failure(400, "INVALID_FUEL");
    return fuel;
  };
  api.get("/cities", (_, res) =>
    res.json({
      cities,
      demo,
      routing: !!process.env.ORS_KEY && !demo,
      writable: true,
      events: !serverless,
      notes: !demo && process.env.FUEL_NOTES === "true",
    }),
  );
  api.get("/fuels", (req, res) => res.json(findCity(req.query.city).fuels));
  const signals = cityFeed(db);
  api.get("/signals", async (req, res) => {
    const city = findCity(req.query.city);
    const fuel = fuelFor(city, req.query.fuel);
    if (demo || process.env.FUEL_NOTES !== "true" || city.country !== "Россия")
      throw new Failure(404, "FEED_DISABLED");
    try {
      const notes = await signals(city, fuel);
      res.json({
        city: city.id,
        fuel,
        notes,
        server_time: new Date().toISOString(),
      });
    } catch {
      throw new Failure(503, "FEED_UNAVAILABLE");
    }
  });
  api.get(["/stations", "/stations/nearby", "/coverage"], async (req, res) => {
    const params = catalogFilters.parse(req.query);
    const city = findCity(params.city);
    const fuel = fuelFor(city, params.fuel);
    const { items, server_time } = await snapshot(db, city, fuel);
    const direct = items.filter(
      (s) => s.source_kind === "api" && s.valid_until !== null,
    ).length;
    if (req.path === "/coverage") {
      res.json({
        city: city.id,
        total: items.length,
        available: items.filter((i) => i.status === "AVAILABLE").length,
        direct,
        server_time,
        demo,
      });
      return;
    }
    let matches = items;
    if (params.bbox) {
      const [west, south, east, north] = z
        .tuple([z.number(), z.number(), z.number(), z.number()])
        .parse(params.bbox.split(",").map(Number));
      if (
        west < -180 ||
        south < -90 ||
        east > 180 ||
        north > 90 ||
        west >= east ||
        south >= north ||
        east - west > 5 ||
        north - south > 5
      )
        throw new Failure(400, "INVALID_BOUNDS");
      matches = items.filter(
        ({ point: [x, y] }) =>
          x >= west && x <= east && y >= south && y <= north,
      );
    }
    if (params.status)
      matches = matches.filter((p) => p.status === params.status);
    if (req.path.endsWith("nearby")) {
      const origin = point.parse([params.lon, params.lat]);
      matches.sort(
        (a, b) => distance(origin, a.point) - distance(origin, b.point),
      );
    }
    res.json({
      city,
      items: matches.slice(params.offset, params.offset + params.limit),
      total: matches.length,
      direct,
      server_time,
      demo,
    });
  });
  api.get(
    [
      "/stations/:id",
      "/stations/:id/status",
      "/stations/:id/prices",
      "/stations/:id/queue",
    ],
    async (req, res) => {
      const { city } = await lookup(ctx, req.params.id);
      const { items } = await snapshot(db, city, fuelFor(city, req.query.fuel));
      const item = items.find((p) => p.id === req.params.id)!;
      const sub = req.path.split("/")[3];
      if (sub === "prices") res.json({ price: item.price });
      else if (sub === "queue") res.json({ queue: item.queue });
      else res.json(item);
    },
  );
  api.post("/recommendations", async (req, res) => {
    const input = z
      .strictObject({ city: key, fuel: key, origin: point.optional() })
      .parse(req.body);
    const city = findCity(input.city);
    const { items, server_time } = await snapshot(
      db,
      city,
      fuelFor(city, input.fuel),
    );
    const origin = input.origin || city.center;
    res.json({
      server_time,
      items: items
        .filter((p) => p.status === "AVAILABLE")
        .sort((a, b) => distance(origin, a.point) - distance(origin, b.point))
        .slice(0, 4),
    });
  });
  api.post(
    "/routes",
    rateLimit({ windowMs: 60000, limit: 10 }),
    async (req, res) => {
      const input = pair
        .extend({ origin: point, consent: z.literal(true) })
        .parse(req.body);
      const { station } = await lookup(ctx, input.station_id, input.fuel_id);
      if (demo) throw new Failure(403, "DEMO");
      res.json(await route(input.origin, station.entrance ?? station.point));
    },
  );
  api.get("/events", (req, res) => {
    if (serverless) {
      res.status(204).end();
      return;
    }
    const city = findCity(req.query.city);
    res
      .set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" })
      .flushHeaders();
    const send = (id: string) => {
      if (id === city.id || id === "*") res.write("data: refresh\n\n");
    };
    const ping = setInterval(() => res.write(": connected\n\n"), 25000);
    updates.on("change", send);
    res.write(": open\n\n");
    res.on("close", () => {
      clearInterval(ping);
      updates.off("change", send);
    });
  });
  operations(api, ctx);
  api.use(() => {
    throw new Failure(404, "NOT_FOUND");
  });
  const handle: express.ErrorRequestHandler = (err, _req, res, _next) => {
    const known = err instanceof Failure;
    const invalid = err instanceof z.ZodError || err instanceof SyntaxError;
    const status = known
      ? err.status
      : invalid
        ? 400
        : err.status === 413
          ? 413
          : 503;
    const code = known
      ? err.code
      : invalid
        ? "INVALID_INPUT"
        : status === 413
          ? "BODY_TOO_LARGE"
          : "UNAVAILABLE";
    if (status === 503 && !known)
      console.error("API_ERROR", res.locals.request_id, err.code || err.name);
    res.status(status).json({ code, request_id: res.locals.request_id });
  };
  app.use(handle);
  return app;
}
