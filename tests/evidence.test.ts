import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { catalogs, connect, getCities, migrate } from "../apps/api/db.ts";
import {
  fromPartner,
  insert,
  resolve,
  snapshot,
  ttl,
  type Evidence,
} from "../apps/api/evidence.ts";
import type { SourceKind, Status } from "../packages/contracts/index.ts";

const station = "demo-1";
Object.assign(process.env, {
  OPERATOR_STATIONS: station,
  OPERATOR_TOKEN: randomUUID(),
  PARTNER_STATIONS: station,
  PARTNER_SECRET: randomUUID(),
});
const fuel = "ai95";
const epoch = Date.parse("2026-01-30T10:00:00Z");

function event(
  source: SourceKind,
  status: Status,
  at = epoch,
  id = source + "-" + status,
): Evidence {
  const item: Evidence = {
    station,
    fuel,
    source,
    event: id,
    body: { status },
    observed: new Date(at),
    expires: new Date(at + ttl[source]),
  };
  if (source === "driver")
    item.body.outcome = status === "RECENTLY_REPORTED" ? "success" : "empty";
  return item;
}
const status = (rows: Evidence[], at = epoch) =>
  resolve(station, fuel, rows, "RUB", at);
const sale = event("operator", "AVAILABLE");

test("Explicit public sale has no restrictions for the client", () => {
  const open = event("api", "AVAILABLE");
  open.body.restrictions = { corporate_only: false };
  assert.equal(status([open]).status, "AVAILABLE");
  assert.equal(status([open]).restrictions, null);
});
const denial = event("driver", "CONFLICTING", epoch + 1);

test("A price, a tank measurement, and another fuel or station cannot confirm this sale", () => {
  assert.equal(status([]).status, "UNKNOWN");
  assert.equal(
    status([
      { ...sale, station: "demo-2" },
      { ...sale, fuel: "diesel" },
    ]).status,
    "UNKNOWN",
  );
  const input = {
    station_id: station,
    fuel_id: fuel,
    status: "AVAILABLE" as const,
    event_id: "s1",
    observed_at: new Date(epoch).toISOString(),
    schema_version: 1 as const,
    sale_enabled: true,
    equipment_ready: true,
    public_access: true,
    sellable_stock: true,
    price_minor: 5050,
  };
  assert.equal(status([fromPartner(input)]).status, "AVAILABLE");
  for (const field of [
    "sale_enabled",
    "equipment_ready",
    "public_access",
    "sellable_stock",
  ]) {
    const observation = fromPartner({ ...input, [field]: false });
    assert.equal(
      status([observation]).status,
      field === "sellable_stock" ? "OUT_OF_STOCK" : "SALE_SUSPENDED",
    );
  }
  assert.equal(
    status([event("driver", "RECENTLY_REPORTED")]).status,
    "RECENTLY_REPORTED",
  );
  assert.equal(status([event("driver", "AVAILABLE")]).status, "UNKNOWN");
});

test("Malformed evidence cannot establish or revive availability", () => {
  const invalid: Evidence[] = [
    { ...sale, kind: "driver" },
    { ...sale, source: "fake" as SourceKind },
    { ...sale, schema_version: 2 },
    { ...sale, expires: new Date(NaN) },
    { ...sale, observed: new Date(epoch + 1) },
    { ...sale, observed: new Date(NaN) },
    { ...sale, event: "" },
    { ...sale, event: 123 as unknown as string },
    {
      ...sale,
      body: { status: "AVAILABLE", restrictions: { max_liters: -1 } },
    },
    { ...sale, body: { status: "AVAILABLE", price_minor: 0 } },
  ];
  for (const row of invalid) {
    const result = status([sale, row]);
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.valid_until, null);
    assert.equal(result.price, null);
    assert.equal(result.reason_codes[0], "INVALID_EVIDENCE");
  }
});

test("TTL is bounded by the observation, including independent queue expiration and replay", () => {
  const record = {
    ...sale,
    expires: new Date(epoch + ttl.operator * 2),
    body: { ...sale.body, price_minor: 6400, queue_minutes: 5 },
  };
  const initial = status([record]);
  assert.equal(initial.queue?.minutes, 5);
  assert.equal(
    initial.queue?.valid_until,
    new Date(epoch + 120000).toISOString(),
  );
  assert.equal(status([record], epoch + 120000).queue, null);
  assert.equal(status([record], epoch + 120000).price?.minor, 6400);
  assert.equal(
    initial.valid_until,
    new Date(epoch + ttl.operator).toISOString(),
  );
  const before = status([record, record], epoch + ttl.operator - 1);
  assert.equal(before.status, "AVAILABLE");
  assert.equal(before.version, initial.version);
  for (const at of [epoch + ttl.operator, epoch + ttl.operator + 1]) {
    const expired = status([record], at);
    assert.equal(expired.status, "STALE");
    assert.notEqual(expired.version, initial.version);
    assert.equal(expired.valid_until, null);
    assert.equal(expired.price, null);
  }
});

test("Only a moderated refusal can override a trusted signal. It remains a barrier after its own TTL", () => {
  for (const decision of [undefined, "review", "withdrawn", "removed"]) {
    assert.equal(
      status([sale, { ...denial, decision }], epoch + 5).status,
      "AVAILABLE",
    );
  }
  const rows = [sale, { ...denial, decision: "accepted" }];
  const conflict = status(rows, epoch + 5);
  assert.equal(conflict.status, "CONFLICTING");
  assert.equal(conflict.valid_until, denial.expires.toISOString());
  assert.notEqual(conflict.version, status([sale]).version);
  const expired = status(rows, +denial.expires);
  assert.equal(expired.status, "STALE");
  assert.equal(expired.reason_codes[0], "RECONFIRM_AFTER_STOP");
  assert.notEqual(expired.version, conflict.version);
  assert.equal(
    status(
      [...rows, event("driver", "RECENTLY_REPORTED", +denial.expires)],
      +denial.expires,
    ).status,
    "STALE",
  );
  assert.equal(
    status(
      [...rows, event("api", "AVAILABLE", +denial.expires)],
      +denial.expires,
    ).status,
    "AVAILABLE",
  );
});

test("Cross-source restrictions and low stock are considered even alongside a newer unconstrained report", () => {
  const open = event("operator", "AVAILABLE", epoch + 1);
  for (const restrictions of [
    { corporate_only: true },
    { payment: "карта" },
    { max_liters: 15 },
  ]) {
    const limit = event("api", "AVAILABLE");
    limit.body.restrictions = restrictions;
    assert.equal(status([limit]).status, "SALE_SUSPENDED");
    const result = status([open, limit], epoch + 1);
    assert.equal(result.status, "CONFLICTING");
    assert.deepEqual(result.restrictions, restrictions);
    assert.equal(result.valid_until, limit.expires.toISOString());
    assert.equal(status([open, limit], +limit.expires).status, "AVAILABLE");
  }
  assert.equal(
    status([open, event("api", "LOW_STOCK")], epoch + 1).status,
    "LOW_STOCK",
  );
});

test("A conflict inherits the shortest evidence lifetime even if a third observation is older", () => {
  const previous = event("api", "OUT_OF_STOCK", epoch - 60000);
  const recent = event("operator", "AVAILABLE", epoch);
  const driver = { ...denial, decision: "accepted" };
  const result = status([previous, recent, driver], epoch + 5);
  assert.equal(result.status, "CONFLICTING");
  assert.equal(result.valid_until, previous.expires.toISOString());
  const after = status([previous, recent, driver], +previous.expires);
  assert.equal(after.status, "CONFLICTING");
  assert.equal(after.valid_until, driver.expires.toISOString());
  assert.notEqual(after.version, result.version);
  assert.equal(
    status([previous, recent, driver], +driver.expires).status,
    "STALE",
  );
});

test("Equal-time stop and sale never resolve to green under arbitrary IDs, ordering or elapsed time", () => {
  fc.assert(
    fc.property(
      fc.uuid(),
      fc.uuid(),
      fc.constantFrom(
        "CLOSED",
        "OUT_OF_STOCK",
        "NOT_OFFERED",
        "SALE_SUSPENDED",
      ),
      fc.integer({ min: 0, max: ttl.operator - 1 }),
      (id1, id2, stop, elapsed) => {
        const positive = event("operator", "AVAILABLE", epoch, id1);
        const negative = event("api", stop as Status, epoch, id2);
        const first = status([positive, negative], epoch + elapsed);
        const reversed = status([negative, positive], epoch + elapsed);
        assert.deepEqual(first, reversed);
        assert.equal(first.status, elapsed < ttl.api ? "CONFLICTING" : "STALE");
        assert.equal(
          first.valid_until,
          elapsed < ttl.api ? negative.expires.toISOString() : null,
        );
      },
    ),
    { seed: 301, numRuns: 100 },
  );
});

test("Out-of-order replays never restore an older confirmation once a source has reported a stop", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: ttl.operator - ttl.api - 1 }),
      fc.boolean(),
      (delay, reverse) => {
        const stop = event("api", "OUT_OF_STOCK", epoch + delay);
        const rows = [
          stop,
          event("operator", "AVAILABLE", epoch + delay - 1),
          sale,
        ];
        if (reverse) rows.reverse();
        assert.equal(status(rows, +stop.observed).status, "OUT_OF_STOCK");
        assert.equal(status(rows, +stop.expires).status, "STALE");
        assert.equal(status(rows, epoch + ttl.operator - 1).status, "STALE");
      },
    ),
    { seed: 226, numRuns: 100 },
  );
});

test("PostGIS snapshot retains expired refusal after later purchase and re-evaluates moderation and reset", async () => {
  const db = await connect();
  try {
    const data = await catalogs(true);
    await migrate(db, data);
    await migrate(db, data);
    const [city] = await getCities(db, true);
    const read = async () =>
      (await snapshot(db, city, fuel)).items.find((p) => p.id === station)!;
    const write = (e: Evidence) => db.tx((q) => insert(q, e, city.id));
    const now = Date.now();
    const available = event("operator", "AVAILABLE", now - 450000);
    const refused = event("driver", "CONFLICTING", now - 420000);
    const later = event("driver", "RECENTLY_REPORTED", now - 15000);
    assert.equal((await read()).status, "UNKNOWN");
    assert.ok(await write(available));
    assert.ok(await write(refused));
    assert.ok(await write(later));
    const current = await read();
    assert.equal(current.status, "AVAILABLE");
    assert.equal(current.valid_until, available.expires.toISOString());
    assert.equal(
      await write({
        ...available,
        observed: new Date(now),
        expires: new Date(now + ttl.operator),
      }),
      false,
    );
    assert.equal((await read()).version, current.version);
    await db.query("UPDATE evidence SET decision='accepted' WHERE event=$1", [
      refused.event,
    ]);
    const stale = await read();
    assert.equal(stale.status, "STALE");
    assert.notEqual(stale.version, current.version);
    assert.equal(stale.valid_until, null);
    const confirm = event("api", "AVAILABLE", now - 10000);
    assert.ok(await write(confirm));
    assert.equal((await read()).status, "AVAILABLE");
    await db.query("UPDATE sources SET enabled=false WHERE id='api'");
    assert.notEqual((await read()).status, "AVAILABLE");
    await db.query(
      "UPDATE sources SET enabled=true,reset_at=clock_timestamp() WHERE id='api'",
    );
    assert.notEqual((await read()).status, "AVAILABLE");
    const [counts] = await db.query(
      "SELECT count(*)::int AS events FROM outbox",
    );
    assert.equal(counts.events, 4);
  } finally {
    await db.close();
  }
});

test("PostGIS snapshot retains expired same-instant denials regardless of insertion order", async () => {
  const db = await connect();
  try {
    await migrate(db, await catalogs(true));
    const [city] = await getCities(db, true);
    const observed = Date.now() - 190000;
    for (const id of ["demo-1", "demo-2"]) {
      const stop = {
        ...event("operator", "CLOSED", observed, "stop-" + id),
        station: id,
        expires: new Date(observed + ttl.api),
      };
      const open = {
        ...event("operator", "AVAILABLE", observed, "open-" + id),
        station: id,
      };
      await db.tx(async (q) => {
        for (const entry of id === "demo-1" ? [open, stop] : [stop, open])
          await insert(q, entry, city.id);
      });
    }
    const snapshotNow = await snapshot(db, city, fuel);
    for (const id of ["demo-1", "demo-2"])
      assert.equal(snapshotNow.items.find((s) => s.id === id)?.status, "STALE");
    const otherFuel = await snapshot(db, city, "diesel");
    assert.ok(otherFuel.items.every((s) => s.status === "UNKNOWN"));
  } finally {
    await db.close();
  }
});
