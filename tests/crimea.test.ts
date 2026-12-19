import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { distance, type Catalog } from "../packages/contracts/index.ts";

const catalog: Catalog[] = JSON.parse(
  await readFile("data/crimea.json", "utf8"),
);
const all = catalog.flatMap((city) => city.stations);
test("The two regions are selectable and the place names distinguish homonyms", () => {
  assert.deepEqual(
    new Set(catalog.map((c) => c.region)),
    new Set(["Крым", "Севастополь"]),
  );
  assert.equal(new Set(catalog.map((c) => c.name)).size, catalog.length);
  assert.equal(new Set(catalog.map((c) => c.id)).size, catalog.length);
  const sev = catalog.find((c) => c.id === "ru-sevastopol")!;
  const sim = catalog.find((c) => c.id === "ru-simferopol")!;
  assert.equal(sev.region, "Севастополь");
  assert.equal(sim.region, "Крым");
  assert.ok(distance(sev.center, [33.522, 44.605]) < 0.5);
  assert.ok(distance(sim.center, [34.102, 44.952]) < 0.5);
  assert.ok(sev.stations.some((s) => s.id === "ru-osm-node-307532168"));
  assert.ok(sim.stations.some((s) => s.id === "ru-osm-node-852775139"));
});

test("Crimea and Sevastopol are traceable OSM locations without sale evidence or guessed entrances", () => {
  assert.equal(new Set(all.map((s) => s.id)).size, all.length);
  for (const city of catalog) {
    assert.ok(city.stations.length);
    assert.match(city.source, /OpenStreetMap contributors.*ODbL/);
    assert.ok(Date.parse(city.date) <= Date.now());
    for (const station of city.stations) {
      assert.match(station.id, /^ru-osm-(node|way|relation)-[1-9]\d*$/);
      assert.ok(station.name && station.address);
      assert.ok(distance(station.point, city.center) < 65);
      assert.ok(station.point[0] > 32 && station.point[0] < 37);
      assert.ok(station.point[1] > 44 && station.point[1] < 46.5);
      assert.ok(
        Object.keys(station).every((k) =>
          ["id", "name", "address", "point", "phone"].includes(k),
        ),
      );
      if (station.phone) assert.match(station.phone, /^\+7\d{10}$/);
    }
  }
});

test("OSM conversion rejects invalid geography, IDs and age, excludes closed, private or uncertain sites", async () => {
  const { convert, relations } = await import(
    new URL("../scripts/import-crimea.mjs", import.meta.url).href
  );
  const row = (id: number) => ({
    id,
    name: "Тест",
    center: [34.1, 44.95],
    timestamp: "2025-01-01T00:00:00Z",
    border_review: [],
    stations: [
      {
        ref: "way-" + id,
        point: [34.1, 44.95],
        tags: { amenity: "fuel" } as Record<string, string>,
      },
    ],
  });
  const input = relations.map(row) as ReturnType<typeof row>[];
  const site = input[0].stations[0];
  const exclusions: Record<string, string>[] = [
    { name: "Заправка газовых баллонов" },
    { access: "private" },
    { opening_hours: "off" },
    { name: "(не работает)" },
    { abandoned: "yes" },
    { fixme: "Possible fuel station" },
  ];
  exclusions.forEach((tags, i) =>
    input[0].stations.push({
      ...site,
      ref: "node-" + (i + 1),
      tags: { ...site.tags, ...tags },
    }),
  );
  const result = convert(input);
  assert.equal(result.review.excluded.length, exclusions.length);
  assert.equal(result.catalog[0].stations.length, 1);
  assert.throws(() => convert(input.slice(1)), /Incomplete/);
  const duplicate = { ...site };
  input[1].stations.push(duplicate);
  assert.throws(() => convert(input), /repeated OSM item/);
  input[1].stations.pop();
  site.point.reverse();
  assert.throws(() => convert(input), /Invalid or repeated OSM item/);
  site.point.reverse();
  input[0].timestamp = "2999-01-01T00:00:00Z";
  assert.throws(() => convert(input), /Invalid snapshot date/);
});
