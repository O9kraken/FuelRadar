import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import request from "supertest";
import {
  catalogs,
  connect,
  getCities,
  migrate,
  type Db,
} from "../apps/api/db.ts";
import { server } from "../apps/api/server.ts";
import { ttl } from "../apps/api/evidence.ts";

const settings = {
  OPERATOR_TOKEN: randomUUID(),
  ADMIN_TOKEN: randomUUID(),
  PARTNER_SECRET: randomUUID(),
  OPERATOR_STATIONS: "demo-1",
  PARTNER_STATIONS: "demo-2",
};
const admin = "Bearer " + settings.ADMIN_TOKEN;
const operator = "Bearer " + settings.OPERATOR_TOKEN;
const base = "/api/v1/";
let db: Db;
let app: ReturnType<typeof server>;
before(async () => {
  Object.assign(process.env, settings);
  db = await connect();
  const data = await catalogs(true);
  await migrate(db, data);
  await migrate(db, data);
  await assert.rejects(getCities(db, false), /mismatch/);
  const cities = await getCities(db, true);
  app = server(db, cities, true);
});
after(async () => {
  await db?.close();
});
const read = (path: string) => request(app).get(base + path);
test("Preview catalog ignores platform parameters and validates filters", async () => {
  const old = process.env.VERCEL;
  const cities = await getCities(db, true);
  let preview: ReturnType<typeof server>;
  try {
    process.env.VERCEL = "1";
    preview = server(db, cities, true);
  } finally {
    if (old === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = old;
  }
  const query = { city: cities[0].id, fuel: "ai95", _route: "api/v1/stations" };
  await read("stations").query(query).expect(400);
  const res = await request(preview)
    .get(base + "stations")
    .query({ ...query, limit: 1 })
    .expect(200);
  assert.equal(res.body.items.length, 1);
  assert.ok(!res.text.includes("_route"));
  await request(preview)
    .get(base + "coverage")
    .query(query)
    .expect(200);
  await request(preview)
    .get(base + "stations")
    .query({ ...query, limit: 0 })
    .expect(400);
  await request(preview)
    .get(base + "stations")
    .query({ ...query, fuel: ["ai95", "ai92"] })
    .expect(400);
});
const write = (path: string) => request(app).post(base + path);
const adminView = () =>
  read("admin/overview").set("Authorization", admin).expect(200);
const operatorView = () =>
  read("operator/stations").set("Authorization", operator).expect(200);
async function status(id: string, fuel = "ai95") {
  const response = await read("stations/" + id + "/status")
    .query({ fuel })
    .expect(200);
  return response.body;
}
const manual = { station_id: "demo-1", fuel_id: "ai95", status: "AVAILABLE" };
const postStatus = (body: object) =>
  write("operator/status").set("Authorization", operator).send(body);
function event() {
  return {
    ...manual,
    station_id: "demo-2",
    event_id: randomUUID(),
    observed_at: new Date().toISOString(),
    sale_enabled: true,
    equipment_ready: true,
    public_access: true,
    sellable_stock: true,
    schema_version: 1,
  };
}
function hook(
  body: object,
  stamp = String(Math.floor(Date.now() / 1000)),
  secret = settings.PARTNER_SECRET,
) {
  const raw = JSON.stringify(body);
  const signature = createHmac("sha256", secret)
    .update(stamp + "." + raw)
    .digest("hex");
  return write("ingest/partner")
    .type("json")
    .set("X-Timestamp", stamp)
    .set("X-Signature", signature)
    .send(raw);
}

test("Operator and admin views require independent credentials. Sensitive responses bypass caches", async () => {
  await read("admin/overview").expect(401);
  await read("operator/stations").set("Authorization", admin).expect(401);
  await read("admin/overview").set("Authorization", operator).expect(401);
  const view = await operatorView();
  assert.match(view.headers["cache-control"], /no-store/);
  assert.deepEqual(
    view.body.items.map((s: { metadata: { id: string } }) => s.metadata.id),
    ["demo-1"],
  );
  assert.equal(view.body.ttl, ttl.operator);
  assert.equal(view.body.reports, undefined);
  assert.deepEqual(
    (await adminView()).body.sources.map((s: { id: string }) => s.id).sort(),
    ["api", "atan", "driver", "operator", "tes"],
  );
});

test("Partner secrets can never double as office credentials", async () => {
  try {
    process.env.ATAN_PARTNER_SECRET = settings.ADMIN_TOKEN;
    process.env.TES_PARTNER_SECRET = settings.OPERATOR_TOKEN;
    await read("admin/overview").set("Authorization", admin).expect(401);
    await read("operator/stations").set("Authorization", operator).expect(401);
  } finally {
    delete process.env.ATAN_PARTNER_SECRET;
    delete process.env.TES_PARTNER_SECRET;
  }
});

test("Station permission, strict schema and cross-site checks run before recording operator evidence", async () => {
  await postStatus({ ...manual, station_id: "demo-2" }).expect(403);
  await postStatus({ ...manual, fuel_id: "unmapped" }).expect(400);
  await postStatus({ ...manual, source: "api" }).expect(400);
  await write("operator/status")
    .set("Authorization", operator)
    .set("Sec-Fetch-Site", "cross-site")
    .send(manual)
    .expect(403);
  assert.equal((await status("demo-1")).status, "UNKNOWN");
  assert.equal((await status("demo-2")).status, "UNKNOWN");
});

test("Operator update has finite TTL, price, queue, per-product isolation, history and audit trail", async () => {
  const saved = await postStatus({
    ...manual,
    price_minor: 6480,
    queue_minutes: 6,
  }).expect(201);
  const current = await status("demo-1");
  assert.equal(current.status, "AVAILABLE");
  assert.equal(current.valid_until, saved.body.valid_until);
  assert.equal(
    Date.parse(current.valid_until) - Date.parse(current.observed_at),
    ttl.operator,
  );
  assert.equal(current.price.minor, 6480);
  assert.equal(current.queue.minutes, 6);
  assert.equal((await status("demo-1", "diesel")).status, "UNKNOWN");
  await postStatus({
    ...manual,
    fuel_id: "diesel",
    restrictions: { max_liters: 10 },
  }).expect(201);
  assert.equal((await status("demo-1", "diesel")).status, "SALE_SUSPENDED");
  await postStatus({ ...manual, status: "SALE_SUSPENDED" }).expect(201);
  assert.equal((await status("demo-1")).status, "SALE_SUSPENDED");
  const history = (await operatorView()).body.history;
  assert.equal(history[0].body.status, "SALE_SUSPENDED");
  assert.equal((await adminView()).body.audit[0].actor, "operator");
});

test("Partner signature, timestamp bounds, schema and station mapping gate ingestion", async () => {
  await hook(event(), undefined, randomUUID()).expect(401);
  await hook(event(), String(Math.floor(Date.now() / 1000) - 300)).expect(401);
  await hook({ ...event(), observed_at: undefined }).expect(400);
  await hook({
    ...event(),
    observed_at: new Date(Date.now() + 60000).toISOString(),
  }).expect(422);
  await hook({
    ...event(),
    observed_at: new Date(Date.now() - ttl.api - 1).toISOString(),
  }).expect(422);
  await hook({ ...event(), station_id: "demo-1" }).expect(403);
  assert.equal((await adminView()).body.quarantine[0].reason, "UNMAPPED");
  assert.equal((await status("demo-2")).status, "UNKNOWN");
});

test("Concurrent partner retries write once, preserve observation time and cannot override a newer stop", async () => {
  const first = event();
  const replies = await Promise.all([hook(first), hook(first)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201]);
  const current = await status("demo-2");
  assert.equal(current.observed_at, first.observed_at);
  assert.equal(current.status, "AVAILABLE");
  assert.equal(
    Date.parse(current.valid_until) - Date.parse(current.observed_at),
    ttl.api,
  );
  await hook({ ...event(), equipment_ready: false }).expect(201);
  await hook({
    ...event(),
    observed_at: new Date(Date.now() - 60000).toISOString(),
  }).expect(201);
  assert.equal((await status("demo-2")).status, "SALE_SUSPENDED");
  const counts = (await adminView()).body.sources;
  assert.equal(counts.find((s: { id: string }) => s.id === "api").events, 3);
});

test("Driver report can be moderated with a reason, then withdrawn only by its author", async () => {
  const report = {
    station_id: "demo-3",
    fuel_id: "ai95",
    outcome: "empty",
    guest: randomUUID(),
    event: randomUUID(),
  };
  await write("reports").send(report).expect(201);
  await write("reports").send(report).expect(200);
  await write("reports")
    .send({ ...report, event: randomUUID() })
    .expect(429);
  assert.equal((await status("demo-3")).status, "UNKNOWN");
  const review = (await adminView()).body.reports[0];
  assert.equal(review.decision, "review");
  assert.equal(review.guest, undefined);
  const decision = {
    id: review.id,
    decision: "accepted",
    reason: "Проверено дежурным",
  };
  await write("admin/reports")
    .set("Authorization", admin)
    .send({ ...decision, reason: "" })
    .expect(400);
  await write("admin/reports")
    .set("Authorization", admin)
    .send(decision)
    .expect(200);
  const retry = await write("reports").send(report).expect(200);
  assert.deepEqual(retry.body, { created: false, decision: "accepted" });
  assert.equal((await status("demo-3")).status, "CONFLICTING");
  await write("reports/withdraw")
    .send({ guest: randomUUID(), event: report.event })
    .expect(404);
  await write("reports/withdraw")
    .send({ guest: report.guest, event: report.event })
    .expect(200);
  await write("reports").send(report).expect(409);
  await write("admin/reports")
    .set("Authorization", admin)
    .send(decision)
    .expect(404);
  assert.equal((await status("demo-3")).status, "UNKNOWN");
});

test("Driver retries deduplicate only the same author, observation, product and outcome", async () => {
  const isolated = server(db, await getCities(db, true), true);
  const report = {
    station_id: "demo-4",
    fuel_id: "ai95",
    outcome: "success",
    guest: randomUUID(),
    event: randomUUID(),
    observed_at: new Date(Date.now() - 10000).toISOString(),
  };
  const submit = (body: object) =>
    request(isolated)
      .post(base + "reports")
      .send(body);
  const replies = await Promise.all([submit(report), submit(report)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201]);
  for (const change of [
    { outcome: "empty" },
    { guest: randomUUID() },
    { station_id: "demo-5" },
    { fuel_id: "diesel" },
    { observed_at: new Date(Date.now() - 20000).toISOString() },
  ]) {
    const response = await submit({ ...report, ...change }).expect(409);
    assert.equal(response.body.code, "EVENT_CONFLICT");
  }
  const saved = await status("demo-4");
  assert.equal(saved.status, "RECENTLY_REPORTED");
  assert.equal(saved.observed_at, report.observed_at);
  assert.equal((await status("demo-4", "diesel")).status, "UNKNOWN");
});

test("Disabled driver source rejects new reports and observations before its reset", async () => {
  const report = {
    station_id: "demo-5",
    fuel_id: "ai95",
    outcome: "success",
    guest: randomUUID(),
    event: randomUUID(),
  };
  const change = (enabled: boolean) =>
    write("admin/sources")
      .set("Authorization", admin)
      .send({ source: "driver", enabled, reason: "Проверка канала" });
  await change(false).expect(200);
  const offline = await write("reports").send(report).expect(409);
  assert.equal(offline.body.code, "SOURCE_DISABLED");
  await change(true).expect(200);
  await write("reports")
    .send({
      ...report,
      observed_at: new Date(Date.now() - 60000).toISOString(),
    })
    .expect(409);
  assert.equal((await status("demo-5")).status, "UNKNOWN");
  await write("reports").send(report).expect(201);
  assert.equal((await status("demo-5")).status, "RECENTLY_REPORTED");
});

test("Pending refusals remain visible ahead of newer accepted reports and history paginates", async () => {
  await db.query(`INSERT INTO evidence(station,fuel,source,event,kind,observed,received,expires,body,decision)
   SELECT 'demo-6','ai95','driver','history-'||n,'driver',now(),now()-(105-n)*interval '1 second',
    now()+interval '5 minutes',
    CASE WHEN n<=2 THEN '{"outcome":"empty"}' ELSE '{"outcome":"success"}' END::jsonb,
    CASE WHEN n<=2 THEN 'review' ELSE 'accepted' END FROM generate_series(1,105) n`);
  const first = (await adminView()).body.reports;
  assert.equal(first.length, 100);
  assert.equal(first[0].decision, "review");
  assert.equal(first[1].decision, "review");
  assert.ok(BigInt(first[0].id) < BigInt(first[1].id));
  const second = await read("admin/overview")
    .set("Authorization", admin)
    .query({ reports_offset: 100 })
    .expect(200);
  assert.ok(second.body.reports.length >= 5);
  const pages = first.concat(second.body.reports);
  assert.equal(
    new Set(pages.map((r: { id: string }) => r.id)).size,
    pages.length,
  );
  await read("admin/overview")
    .set("Authorization", admin)
    .query({ reports_offset: -1 })
    .expect(400);
});

test("Disabling a source invalidates its evidence and re-enabling requires a new observation", async () => {
  const change = (enabled: boolean) =>
    write("admin/sources")
      .set("Authorization", admin)
      .send({ source: "api", enabled, reason: "Сверка с партнёром" });
  await hook({ ...event(), fuel_id: "diesel" }).expect(201);
  assert.equal((await status("demo-2", "diesel")).status, "AVAILABLE");
  await change(false).expect(200);
  assert.equal((await status("demo-2", "diesel")).status, "STALE");
  await hook({ ...event(), fuel_id: "diesel" }).expect(409);
  await change(true).expect(200);
  assert.equal((await status("demo-2", "diesel")).status, "STALE");
  assert.equal((await adminView()).body.audit[0].action, "enable");
});

test("A station closure covers every local product for both operator and partner events", async () => {
  await postStatus({ ...manual, fuel_id: "ai98" }).expect(201);
  assert.equal((await status("demo-1", "ai98")).status, "AVAILABLE");
  await postStatus({ ...manual, status: "CLOSED" }).expect(201);
  const closure = { ...event(), status: "CLOSED", public_access: false };
  await hook(closure).expect(201);
  await hook(closure).expect(200);
  for (const fuel of ["ai92", "ai95", "ai98", "diesel"]) {
    assert.equal((await status("demo-1", fuel)).status, "CLOSED");
    assert.equal((await status("demo-2", fuel)).status, "CLOSED");
  }
});

test("A signed replay with a changed payload revokes prior confirmations", async () => {
  const reset = () =>
    write("admin/sources")
      .set("Authorization", admin)
      .send({ source: "api", enabled: true, reason: "Reset test data" })
      .expect(200);
  await reset();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const sale = event();
  await hook(sale).expect(201);
  await hook(sale).expect(200);
  assert.equal((await status("demo-2")).status, "AVAILABLE");
  const reply = await hook({ ...sale, equipment_ready: false }).expect(409);
  assert.equal(reply.body.code, "EVENT_CONFLICT");
  assert.notEqual((await status("demo-2")).status, "AVAILABLE");
  assert.equal((await adminView()).body.quarantine[0].reason, "EVENT_CONFLICT");
  await hook(event()).expect(409);
  await reset();
  assert.notEqual((await status("demo-2")).status, "AVAILABLE");
});
