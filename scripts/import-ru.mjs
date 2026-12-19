import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { distance } from "../packages/contracts/index.ts";

// Administrative relation IDs survive name and transliteration changes.
export const regions = {
  MOS: {
    102269: "moscow",
    173406: "mytishchi",
    181189: "podolsk",
    181345: "krasnogorsk",
    184002: "lyubertsy",
    184106: "reutov",
    184108: "balashikha",
    184745: "dubna",
    189473: "zhukovsky",
    974560: "fryazino",
    1703082: "dolgoprudny",
    1703090: "korolyov",
    1703091: "lobnya",
    1703094: "khimki",
    1703097: "elektrostal",
  },
  SPE: { 337422: "spb" },
  TA: {
    367666: "kazan",
    367728: "naberezhnye-chelny",
    1716721: "yelabuga",
    1749490: "zelenodolsk",
    3314466: "nizhnekamsk",
    3398094: "almetyevsk",
  },
};
const fuels = [
  ["ai92", "АИ-92"],
  ["ai95", "АИ-95"],
  ["ai98", "АИ-98"],
  ["ai100", "АИ-100"],
  ["diesel", "ДТ"],
  ["gas", "Газ (СУГ)"],
].map(([id, name]) => ({ id, name }));

function regionName(code, id) {
  if (code === "MOS") return id === 102269 ? "Москва" : "Московская область";
  if (code === "SPE") return "Санкт-Петербург";
  return "Республика Татарстан";
}

function exclusion(tags) {
  if (tags.amenity !== "fuel") return "wrong-kind";
  if (
    ["access", "vehicle", "motor_vehicle", "motorcar"].some(
      (key) =>
        tags[key] &&
        !["yes", "customers", "permissive", "public"].includes(tags[key]),
    )
  )
    return "restricted";
  if (
    [
      "closed",
      "abandoned",
      "construction",
      "disused",
      "demolished",
      "removed",
      "proposed",
    ].some(
      (key) =>
        tags[key + ":amenity"] === "fuel" ||
        ["yes", "fuel"].includes(tags[key]),
    )
  )
    return "inactive";
  if (
    tags["seamark:type"] ||
    /^ПЗС\s/i.test(tags.ref) ||
    /для яхт|газонаполнительный пункт/i.test(tags.name)
  )
    return "non-road";
  return null;
}

function address(item) {
  const { tags, nearby, point } = item;
  if (tags["addr:full"]) return tags["addr:full"];
  const street = tags["addr:street"] || tags["addr:place"];
  if (street)
    return [street, tags["addr:housenumber"]].filter(Boolean).join(", ");
  if (nearby) return "Ориентир · " + nearby;
  return "Координаты · " + point[1].toFixed(5) + ", " + point[0].toFixed(5);
}

function stationName(tags) {
  const name =
    tags["name:ru"] ||
    tags.name ||
    tags["brand:ru"] ||
    tags.brand ||
    tags.operator ||
    "АЗС";
  const ref = tags.ref?.trim();
  if (ref && /^[\dА-ЯA-Z-]{1,10}$/i.test(ref) && !name.includes(ref))
    return name + " №" + ref;
  return name;
}

function pointInRegion(point, code) {
  const bounds = {
    MOS: [35, 54, 40, 57],
    SPE: [29, 59, 31, 61],
    TA: [47, 53, 55, 57],
  }[code];
  return (
    Array.isArray(point) &&
    point.length === 2 &&
    point.every(
      (v, i) => Number.isFinite(v) && v >= bounds[i] && v <= bounds[i + 2],
    )
  );
}

export function convert(input) {
  const seen = new Set();
  const catalog = [];
  const review = { excluded: [], possible_duplicates: [], border: [] };
  for (const [code, relations] of Object.entries(regions)) {
    for (const [relation, slug] of Object.entries(relations)) {
      const city = input[code].find((item) => item.id === Number(relation));
      if (!city || !pointInRegion(city.center, code))
        throw new Error("Missing or invalid OSM region " + relation);
      const timestamp = Date.parse(city.timestamp);
      if (!Number.isFinite(timestamp) || timestamp > Date.now())
        throw new Error("Invalid OSM date " + city.timestamp);
      const stations = [];
      const name = city.name.replace(
        /^(городской округ|городское поселение) /,
        "",
      );
      const region = regionName(code, city.id);
      for (const ref of city.border_review)
        review.border.push({ city: name, ref });
      for (const item of city.stations) {
        if (
          !/^(node|way|relation)-[1-9]\d*$/.test(item.ref) ||
          !pointInRegion(item.point, code)
        )
          throw new Error("Invalid station " + item.ref);
        const id = "ru-osm-" + item.ref;
        if (seen.has(id)) throw new Error("Repeated OSM object " + id);
        seen.add(id);
        const reason = exclusion(item.tags);
        if (reason) {
          review.excluded.push({ id, reason });
          continue;
        }
        const station = {
          id,
          name: stationName(item.tags),
          address: address(item),
          point: item.point,
        };
        const phone = (
          item.tags["contact:phone"] ||
          item.tags.phone ||
          ""
        ).replace(/[\s()-]/g, "");
        if (/^\+7\d{10}$/.test(phone)) station.phone = phone;
        for (const other of stations) {
          const meters = distance(other.point, station.point) * 1000;
          if (meters > 60) continue;
          const sameName =
            other.name.localeCompare(station.name, "ru", {
              sensitivity: "base",
              ignorePunctuation: true,
            }) === 0;
          const sameAddress =
            station.address === other.address &&
            !station.address.startsWith("Ориентир");
          if (meters < 20 || sameName || sameAddress) {
            review.possible_duplicates.push({
              id,
              near: other.id,
              meters: Math.round(meters),
              sameName,
              sameAddress,
            });
          }
        }
        stations.push(station);
      }
      if (!stations.length) throw new Error("Empty city " + name);
      catalog.push({
        id: "ru-" + slug,
        country: "Россия",
        region,
        name,
        center: city.center,
        timezone: "Europe/Moscow",
        currency: "RUB",
        date: new Date(timestamp).toISOString().slice(0, 10),
        source: "© OpenStreetMap contributors · ODbL 1.0",
        fuels,
        stations,
      });
    }
  }
  return { catalog, review };
}

export async function publish({ catalog, review }) {
  await mkdir(".cache", { recursive: true });
  const target = "data/ru.json";
  const previous = await readFile(target, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "[]";
  });
  const newIds = new Set(catalog.flatMap((c) => c.stations.map((s) => s.id)));
  const previousCities = JSON.parse(previous);
  review.removed = previousCities.flatMap((c) =>
    c.stations.filter((s) => !newIds.has(s.id)).map((s) => s.id),
  );
  await writeFile(".cache/ru-review.json", JSON.stringify(review, null, 2));
  for (const city of previousCities) {
    const next = catalog.find((c) => c.id === city.id);
    if (
      !next ||
      next.date < city.date ||
      next.stations.length < city.stations.length * 0.9
    ) {
      throw new Error(
        "Coverage regression or older snapshot in " +
          city.name +
          ". Check .cache/ru-review.json",
      );
    }
  }
  const temp = target + "." + process.pid + ".tmp";
  await writeFile(temp, JSON.stringify(catalog, null, 2) + "\n");
  await rename(temp, target);
  console.log(
    catalog.length,
    "cities,",
    newIds.size,
    "stations,",
    review.excluded.length,
    "excluded,",
    review.possible_duplicates.length,
    "for review",
  );
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      python: { type: "string", default: "python" },
      directory: { type: "string", default: ".cache" },
      border: { type: "string", default: "0" },
    },
  });
  if (!/^\d{1,4}$/.test(values.border))
    throw new Error("Expected border in meters (0–9999)");
  const input = {};
  for (const [code, relations] of Object.entries(regions)) {
    const path = resolve(values.directory, "RU-" + code + ".osm.pbf");
    const output = execFileSync(
      values.python,
      [
        "scripts/extract-ru.py",
        path,
        ...Object.keys(relations),
        "--border",
        values.border,
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    input[code] = JSON.parse(output);
  }
  await publish(convert(input));
}
