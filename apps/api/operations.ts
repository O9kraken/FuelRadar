import type { Router } from "express";
import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  allowed,
  audit,
  authorized,
  equal,
  Failure,
  hash,
  lookup,
  reason,
  type Context,
} from "./access.ts";
import { fromPartner, insert, manual, pair, ttl, webhook } from "./evidence.ts";
import { results } from "../../packages/contracts/index.ts";
import { rateLimit } from "express-rate-limit";

const report = pair.extend({
  outcome: z.enum(results),
  guest: z.uuid(),
  event: z.uuid(),
  observed_at: z.iso.datetime().optional(),
});
const moderation = z.strictObject({
  id: z.string().regex(/^\d+$/),
  decision: z.enum(["accepted", "removed"]),
  reason,
});
const switchSource = z.strictObject({
  source: z.enum(["api", "operator", "driver"]),
  enabled: z.boolean(),
  reason,
});
const limited = () =>
  rateLimit({
    windowMs: 60000,
    limit: 12,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: "SLOW_DOWN" },
  });

export function operations(router: Router, ctx: Context) {
  const { db, changed } = ctx;
  router.post("/reports", limited(), async (req, res) => {
    const input = report.parse(req.body);
    const { city } = await lookup(ctx, input.station_id, input.fuel_id);
    const guest = hash(input.guest);
    const observed = input.observed_at
      ? new Date(input.observed_at)
      : new Date();
    const now = Date.now();
    if (+observed > now || now - +observed >= ttl.driver)
      throw new Failure(422, "OBSERVATION_TIME");
    const decision = input.outcome === "success" ? "accepted" : "review";
    const result = await db.tx(async (q) => {
      await q("SELECT pg_advisory_xact_lock(hashtext($1))", [guest]);
      const [source] = await q(
        "SELECT enabled, $1::timestamptz > reset_at AS current FROM sources WHERE id='driver' FOR SHARE",
        [observed],
      );
      if (!source.enabled || !source.current)
        throw new Failure(409, "SOURCE_DISABLED");
      const [prior] = await q(
        `SELECT decision, guest=$2 AND station=$3 AND fuel=$4 AND body->>'outcome'=$5
    AND ($6::timestamptz IS NULL OR observed=$6) AS matches
    FROM evidence WHERE source='driver' AND event=$1`,
        [
          input.event,
          guest,
          input.station_id,
          input.fuel_id,
          input.outcome,
          input.observed_at ? observed : null,
        ],
      );
      if (prior) {
        if (
          !prior.matches ||
          !["accepted", "review"].includes(String(prior.decision))
        )
          throw new Failure(409, "EVENT_CONFLICT");
        return { created: false, decision: prior.decision };
      }
      const recent = await q(
        `SELECT 1 FROM evidence WHERE guest=$1 AND station=$2 AND fuel=$3
    AND received>now()-interval '5 minutes' AND decision<>'withdrawn' LIMIT 1`,
        [guest, input.station_id, input.fuel_id],
      );
      if (recent.length) throw new Failure(429, "RECENT_REPORT");
      const created = await insert(
        q,
        {
          station: input.station_id,
          fuel: input.fuel_id,
          event: input.event,
          source: "driver",
          guest,
          decision,
          observed,
          expires: new Date(+observed + ttl.driver),
          body: {
            outcome: input.outcome,
            status:
              input.outcome === "success" ? "RECENTLY_REPORTED" : "CONFLICTING",
          },
        },
        city.id,
      );
      // A concurrent request from a different guest may have claimed this event ID.
      if (!created) throw new Failure(409, "EVENT_CONFLICT");
      return { created, decision };
    });
    if (result.created) changed(city.id);
    res.status(result.created ? 201 : 200).json(result);
  });
  router.post("/reports/withdraw", limited(), async (req, res) => {
    const { event, guest } = z
      .strictObject({ event: z.uuid(), guest: z.uuid() })
      .parse(req.body);
    const [record] = await db.query(
      `UPDATE evidence SET decision='withdrawn' WHERE guest=$1 AND event=$2 AND source='driver' RETURNING station`,
      [hash(guest), event],
    );
    if (!record) throw new Failure(404, "REPORT_NOT_FOUND");
    changed((await lookup(ctx, record.station)).city.id);
    res.json({ withdrawn: true });
  });
  router.get("/operator/stations", async (req, res) => {
    authorized(req, "operator");
    const items = await db.query(
      `SELECT metadata,city FROM stations WHERE active AND id=ANY($1::text[])`,
      [allowed("operator")],
    );
    const history = await db.query(
      `SELECT station,fuel,observed,expires,body FROM evidence WHERE station=ANY($1::text[]) AND source='operator' ORDER BY id DESC LIMIT 25`,
      [allowed("operator")],
    );
    res.json({ items, history, cities: ctx.cities, ttl: ttl.operator });
  });
  router.post("/operator/status", limited(), async (req, res) => {
    authorized(req, "operator");
    const update = manual.parse(req.body);
    if (!allowed("operator").includes(update.station_id))
      throw new Failure(403, "STATION_FORBIDDEN");
    const { city } = await lookup(ctx, update.station_id, update.fuel_id);
    const observed = new Date();
    const expires = new Date(+observed + ttl.operator);
    await db.tx(async (q) => {
      const [source] = await q(
        "SELECT enabled FROM sources WHERE id='operator' FOR UPDATE",
      );
      if (!source.enabled) throw new Failure(409, "SOURCE_DISABLED");
      const fuels =
        update.status === "CLOSED"
          ? city.fuels.map((f) => f.id)
          : [update.fuel_id];
      for (const fuel of fuels)
        await insert(
          q,
          {
            station: update.station_id,
            fuel,
            event: randomUUID(),
            source: "operator",
            observed,
            expires,
            body: {
              status: update.status,
              restrictions: update.restrictions,
              price_minor: update.price_minor,
              queue_minutes: update.queue_minutes,
            },
          },
          city.id,
        );
      await audit(
        q,
        "operator",
        "confirm",
        update.station_id,
        update.fuel_id + " " + update.status,
      );
    });
    changed(city.id);
    res.status(201).json({ valid_until: expires });
  });
  router.post("/ingest/partner", async (req, res) => {
    const secret = process.env.PARTNER_SECRET;
    const stamp = req.get("X-Timestamp") || "";
    const raw = res.locals.raw;
    if (
      !secret ||
      secret.length < 32 ||
      !/^\d{10}$/.test(stamp) ||
      Math.abs(Date.now() - Number(stamp) * 1000) > 60000 ||
      !raw
    )
      throw new Failure(401, "UNAUTHORIZED");
    const signature = createHmac("sha256", secret)
      .update(stamp + ".")
      .update(raw)
      .digest("hex");
    if (!equal(signature, req.get("X-Signature") || ""))
      throw new Failure(401, "UNAUTHORIZED");
    const input = webhook.parse(req.body);
    const e = fromPartner(input);
    e.body.fingerprint = hash(JSON.stringify(input));
    if (+e.observed > Date.now() || +e.expires <= Date.now())
      throw new Failure(422, "OBSERVATION_TIME");
    if (!allowed("api").includes(e.station)) {
      await db.query(
        "INSERT INTO quarantine(source,event,reason) VALUES ('api',$1,'UNMAPPED') ON CONFLICT DO NOTHING",
        [e.event],
      );
      throw new Failure(403, "STATION_FORBIDDEN");
    }
    const { city } = await lookup(ctx, e.station, e.fuel);
    const created = await db.tx(async (q) => {
      const [source] = await q(
        "SELECT enabled,observed_at>reset_at AS current FROM sources CROSS JOIN (SELECT $1::timestamptz AS observed_at) t WHERE id='api' FOR UPDATE",
        [e.observed],
      );
      if (!source.enabled || !source.current)
        throw new Failure(409, "SOURCE_DISABLED");
      const created = await insert(q, e, city.id);
      if (!created) {
        const [prior] = await q(
          "SELECT body->>'fingerprint' AS fingerprint FROM evidence WHERE source='api' AND event=$1",
          [e.event],
        );
        if (prior?.fingerprint === e.body.fingerprint) return false;
        // Commit the hold before returning an error to the sender.
        await q(
          "INSERT INTO quarantine(source,event,reason) VALUES ('api',$1,'EVENT_CONFLICT') ON CONFLICT DO NOTHING",
          [e.event],
        );
        await q(
          "UPDATE sources SET enabled=false, reset_at=clock_timestamp() WHERE id='api'",
        );
        await audit(q, "system", "disable", "api", "EVENT_CONFLICT " + e.event);
        return null;
      }
      if (created && e.body.status === "CLOSED") {
        for (const fuel of city.fuels)
          if (fuel.id !== e.fuel)
            await insert(
              q,
              {
                ...e,
                event: e.event + ":" + fuel.id,
                fuel: fuel.id,
                body: { status: "CLOSED" },
              },
              city.id,
            );
      }
      return created;
    });
    if (created === null) {
      changed("*");
      throw new Failure(409, "EVENT_CONFLICT");
    }
    if (created) changed(city.id);
    res.status(created ? 201 : 200).json({ created });
  });
  router.get("/admin/overview", async (req, res) => {
    authorized(req, "admin");
    const offset = z.coerce
      .number()
      .int()
      .min(0)
      .max(1000000)
      .default(0)
      .parse(req.query.reports_offset);
    const sources = await db.query(
      `SELECT s.id,s.enabled,max(e.observed) AS latest,count(e.id)::int AS events FROM sources s LEFT JOIN evidence e ON s.id=e.source GROUP BY s.id`,
    );
    const reports = await db.query(
      `SELECT id::text,station,fuel,body,observed,decision FROM evidence
   WHERE source='driver'
   ORDER BY CASE WHEN decision='review' AND body->>'outcome'<>'unchecked' THEN received END ASC NULLS LAST,
    received DESC, evidence.id DESC LIMIT 100 OFFSET $1`,
      [offset],
    );
    const audit = await db.query(
      "SELECT actor,action,target,reason,created FROM audit_log ORDER BY id DESC LIMIT 50",
    );
    const quarantine = await db.query(
      "SELECT source,reason,created FROM quarantine ORDER BY created DESC LIMIT 50",
    );
    res.json({ sources, reports, audit, quarantine, cities: ctx.cities });
  });
  router.post("/admin/reports", async (req, res) => {
    authorized(req, "admin");
    const input = moderation.parse(req.body);
    await db.tx(async (q) => {
      const rows = await q(
        "UPDATE evidence SET decision=$1 WHERE source='driver' AND id=$2 AND decision<>'withdrawn' AND body->>'outcome'<>'unchecked' RETURNING id",
        [input.decision, input.id],
      );
      if (!rows.length) throw new Failure(404, "REPORT_NOT_FOUND");
      await audit(q, "admin", input.decision, input.id, input.reason);
    });
    changed("*");
    res.json({ ok: true });
  });
  router.post("/admin/sources", async (req, res) => {
    authorized(req, "admin");
    const input = switchSource.parse(req.body);
    await db.tx(async (q) => {
      await q(
        "UPDATE sources SET enabled=$1,reset_at=clock_timestamp() WHERE id=$2",
        [input.enabled, input.source],
      );
      await audit(
        q,
        "admin",
        input.enabled ? "enable" : "disable",
        input.source,
        input.reason,
      );
    });
    changed("*");
    res.json({ ok: true });
  });
}
