import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import request from "supertest";
import {
  catalogs,
  connect,
  getCities,
  migrate,
  type Db,
} from "../apps/api/db.ts";
import { server } from "../apps/api/server.ts";

type Network = "atan" | "tes";
const keys = { atan: randomUUID(), tes: randomUUID() };
const admin = randomUUID();
const base = "/api/v1/";
const city = "demo-bay";
const iso = (ageMs = 0) => new Date(Date.now() - ageMs).toISOString();
// The two operators can use the same upstream ID for unrelated facilities.
const grant = (station: string, since = iso(3600000)) =>
  JSON.stringify([
    { external: "external-1", station, fuels: ["ai95", "diesel"], since },
  ]);
let db: Db;
let app: ReturnType<typeof server>;
before(async () => {
  db = await connect();
  await migrate(db, await catalogs(true));
});
beforeEach(async () => {
  Object.assign(process.env, {
    ADMIN_TOKEN: admin,
    OPERATOR_TOKEN: randomUUID(),
    OPERATOR_STATIONS: "demo-1",
    PARTNER_SECRET: randomUUID(),
    PARTNER_STATIONS: "",
    ATAN_PARTNER_SECRET: keys.atan,
    TES_PARTNER_SECRET: keys.tes,
    ATAN_STATION_MAP: grant("demo-1"),
    TES_STATION_MAP: grant("demo-2"),
  });
  await db.query("TRUNCATE evidence, quarantine, audit_log, outbox");
  await db.query("UPDATE sources SET enabled=true, reset_at='-infinity'");
  app = server(db, await getCities(db, true), true);
});
after(async () => {
  await db?.close();
});

function sale() {
  return {
    schema_version: 1,
    event_id: randomUUID(),
    station_id: "external-1",
    fuel_id: "ai95",
    observed_at: iso(),
    status: "AVAILABLE",
    sale_enabled: true,
    equipment_ready: true,
    public_access: true,
    sellable_stock: true,
  };
}
function submit(network: Network, body: object, signedBy = network) {
  const raw = JSON.stringify(body);
  const stamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", keys[signedBy])
    .update(stamp + "." + raw)
    .digest("hex");
  return request(app)
    .post(base + "ingest/" + network)
    .type("json")
    .set("X-Timestamp", stamp)
    .set("X-Signature", signature)
    .send(raw);
}
async function status(id: string, fuel = "ai95") {
  const response = await request(app)
    .get(base + "stations/" + id + "/status")
    .query({ fuel })
    .expect(200);
  return response.body;
}
async function direct(fuel = "ai95") {
  const response = await request(app)
    .get(base + "coverage")
    .query({ city, fuel })
    .expect(200);
  return response.body.direct;
}
async function recommended(fuel = "ai95") {
  const response = await request(app)
    .post(base + "recommendations")
    .send({ city, fuel })
    .expect(200);
  return response.body.items.map((item: { id: string }) => item.id);
}

test("Network credentials, external station IDs and allowed products are isolated", async () => {
  await submit("atan", sale(), "tes").expect(401);
  await submit("tes", sale(), "atan").expect(401);
  await submit("atan", { ...sale(), station_id: "demo-2" }).expect(403);
  await submit("tes", { ...sale(), fuel_id: "ai92" }).expect(403);
  await submit("atan", { ...sale(), observed_at: iso(125000) }).expect(422);
  assert.equal(await direct(), 0);
  assert.equal((await status("demo-2", "ai92")).status, "UNKNOWN");
  assert.deepEqual(await recommended(), []);
});

test("Matching event IDs deduplicate per network and a conflicting replay disables only its sender", async () => {
  const event = sale();
  await submit("atan", event).expect(201);
  await submit("atan", event).expect(200);
  await submit("tes", event).expect(201);
  for (const [station, network] of [
    ["demo-1", "atan"],
    ["demo-2", "tes"],
  ]) {
    const item = await status(station);
    assert.equal(item.status, "AVAILABLE");
    assert.equal(item.source_kind, "api");
    assert.equal(item.source_network, network);
    assert.equal(item.observed_at, event.observed_at);
    assert.equal(
      Date.parse(item.valid_until) - Date.parse(item.observed_at),
      120000,
    );
  }
  assert.equal(await direct(), 2);
  assert.equal(await direct("diesel"), 0);
  await submit("atan", { ...event, sale_enabled: false }).expect(409);
  await submit("atan", sale()).expect(409);
  assert.equal(await direct(), 1);
  assert.deepEqual(await recommended(), ["demo-2"]);
  await request(app)
    .post(base + "admin/sources")
    .set("Authorization", "Bearer " + admin)
    .send({ source: "atan", enabled: true, reason: "Test reset" })
    .expect(200);
  assert.equal(await direct(), 1);
  assert.deepEqual(await recommended(), ["demo-2"]);
  await submit("tes", sale()).expect(201);
});

test("Removing or renewing a station grant cannot keep a prior sale in recommendations", async () => {
  await submit("atan", { ...sale(), observed_at: iso(30000) }).expect(201);
  assert.equal(await direct(), 1);
  assert.deepEqual(await recommended(), ["demo-1"]);
  for (const mapping of ["[]", grant("demo-1", iso(10000))]) {
    process.env.ATAN_STATION_MAP = mapping;
    assert.equal(await direct(), 0);
    assert.deepEqual(await recommended(), []);
    assert.notEqual((await status("demo-1")).status, "AVAILABLE");
  }
  await submit("atan", sale()).expect(201);
  assert.deepEqual(await recommended(), ["demo-1"]);
});

test("Conflicting mappings, a shared secret and key rotation invalidate affected channels", async () => {
  await submit("atan", sale()).expect(201);
  await submit("tes", sale()).expect(201);
  const original = process.env.TES_STATION_MAP!;
  process.env.TES_STATION_MAP = grant("demo-1");
  assert.equal(await direct(), 0);
  await submit("atan", sale()).expect(403);
  await submit("tes", sale()).expect(403);
  process.env.TES_STATION_MAP = original;
  process.env.ATAN_PARTNER_SECRET = keys.tes;
  assert.equal(await direct(), 0);
  await submit("atan", sale(), "tes").expect(401);
  await submit("tes", sale()).expect(401);
  process.env.ATAN_PARTNER_SECRET = randomUUID();
  await submit("atan", sale()).expect(401);
  assert.notEqual((await status("demo-1")).status, "AVAILABLE");
});

test("A fresh network sale expires exactly at the original deadline without a new event", async (t) => {
  const event = sale();
  await submit("tes", event).expect(201);
  const deadline = Date.parse(event.observed_at) + 120000;
  const now = t.mock.method(Date, "now", () => deadline - 1);
  assert.equal(await direct(), 1);
  now.mock.mockImplementation(() => deadline);
  assert.equal(await direct(), 0);
  assert.equal((await status("demo-2")).status, "STALE");
  assert.deepEqual(await recommended(), []);
});

test("Batch size is bounded before writes and twenty events are accepted in order", async () => {
  const events = Array.from({ length: 20 }, sale);
  await submit("atan", []).expect(400);
  await submit("atan", [...events, sale()]).expect(400);
  assert.equal(await direct(), 0);
  const response = await submit("atan", events).expect(207);
  assert.deepEqual(
    response.body.results.map((r: { status: number }) => r.status),
    events.map(() => 201),
  );
  assert.equal(await direct(), 1);
});

test("A batch preserves per-event results and never treats failed equipment or restricted access as a sale", async () => {
  const event = sale();
  const response = await submit("tes", [
    { ...sale(), fuel_id: "ai98" },
    { ...event, equipment_ready: false },
    { ...sale(), fuel_id: "diesel", public_access: false },
    { ...event, equipment_ready: false },
  ]).expect(207);
  assert.deepEqual(
    response.body.results.map((r: { status: number }) => r.status),
    [403, 201, 201, 200],
  );
  for (const fuel of ["ai95", "diesel"]) {
    assert.equal((await status("demo-2", fuel)).status, "SALE_SUSPENDED");
    assert.deepEqual(await recommended(fuel), []);
  }
  assert.equal((await status("demo-2", "ai98")).status, "UNKNOWN");
});

test("A closure blocks a previous staff sale even on a grade outside the network grant", async () => {
  await request(app)
    .post(base + "operator/status")
    .set("Authorization", "Bearer " + process.env.OPERATOR_TOKEN)
    .send({ station_id: "demo-1", fuel_id: "ai92", status: "AVAILABLE" })
    .expect(201);
  assert.deepEqual(await recommended("ai92"), ["demo-1"]);
  await submit("atan", {
    ...sale(),
    status: "CLOSED",
    public_access: false,
  }).expect(201);
  assert.equal((await status("demo-1")).status, "CLOSED");
  assert.equal((await status("demo-1", "diesel")).status, "CLOSED");
  assert.equal(await direct("ai92"), 0);
  assert.deepEqual(await recommended("ai92"), []);
});

test("A delayed closure blocks older employee confirmations across products without starting a fresh TTL", async () => {
  const fuels = ["ai95", "diesel", "ai92"];
  for (const fuel of fuels) {
    await db.query(
      `INSERT INTO evidence(station,fuel,source,event,kind,observed,expires,body)
       VALUES('demo-1',$1,'operator',$2,'operator',$3,$4,'{"status":"AVAILABLE"}')`,
      [fuel, randomUUID(), iso(240000), iso(-360000)],
    );
    assert.deepEqual(await recommended(fuel), ["demo-1"]);
  }
  await submit("atan", {
    ...sale(),
    status: "CLOSED",
    public_access: false,
    observed_at: iso(125000),
  }).expect(201);
  for (const fuel of fuels) {
    const item = await status("demo-1", fuel);
    assert.equal(item.status, "STALE");
    assert.equal(item.valid_until, null);
    assert.equal(await direct(fuel), 0);
    assert.deepEqual(await recommended(fuel), []);
  }
});
