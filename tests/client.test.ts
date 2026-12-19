import test from "node:test";
import assert from "node:assert/strict";
import type { Place } from "../packages/contracts/index.ts";
import {
  hasDirectStatus,
  safePlace,
  stationPollDelay,
} from "../apps/web/data.ts";
import { resolve, ttl } from "../apps/api/evidence.ts";

test("Client rejects untrusted, impossible and mismatched confirmations and expires at the boundary", () => {
  const now = Date.now();
  const base: Place = {
    id: "a",
    name: "A",
    address: "B",
    point: [1, 2],
    ...resolve(
      "a",
      "ai95",
      [
        {
          station: "a",
          fuel: "ai95",
          event: "x",
          source: "api",
          observed: new Date(now),
          expires: new Date(now + ttl.api),
          body: { status: "AVAILABLE" },
        },
      ],
      "RUB",
      now,
    ),
  };
  assert.equal(safePlace(base, now).status, "AVAILABLE");
  for (const network of ["atan", "tes"] as const) {
    const item = { ...base, source_network: network };
    assert.equal(hasDirectStatus(safePlace(item, now)), true);
    assert.equal(
      hasDirectStatus(safePlace({ ...item, status: "CLOSED" }, now)),
      true,
    );
    assert.equal(hasDirectStatus(safePlace(item, now + ttl.api)), false);
    const mismatch = safePlace({ ...item, source_kind: "operator" }, now);
    assert.equal(mismatch.status, "UNKNOWN");
    assert.equal(mismatch.source_network, null);
    assert.equal(hasDirectStatus(mismatch), false);
  }
  const expired = safePlace(base, now + ttl.api);
  assert.equal(expired.status, "STALE");
  assert.notEqual(expired.version, base.version);
  const overrides: Partial<Place>[] = [
    { source_kind: "driver" },
    { source_kind: null },
    { observed_at: null },
    { observed_at: new Date(now + 1).toISOString() },
    { id: "b" },
    { fuel_id: "unspecified" },
    { restrictions: { corporate_only: true } },
    { valid_until: new Date(now + ttl.api + 5).toISOString() },
  ];
  for (const override of overrides)
    assert.equal(safePlace({ ...base, ...override }, now).status, "UNKNOWN");
});

test("Only a fresh direct verdict without a live stream accelerates polling", () => {
  assert.equal(stationPollDelay(true, false, 0), 10000);
  assert.equal(stationPollDelay(true, false, 0.999), 13996);
  assert.equal(stationPollDelay(false, false, 0), 25000);
  assert.equal(stationPollDelay(true, true, 0.5), 27000);
  assert.equal(stationPollDelay(false, true, 0.75), 28000);
});
