import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { distance, type Catalog } from "../packages/contracts/index.ts";

const catalog: Catalog[] = JSON.parse(await readFile("data/ru.json", "utf8"));
const stations = catalog.flatMap((c) => c.stations);

test("Russian territorial catalog retains traceable OSM IDs, addresses and no inferred stock", () => {
  assert.equal(new Set(catalog.map((c) => c.id)).size, catalog.length);
  assert.equal(new Set(stations.map((s) => s.id)).size, stations.length);
  assert.ok(
    catalog.some(
      (c) => c.region === "Московская область" && c.name === "Химки",
    ),
  );
  assert.ok(
    catalog.filter((c) => c.region === "Республика Татарстан").length >= 2,
  );
  for (const city of catalog) {
    assert.ok(city.stations.length);
    assert.equal(city.country, "Россия");
    assert.match(city.source, /OpenStreetMap.+ODbL/);
    assert.match(city.date, /^\d{4}-\d{2}-\d{2}$/);
    for (const station of city.stations) {
      assert.match(station.id, /^ru-osm-(node|way|relation)-\d+$/);
      assert.ok(station.name.trim() && station.address.trim());
      assert.equal("status" in station, false);
      assert.equal("entrance" in station, false);
      if (station.phone) assert.match(station.phone, /^\+7\d{10}$/);
      assert.ok(distance(city.center, station.point) < 90, station.id);
    }
  }
});

test("Longitude before latitude in reviewed cities and sample OSM object", () => {
  const moscow = catalog.find((c) => c.id === "ru-moscow")!;
  assert.ok(distance(moscow.center, [37.62, 55.75]) < 1);
  assert.ok(
    distance(catalog.find((c) => c.id === "ru-spb")!.center, [30.316, 59.939]) <
      1,
  );
  assert.ok(
    distance(
      catalog.find((c) => c.id === "ru-kazan")!.center,
      [49.11, 55.795],
    ) < 1,
  );
  const station = moscow.stations.find((s) => s.id === "ru-osm-node-40901233");
  assert.ok(station);
  assert.ok(distance(station.point, [37.5036492, 55.8363662]) < 0.05);
});

test("Importer isolates private objects and refuses duplicate, future or dislocated data", async () => {
  const importer = new URL("../scripts/import-ru.mjs", import.meta.url);
  const { convert, regions } = await import(importer.href);
  const area = (relations: Record<number, string>, lon: number, lat: number) =>
    Object.keys(relations)
      .map(Number)
      .map((id) => ({
        id,
        center: [lon, lat],
        timestamp: "2025-01-01T00:00:00Z",
        name: "Тест",
        border_review: [],
        stations: [
          { ref: "way-" + id, point: [lon, lat], tags: { amenity: "fuel" } },
        ],
      }));
  const input = {
    MOS: area(regions.MOS, 37.62, 55.75),
    SPE: area(regions.SPE, 30.31, 59.93),
    TA: area(regions.TA, 49.11, 55.79),
  };
  const station = input.MOS[0].stations[0];
  const near = { ...station, ref: "node-1", point: [37.6201, 55.75] };
  const changes = {
    ...input.MOS[0],
    stations: [
      station,
      near,
      { ...near, ref: "node-2", tags: { amenity: "fuel", access: "private" } },
    ],
  };
  const convertMoscow = () =>
    convert({ ...input, MOS: [changes, ...input.MOS.slice(1)] });
  const result = convertMoscow();
  assert.equal(result.review.excluded.length, 1);
  assert.equal(result.review.possible_duplicates.length, 1);
  assert.equal(result.catalog[0].stations.length, 2);
  assert.match(result.catalog[0].stations[0].address, /^Координаты/);
  changes.stations.push(station);
  assert.throws(convertMoscow, /Repeated OSM object/);
  changes.stations.pop();
  near.point.reverse();
  assert.throws(convertMoscow, /Invalid station/);
  near.point.reverse();
  changes.timestamp = "2999-01-01T00:00:00Z";
  assert.throws(convertMoscow, /Invalid OSM date/);
});
