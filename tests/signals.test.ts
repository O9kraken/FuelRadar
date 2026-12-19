import test from "node:test";
import assert from "node:assert/strict";
import { cityFeed, matchSignals } from "../apps/api/signals.ts";
import type { Db } from "../apps/api/db.ts";
import type { Station, City } from "../packages/contracts/index.ts";
const now = Date.parse("2026-12-19T13:00:00Z");
const base: Station = {
  id: "ru-test",
  name: "ТЭС",
  address: "Тестовая 1",
  point: [33.55, 44.55],
};
const grade = {
  code: "ai95",
  available: true,
  source_type: "parser",
  last_report_at: "2026-12-19T12:00:00Z",
  expires_in_seconds: 90,
};
const row = {
  id: 24,
  name: "TES",
  address: base.address,
  lon: base.point[0],
  lat: base.point[1],
  fuels: { ai95: grade },
  prices: { ai92: 55 },
  situation: "available",
};
const page = { count: 1, truncated: false, stations: [row] };
test("Past per-grade observations never become a station or operator verdict", () => {
  const notes = matchSignals([base], page, now);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].fuel_id, "ai95");
  assert.equal("status" in notes[0], false);
  assert.equal(Date.parse(notes[0].expires_at), now + 90000);
  for (const edit of [
    { code: "dt" },
    { expires_in_seconds: 0 },
    { last_report_at: "2026-12-19T13:01:00Z" },
    { last_report_at: "2026-12-19T07:00:00Z" },
    { available: "1" },
    { source_type: "unsourced" },
  ]) {
    assert.deepEqual(
      matchSignals(
        [base],
        {
          ...page,
          stations: [{ ...row, fuels: { ai95: { ...grade, ...edit } } }],
        },
        now,
      ),
      [],
    );
  }
  assert.equal(
    matchSignals(
      [base],
      {
        ...page,
        stations: [{ ...row, fuels: { ai95: { ...grade, available: false } } }],
      },
      now,
    )[0].reported,
    false,
  );
});
test("No assignment when station identity is ambiguous, feed is cut or brand changed", () => {
  assert.deepEqual(
    matchSignals([base, { ...base, id: "other" }], page, now),
    [],
  );
  assert.deepEqual(matchSignals([{ ...base, name: "ATAN" }], page, now), []);
  assert.deepEqual(
    matchSignals([{ ...base, point: [33.5, 44.55] }], page, now),
    [],
  );
  assert.deepEqual(
    matchSignals(
      [base],
      { ...page, count: 2, stations: [row, { ...row, id: 25 }] },
      now,
    ),
    [],
  );
  assert.throws(() => matchSignals([base], { ...page, truncated: true }, now));
});
test("One city fetch for all grades, no GPS or secrets, respect 429", async () => {
  const city = { id: "test", country: "Россия" } as City;
  const db = { query: async () => [{ metadata: base }] } as unknown as Db;
  let calls = 0;
  const ask = cityFeed(db, async (url, init) => {
    calls++;
    assert.equal(
      url,
      "https://gde-benzin.ru/api/stations?bbox=44.54950,33.54950,44.55050,33.55050",
    );
    assert.deepEqual(init?.headers, { Accept: "application/json" });
    return Response.json(page);
  });
  await Promise.all([ask(city, "ai92"), ask(city, "diesel"), ask(city, "gas")]);
  assert.equal(calls, 1);
  const stop = cityFeed(db, async () => {
    calls++;
    return new Response(null, { status: 429 });
  });
  await assert.rejects(stop(city, "ai95"));
  await assert.rejects(stop({ ...city, id: "second" }, "ai95"));
  assert.equal(calls, 2);
});
