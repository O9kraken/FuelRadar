import { z } from "zod";
import {
  distance,
  type City,
  type Station,
  type FuelNote,
} from "../../packages/contracts/index.ts";
import type { Db } from "./db.ts";

const grades = new Map(
  Object.entries({
    ai92: "ai92",
    ai95: "ai95",
    ai98: "ai98",
    ai100: "ai100",
    diesel: "dt",
  }),
);
const row = z.object({
  id: z.int().positive(),
  name: z.string().max(200),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  address: z.string().nullish(),
  fuels: z.record(z.string(), z.unknown()),
});
const response = z.object({
  count: z.int().min(0).max(3000),
  truncated: z.literal(false),
  stations: z.array(z.unknown()).max(3000),
});
const observation = z.object({
  code: z.string(),
  available: z.boolean(),
  last_report_at: z.iso.datetime({ offset: true }),
  expires_in_seconds: z.number().positive(),
  source_type: z.enum(["user", "parser", "mixed", "users"]),
});
function brand(s: string) {
  return s
    .toLowerCase()
    .replace(/№\s*\d+/g, "")
    .replace(/[^a-zа-яё0-9]/g, "")
    .replace(/^атан/, "atan")
    .replace(/^тэс/, "tes");
}
const street = (s: string) =>
  s
    .toLowerCase()
    .replace(/^ориентир · /, "")
    .replace(/[^a-zа-яё0-9]/g, "");
export function matchSignals(
  local: Station[],
  body: unknown,
  now: number,
): FuelNote[] {
  const page = response.parse(body);
  if (page.count !== page.stations.length) throw Error("Incomplete feed");
  const matches = new Map<string, FuelNote[]>();
  const seen = new Set<number>();
  for (const raw of page.stations) {
    const parsed = row.safeParse(raw);
    if (!parsed.success) continue;
    const s = parsed.data;
    if (seen.has(s.id)) throw Error("Duplicate station");
    seen.add(s.id);
    const candidates = local.filter(
      (x) => distance(x.point, [s.lon, s.lat]) <= 0.035,
    );
    if (candidates.length !== 1) continue;
    const station = candidates[0];
    const label = brand(s.name);
    if (!label || brand(station.name) !== label) continue;
    const gap = distance(station.point, [s.lon, s.lat]);
    const addressMatch =
      s.address && street(s.address) === street(station.address);
    if (gap > 0.015 && !addressMatch) continue;
    if (
      ["азс", "азк", "fuel", "other"].includes(label) &&
      (!addressMatch || gap > 0.005)
    )
      continue;
    // More than one external ID at this location means the match is ambiguous.
    if (matches.has(station.id)) {
      matches.set(station.id, []);
      continue;
    }
    const notes: FuelNote[] = [];
    matches.set(station.id, notes);
    for (const [fuel, code] of grades) {
      const field = observation.safeParse(s.fuels[code]);
      if (!field.success || field.data.code !== code) continue;
      const f = field.data;
      const time = Date.parse(f.last_report_at);
      const end = Math.min(
        time + 6 * 3600000,
        now + 1000 * f.expires_in_seconds,
      );
      if (!Number.isFinite(time) || time > now || end <= now) continue;
      notes.push({
        station_id: station.id,
        fuel_id: fuel,
        external_id: s.id,
        reported: f.available,
        observed_at: new Date(time).toISOString(),
        expires_at: new Date(end).toISOString(),
        origin: f.source_type,
      });
    }
  }
  return [...matches.values()].flat();
}

export function cityFeed(db: Db, get: typeof fetch = fetch) {
  const cache = new Map<
    string,
    { until: number; pending: Promise<FuelNote[]> }
  >();
  let blockedUntil = 0;
  async function fetchCity(city: City) {
    const rows = await db.query<{ metadata: Station }>(
      "SELECT metadata FROM stations WHERE active AND city=$1",
      [city.id],
    );
    const stations = rows.map((r) => r.metadata);
    if (!stations.length) return [];
    const xs = stations.map((s) => s.point[0]),
      ys = stations.map((s) => s.point[1]);
    const box = [
      Math.min(...ys) - 0.0005,
      Math.min(...xs) - 0.0005,
      Math.max(...ys) + 0.0005,
      Math.max(...xs) + 0.0005,
    ]
      .map((x) => x.toFixed(5))
      .join(",");
    const res = await get("https://gde-benzin.ru/api/stations?bbox=" + box, {
      signal: AbortSignal.timeout(5500),
      redirect: "error",
      headers: { Accept: "application/json" },
    });
    if (res.status === 429) {
      const delay = res.headers.get("retry-after") || "600";
      const wait = /^\d+$/.test(delay)
        ? Number(delay) * 1000
        : Date.parse(delay) - Date.now();
      blockedUntil = Date.now() + Math.max(600000, wait || 0);
    }
    if (!res.ok) throw Error("Provider unavailable");
    return matchSignals(stations, await res.json(), Date.now());
  }
  return async (city: City, fuel: string) => {
    if (city.country !== "Россия" || !grades.has(fuel)) return [];
    let item = cache.get(city.id);
    if (!item || item.until <= Date.now()) {
      if (blockedUntil > Date.now()) throw Error("Rate limited");
      item = { until: Date.now() + 300000, pending: fetchCity(city) };
      cache.set(city.id, item);
    }
    return (await item.pending).filter(
      (n) => n.fuel_id === fuel && Date.parse(n.expires_at) > Date.now(),
    );
  };
}
