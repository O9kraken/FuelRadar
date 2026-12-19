import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  Availability,
  SourceKind,
  Status,
  City,
  Station,
  Place,
} from "../../packages/contracts/index.ts";
import type { Db, Query } from "./db.ts";
import { channels, type Network } from "./channels.ts";

export const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const decision = z.enum([
  "AVAILABLE",
  "LOW_STOCK",
  "OUT_OF_STOCK",
  "CLOSED",
  "SALE_SUSPENDED",
  "NOT_OFFERED",
]);
export const pair = z.strictObject({ station_id: key, fuel_id: key });
export const manual = pair.extend({
  status: decision,
  restrictions: z
    .strictObject({
      max_liters: z.int().positive().max(9999).optional(),
      corporate_only: z.boolean().optional(),
      payment: z.string().trim().min(1).max(50).optional(),
    })
    .optional(),
  price_minor: z.int().min(1).max(999999).optional(),
  queue_minutes: z.int().min(1).max(180).optional(),
});
export const webhook = manual.extend({
  event_id: key,
  observed_at: z.iso.datetime(),
  schema_version: z.literal(1),
  sale_enabled: z.boolean(),
  equipment_ready: z.boolean(),
  public_access: z.boolean(),
  sellable_stock: z.boolean(),
});
export type Evidence = {
  station: string;
  fuel: string;
  source: SourceKind;
  network?: Network;
  event: string;
  observed: Date;
  expires: Date;
  body: {
    fingerprint?: string;
    grant?: string;
    status: Status;
    restrictions?: Availability["restrictions"];
    price_minor?: number;
    queue_minutes?: number;
    outcome?: string;
  };
  guest?: string;
  decision?: string;
  usable?: boolean;
  kind?: SourceKind;
  schema_version?: number;
};
export const ttl = { operator: 600000, api: 120000, driver: 300000 };

export function fromPartner(input: z.infer<typeof webhook>): Evidence {
  let status = input.status;
  if (
    input.public_access !== true ||
    input.sale_enabled !== true ||
    input.equipment_ready !== true
  )
    status = "SALE_SUSPENDED";
  else if (input.sellable_stock !== true) status = "OUT_OF_STOCK";
  if (["CLOSED", "NOT_OFFERED"].includes(input.status)) status = input.status;
  const observed = new Date(input.observed_at);
  return {
    station: input.station_id,
    fuel: input.fuel_id,
    source: "api",
    event: input.event_id,
    observed,
    expires: new Date(+observed + ttl.api),
    body: {
      status,
      restrictions: input.restrictions,
      price_minor: input.price_minor,
      queue_minutes: input.queue_minutes,
    },
  };
}
function deadline(e: Evidence) {
  return Math.min(+e.expires, +e.observed + ttl[e.source]);
}
export function fresh(e: Evidence, now: number) {
  return e.usable !== false && +e.observed <= now && now < deadline(e);
}

const trustedBody = manual.omit({ station_id: true, fuel_id: true }).extend({
  grant: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
const negativeOutcomes = ["empty", "closed", "suspended", "other"];
function accepted(e: Evidence) {
  if (e.decision !== undefined && e.decision !== "accepted") return false;
  if (e.source !== "driver") return true;
  if (e.body?.outcome === "success")
    return e.body.status === "RECENTLY_REPORTED";
  // Failure reports require explicit moderation. A missing decision is never approval.
  return (
    e.decision === "accepted" &&
    negativeOutcomes.includes(e.body?.outcome ?? "")
  );
}

function restricted(e: Evidence) {
  const terms = e.body.restrictions;
  return !!(terms?.corporate_only || terms?.max_liters || terms?.payment);
}

export function positive(e: Evidence) {
  return (
    e.source !== "driver" &&
    (e.body.status === "AVAILABLE" || e.body.status === "LOW_STOCK") &&
    !restricted(e)
  );
}

type Verdict = {
  status: Status;
  reason: string;
  basis?: Evidence;
  conflicts?: Evidence[];
};
function evaluate(rows: Evidence[], now: number): Verdict {
  if (!rows.length) return { status: "UNKNOWN", reason: "NO_EVIDENCE" };
  const latest = rows.find((e) => e.source !== "driver");
  const active = rows.filter((e) => fresh(e, now));
  if (!latest || !fresh(latest, now)) {
    const reports = active.filter(
      (e) =>
        e.source === "driver" && (!latest || +e.observed > +latest.observed),
    );
    if (!reports.length)
      return { status: "STALE", reason: "EXPIRED", basis: rows[0] };
    const refusals = reports.filter((e) => e.body.outcome !== "success");
    if (refusals.length)
      return {
        status: "CONFLICTING",
        reason: "DRIVER_REPORT",
        basis: refusals[0],
      };
    return {
      status: "RECENTLY_REPORTED",
      reason: "DRIVER_REPORT",
      basis: reports[0],
    };
  }
  if (!positive(latest)) {
    const simultaneous = active.filter(
      (e) => +e.observed === +latest.observed && positive(e),
    );
    if (simultaneous.length)
      return {
        status: "CONFLICTING",
        reason: "DISAGREEMENT",
        basis: latest,
        conflicts: simultaneous,
      };
    if (
      restricted(latest) &&
      ["AVAILABLE", "LOW_STOCK"].includes(latest.body.status)
    ) {
      return {
        status: "SALE_SUSPENDED",
        reason: "CHECK_RESTRICTIONS",
        basis: latest,
      };
    }
    return {
      status: latest.body.status,
      reason: "TRUSTED_OBSERVATION",
      basis: latest,
    };
  }

  // A newer or simultaneous refusal remains a barrier after expiration. Only a
  // strictly later trusted sale can supersede it. A driver purchase cannot.
  const stops = rows.filter((e) =>
    e.source === "driver" ? e.body.outcome !== "success" : !positive(e),
  );
  const conflicts = stops.filter(
    (e) =>
      fresh(e, now) &&
      (e.source !== "driver" || +e.observed >= +latest.observed),
  );
  if (conflicts.length)
    return {
      status: "CONFLICTING",
      reason: "DISAGREEMENT",
      basis: latest,
      conflicts,
    };
  const barrier = stops.find((e) => +e.observed >= +latest.observed);
  if (barrier)
    return { status: "STALE", reason: "RECONFIRM_AFTER_STOP", basis: barrier };
  const low = active.find((e) => e.body.status === "LOW_STOCK");
  return {
    status: low ? "LOW_STOCK" : latest.body.status,
    reason: "TRUSTED_OBSERVATION",
    basis: low ?? latest,
  };
}

function validRecord(e: Evidence, now: number) {
  if (e.kind !== undefined && e.kind !== e.source) return false;
  if (e.schema_version !== undefined && e.schema_version !== 1) return false;
  if (
    typeof e.event !== "string" ||
    !e.event.trim() ||
    typeof e.source !== "string" ||
    !Object.hasOwn(ttl, e.source)
  )
    return false;
  if (e.usable !== undefined && typeof e.usable !== "boolean") return false;
  if (!(e.observed instanceof Date) || !(e.expires instanceof Date))
    return false;
  if (!(+e.observed <= now && +e.expires > +e.observed)) return false;
  return e.source === "driver" || trustedBody.safeParse(e.body).success;
}

export function resolve(
  station: string,
  fuel: string,
  events: Evidence[],
  currency: string,
  now = Date.now(),
): Availability {
  const rows = events.filter(
    (e) => e.station === station && e.fuel === fuel && accepted(e),
  );
  const valid = rows.every((e) => validRecord(e, now));
  if (valid)
    rows.sort(
      (a, b) =>
        +b.observed - +a.observed ||
        a.source.localeCompare(b.source) ||
        a.event.localeCompare(b.event),
    );
  const verdict: Verdict = valid
    ? evaluate(rows, now)
    : { status: "UNKNOWN", reason: "INVALID_EVIDENCE" };
  const { status, reason, basis, conflicts = [] } = verdict;
  const active = !!basis && status !== "STALE" && fresh(basis, now);
  const until = active
    ? conflicts.reduce(
        (limit, e) => Math.min(limit, deadline(e)),
        deadline(basis),
      )
    : 0;
  const end = active ? new Date(until).toISOString() : null;
  const terms = active
    ? (conflicts.find(restricted) ?? basis).body.restrictions
    : null;
  const body =
    active && !conflicts.length && basis.source !== "driver"
      ? basis.body
      : null;
  const queueEnd = active ? Math.min(until, +basis.observed + 120000) : 0;
  const ids = basis
    ? [basis, ...conflicts].map((e) => [
        e.network ?? e.source,
        e.event,
        +e.observed,
      ])
    : [];
  const version = createHash("sha256")
    .update(JSON.stringify([station, fuel, status, reason, ids, end]))
    .digest("hex")
    .slice(0, 16);
  return {
    station_id: station,
    fuel_id: fuel,
    status,
    source_kind: basis?.source ?? null,
    ...(basis?.network ? { source_network: basis.network } : {}),
    observed_at: basis?.observed.toISOString() ?? null,
    valid_until: end,
    server_time: new Date(now).toISOString(),
    version,
    reason_codes: [reason],
    restrictions:
      terms?.corporate_only || terms?.payment || terms?.max_liters
        ? terms
        : null,
    price:
      end && body?.price_minor
        ? { minor: body.price_minor, currency, valid_until: end }
        : null,
    queue:
      queueEnd > now && body?.queue_minutes
        ? {
            minutes: body.queue_minutes,
            valid_until: new Date(queueEnd).toISOString(),
          }
        : null,
    inventory: null,
  };
}
export async function insert(q: Query, e: Evidence, city: string) {
  const rows = await q(
    `INSERT INTO evidence(station,fuel,source,event,kind,observed,expires,body,guest,decision)
 VALUES($1,$2,$3,$4,$10,$5,$6,$7,$8,$9) ON CONFLICT(source,event) DO NOTHING RETURNING id`,
    [
      e.station,
      e.fuel,
      e.network ?? e.source,
      e.event,
      e.observed,
      e.expires,
      JSON.stringify(e.body),
      e.guest ?? null,
      e.decision ??
        (e.source === "driver" && e.body.outcome !== "success"
          ? "review"
          : "accepted"),
      e.source,
    ],
  );
  if (rows.length) await q("INSERT INTO outbox(city) VALUES($1)", [city]);
  return !!rows.length;
}
export async function snapshot(db: Db, city: City, fuel: string) {
  const stations = await db.query<{ metadata: Station }>(
    "SELECT metadata FROM stations WHERE city=$1 AND active ORDER BY id",
    [city.id],
  );
  // Keep every tie at the latest observed_at. Driver purchases and refusals
  // have different credibility, so never let one evict the other from history.
  const events = await db.query<
    Omit<Evidence, "source"> & { channel: SourceKind | Network }
  >(
    `WITH history AS (
 SELECT e.*,s.enabled AND e.observed>s.reset_at AS usable,
 dense_rank() OVER (PARTITION BY e.station,e.fuel,e.source,
   (e.source='driver' AND e.body->>'outcome' IS DISTINCT FROM 'success')
   ORDER BY e.observed DESC) AS position
 FROM evidence e JOIN sources s ON s.id=e.source JOIN stations a ON a.id=e.station
 WHERE a.city=$1 AND a.active AND e.fuel=$2 AND e.decision='accepted')
 SELECT station,fuel,source AS channel,event,observed,expires,body,usable,decision,kind,schema_version FROM history
 WHERE position=1 OR expires>$3`,
    [city.id, fuel, new Date()],
  );
  const byStation = new Map<string, Evidence[]>();
  const config = channels();
  const operators = (process.env.OPERATOR_STATIONS ?? "").split(",");
  const operatorEnabled = !!config.secret("operator");
  for (const { channel, ...row } of events) {
    const e: Evidence =
      channel === "atan" || channel === "tes"
        ? { ...row, network: channel, source: "api" }
        : { ...row, source: channel };
    if (e.source === "api") {
      const permission = config.permission(
        e.network ?? "api",
        e.station,
        e.fuel,
        e.observed,
        "station",
      );
      if (!permission || permission.grant !== e.body?.grant) e.usable = false;
    }
    if (
      e.source === "operator" &&
      !(city.id.startsWith("demo-") && e.event.startsWith("seed:")) &&
      (!operators.includes(e.station) || !operatorEnabled)
    )
      e.usable = false;
    const group = byStation.get(e.station) ?? [];
    group.push(e);
    byStation.set(e.station, group);
  }
  const now = Date.now();
  const items: Place[] = stations.map(({ metadata: s }) => ({
    ...s,
    ...resolve(s.id, fuel, byStation.get(s.id) ?? [], city.currency, now),
  }));
  return { items, server_time: new Date(now).toISOString() };
}
