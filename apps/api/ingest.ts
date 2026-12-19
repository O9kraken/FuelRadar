import { createHmac } from "node:crypto";
import type { Router } from "express";
import { z } from "zod";
import { audit, equal, Failure, hash, type Context } from "./access.ts";
import { channels, networks, type Channel } from "./channels.ts";
import { fromPartner, insert, positive, ttl, webhook } from "./evidence.ts";

type Result = { status: number; code?: string; created?: boolean };
const batch = z.array(z.unknown()).min(1).max(20);

export function ingest(router: Router, ctx: Context) {
  for (const channel of ["api", ...networks] as const) {
    router.post(
      "/ingest/" + (channel === "api" ? "partner" : channel),
      async (req, res) => {
        const config = channels();
        const secret = config.secret(channel);
        const stamp = req.get("X-Timestamp") || "";
        const raw = res.locals.raw;
        if (
          !secret ||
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
        const many = channel !== "api" && Array.isArray(req.body);
        const rows = many ? batch.parse(req.body) : [req.body];
        const results = await record(ctx, channel, config, rows);
        if (many) {
          res.status(207).json({ results });
          return;
        }
        const [{ status, code, created }] = results;
        if (code) throw new Failure(status, code);
        res.status(status).json({ created });
      },
    );
  }
}

async function record(
  ctx: Context,
  channel: Channel,
  config: ReturnType<typeof channels>,
  rows: unknown[],
) {
  const results: Result[] = [];
  const changed = new Set<string>();
  const pending = rows.flatMap((raw, index) => {
    const parsed = webhook.safeParse(raw);
    if (!parsed.success) {
      results[index] = { status: 400, code: "INVALID_INPUT" };
      return [];
    }
    const input = parsed.data;
    const e = fromPartner(input);
    // A delayed refusal can still invalidate a longer-lived operator sale.
    // It keeps its original expiry, even when it is already stale.
    const age = Date.now() - Number(e.observed);
    if (age < 0 || age >= (positive(e) ? ttl.api : ttl.operator)) {
      results[index] = { status: 422, code: "OBSERVATION_TIME" };
      return [];
    }
    const grant = config.permission(
      channel,
      e.station,
      e.fuel,
      e.observed,
      "external",
    );
    e.body.fingerprint = hash(JSON.stringify(input));
    if (channel !== "api") e.network = channel;
    if (grant) {
      e.station = grant.station;
      e.body.grant = grant.grant;
    }
    return [{ e, index, grant }];
  });
  if (!pending.length) return results;
  await ctx.db.tx(async (q) => {
    const [source] = await q<{ enabled: boolean; reset_at: string }>(
      "SELECT enabled,reset_at::text FROM sources WHERE id=$1 FOR UPDATE",
      [channel],
    );
    if (!source?.enabled) throw new Failure(409, "SOURCE_DISABLED");
    const stations = await q<{ id: string; city: string }>(
      "SELECT id,city FROM stations WHERE active AND id=ANY($1::text[])",
      [pending.flatMap((p) => (p.grant ? [p.e.station] : []))],
    );
    for (const { e, index, grant } of pending) {
      if (
        !source.enabled ||
        (source.reset_at !== "-infinity" &&
          !(+e.observed > Date.parse(source.reset_at)))
      ) {
        results[index] = { status: 409, code: "SOURCE_DISABLED" };
        continue;
      }
      const cityId = stations.find((row) => row.id === e.station)?.city;
      const city = ctx.cities.find((row) => row.id === cityId);
      if (!grant || !city || !city.fuels.some((f) => f.id === e.fuel)) {
        await q(
          "INSERT INTO quarantine(source,event,reason) VALUES ($1,$2,'UNMAPPED') ON CONFLICT DO NOTHING",
          [channel, e.event],
        );
        results[index] = { status: 403, code: "STATION_FORBIDDEN" };
        continue;
      }
      if (!(await insert(q, e, city.id))) {
        const [prior] = await q(
          "SELECT body->>'fingerprint' AS fingerprint,station,body->>'grant' AS permission FROM evidence WHERE source=$1 AND event=$2",
          [channel, e.event],
        );
        if (
          prior?.fingerprint === e.body.fingerprint &&
          prior.station === e.station &&
          prior.permission === (grant.grant ?? null)
        ) {
          results[index] = { status: 200, created: false };
          continue;
        }
        // Commit the quarantine and hold before returning 409.
        await q(
          "INSERT INTO quarantine(source,event,reason) VALUES ($1,$2,'EVENT_CONFLICT') ON CONFLICT DO NOTHING",
          [channel, e.event],
        );
        await q(
          "UPDATE sources SET enabled=false,reset_at=clock_timestamp() WHERE id=$1",
          [channel],
        );
        await audit(
          q,
          "system",
          "disable",
          channel,
          "EVENT_CONFLICT " + e.event,
        );
        source.enabled = false;
        changed.add("*");
        results[index] = { status: 409, code: "EVENT_CONFLICT" };
        continue;
      }
      if (e.body.status === "CLOSED") {
        for (const { id: fuel } of city.fuels) {
          // Outside the grant this only blocks an older sale. Read-time
          // permission checks prevent publishing a status for that grade.
          if (fuel === e.fuel) continue;
          await insert(
            q,
            {
              ...e,
              event: e.event + ":" + fuel,
              fuel,
              body: { status: "CLOSED", grant: grant.grant },
            },
            city.id,
          );
        }
      }
      changed.add(city.id);
      results[index] = { status: 201, created: true };
    }
  });
  for (const city of changed) ctx.changed(city);
  return results;
}
