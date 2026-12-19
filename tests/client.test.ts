import test from "node:test";
import assert from "node:assert/strict";
import type { Place } from "../packages/contracts/index.ts";
import { safePlace } from "../apps/web/data.ts";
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
