import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { distance } from "../packages/contracts/index.ts";

// Selected OSM territorial relations. Never assign points based on the nearest centre.
const cities = {
  3788485: "sevastopol",
  3826844: "alushta",
  3826845: "armyansk",
  3826847: "dzhankoy",
  3826848: "yevpatoriya",
  3826851: "kerch",
  3826854: "krasnoperekopsk",
  3826856: "saki",
  3826860: "simferopol",
  3826864: "sudak",
  3826882: "feodosiya",
  3826900: "yalta",
  4649594: "belogorsk-crimea",
  4655546: "bakhchisaray",
  10259410: "stary-krym",
};
// Names of admin_centre nodes, with district qualifiers for homonyms.
const settlements = {
  2865249: "Черноморское",
  4632923: "Красная Поляна",
  4632926: "Новоивановка",
  4632929: "Оленевка",
  4633167: "Ботаническое",
  4633171: "Новосёловское",
  4633172: "Раздольное",
  4633174: "Серебрянка",
  4633175: "Славное",
  4634581: "Весёловка",
  4634587: "Ивановка",
  4634589: "Крайнее",
  4634591: "Лесновка",
  4634592: "Митяево",
  4634594: "Орехово",
  4634595: "Ромашкино",
  4634613: "Охотниково",
  4635760: "Воинка",
  4635765: "Новопавловка",
  4636134: "Войково",
  4636136: "Гришино",
  4636142: "Первомайское (Первомайский район)",
  4636791: "Ермаково",
  4636792: "Завет-Ленинский",
  4636799: "Медведевка",
  4636800: "Новокрымское",
  4636804: "Рощино",
  4636807: "Табачное",
  4638812: "Амурское",
  4638813: "Восход",
  4638817: "Колодезное",
  4638819: "Краснознаменка",
  4638821: "Марьяновка",
  4638824: "Петровка",
  4638826: "Пятихатка",
  4638827: "Ровное",
  4639333: "Желябовка",
  4639340: "Митрофановка",
  4639341: "Михайловка",
  4639342: "Нижнегорский",
  4639346: "Садовое",
  4639347: "Уваровка",
  4642573: "Краснофлотское",
  4642577: "Советский",
  4642579: "Чернозёмное",
  4645250: "Абрикосовка",
  4645251: "Владиславовка",
  4645254: "Льговское",
  4645256: "Первомайское (Кировский район)",
  4645260: "Яркое Поле",
  4648134: "Багерово",
  4648135: "Батальное",
  4648140: "Горностаевка",
  4648144: "Красногорка",
  4648145: "Ленино",
  4648147: "Луговое",
  4648150: "Мысовое",
  4648151: "Новониколаевка",
  4648154: "Приозёрное",
  4648164: "Семисотка",
  4649596: "Земляничное",
  4649597: "Чернополье",
  4649598: "Крымская Роза",
  4649600: "Зуя",
  4649603: "Вишенное",
  4649605: "Мичуринское",
  4649606: "Богатое",
  4649612: "Зыбины",
  4653078: "Гвардейское",
  4653079: "Доброе",
  4653084: "Молодёжное",
  4653086: "Новоандреевка",
  4653088: "Первомайское (Симферопольский район)",
  4653090: "Пожарское",
  4653092: "Родниково",
  4653093: "Скворцово",
  4653094: "Трудовое",
  4653095: "Укромное",
  4653097: "Чистенькое",
  4653842: "Вилино",
  4653846: "Почтовое",
  4653848: "Угловое",
  4655545: "Ароматное",
  4655547: "Долинное",
  4655548: "Железнодорожное",
  4656110: "Голубинка",
  4656113: "Куйбышево",
  5458919: "Изумрудное",
  5458921: "Мирновка",
  5458922: "Победное",
  6753529: "Азовское",
  6775415: "Кировское",
  8337853: "Красногвардейское",
  8337854: "Октябрьское",
  8337869: "Новофёдоровка",
};
export const relations = Object.keys({ ...cities, ...settlements }).map(Number);

const fuels = [
  ["ai92", "АИ-92"],
  ["ai95", "АИ-95"],
  ["ai98", "АИ-98"],
  ["ai100", "АИ-100"],
  ["diesel", "ДТ"],
  ["gas", "Газ (СУГ)"],
].map(([id, name]) => ({ id, name }));

function validPoint(point) {
  return (
    Array.isArray(point) &&
    point.length === 2 &&
    point.every(Number.isFinite) &&
    point[0] >= 32 &&
    point[0] <= 37 &&
    point[1] >= 44 &&
    point[1] <= 46.5
  );
}
function excluded(t) {
  if (t.amenity !== "fuel" || t.fixme) return "needs-review";
  if (
    ["access", "motorcar", "vehicle", "motor_vehicle"].some(
      (k) =>
        t[k] && !["yes", "public", "permissive", "customers"].includes(t[k]),
    )
  )
    return "restricted";
  if (
    [
      "abandoned",
      "construction",
      "closed",
      "disused",
      "removed",
      "demolished",
      "proposed",
    ].some(
      (k) => ["yes", "fuel"].includes(t[k]) || t[k + ":amenity"] === "fuel",
    ) ||
    /^(off|closed)$/i.test(t.opening_hours) ||
    /не работает|закрыт|демонтирован/i.test(
      [t.name, t.description, t.note].join(" "),
    )
  )
    return "inactive";
  if (t["seamark:type"] || /газовых баллонов|для яхт|для катеров/i.test(t.name))
    return "non-road";
}
function formatStation({ ref, point, tags: t, nearby }, centerName) {
  const name =
    t["name:ru"] || t.name || t["brand:ru"] || t.brand || t.operator || "АЗС";
  const number =
    t.ref && /^[0-9-]{1,8}$/.test(t.ref) && !name.includes(t.ref)
      ? " №" + t.ref
      : "";
  const street = t["addr:street"] || t["addr:place"];
  const address =
    t["addr:full"] ||
    (street
      ? [
          t["addr:city"] !== centerName && t["addr:city"],
          street,
          t["addr:housenumber"],
        ]
          .filter(Boolean)
          .join(", ")
      : nearby
        ? "Ориентир · " + nearby
        : "Координаты · " + point[1].toFixed(5) + ", " + point[0].toFixed(5));
  const station = { id: "ru-osm-" + ref, name: name + number, address, point };
  const phone = (t["contact:phone"] || t.phone || "").replace(/[\s()-]/g, "");
  if (/^\+7\d{10}$/.test(phone)) station.phone = phone;
  return station;
}

export function convert(input) {
  const catalog = [];
  const review = {
    excluded: [],
    possible_duplicates: [],
    border: [],
    removed: [],
  };
  const seen = new Set();
  const all = [];
  const byRelation = new Map(input.map((c) => [c.id, c]));
  if (input.length !== relations.length || byRelation.size !== input.length)
    throw Error("Incomplete or repeated region");
  for (const id of relations) {
    const row = byRelation.get(id);
    if (!row || !validPoint(row.center))
      throw Error("Missing or invalid region " + id);
    const date = Date.parse(row.timestamp);
    if (!Number.isFinite(date) || date > Date.now())
      throw Error("Invalid snapshot date");
    const name =
      settlements[id] ||
      row.name.replace(
        /^(городской округ|муниципальный округ|городское поселение) /,
        "",
      );
    const stations = [];
    for (const ref of row.border_review) review.border.push({ id, ref });
    for (const item of row.stations) {
      if (
        !/^(node|way|relation)-[1-9]\d*$/.test(item.ref) ||
        !validPoint(item.point) ||
        distance(row.center, item.point) > 65 ||
        seen.has(item.ref)
      )
        throw Error("Invalid or repeated OSM item " + item.ref);
      seen.add(item.ref);
      const reason = excluded(item.tags);
      if (reason) {
        review.excluded.push({ id, ref: item.ref, reason });
        continue;
      }
      const station = formatStation(item, name);
      for (const other of all) {
        const meters = distance(station.point, other.point) * 1000;
        if (meters <= 60)
          review.possible_duplicates.push({
            id: station.id,
            near: other.id,
            meters: Math.round(meters),
            sameName:
              station.name.localeCompare(other.name, "ru", {
                sensitivity: "base",
                ignorePunctuation: true,
              }) === 0,
            sameAddress:
              station.address === other.address &&
              !station.address.startsWith("Ориентир"),
          });
      }
      stations.push(station);
      all.push(station);
    }
    if (stations.length)
      catalog.push({
        id: "ru-" + (cities[id] || "crimea-" + id),
        country: "Россия",
        region: id === 3788485 ? "Севастополь" : "Крым",
        name,
        center: row.center,
        timezone: "Europe/Simferopol",
        currency: "RUB",
        date: new Date(date).toISOString().slice(0, 10),
        source: "© OpenStreetMap contributors · ODbL 1.0",
        fuels,
        stations,
      });
  }
  return { catalog, review };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      python: { type: "string", default: "python" },
      input: { type: "string", default: ".cache/crimea.osm.pbf" },
      border: { type: "string", default: "500" },
    },
  });
  if (!/^\d{1,4}$/.test(values.border)) throw Error("Invalid review buffer");
  const raw = execFileSync(
    values.python,
    [
      "scripts/extract-ru.py",
      values.input,
      ...relations.map(String),
      "--border",
      values.border,
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const { catalog, review } = convert(JSON.parse(raw));
  const target = "data/crimea.json";
  const previous = await readFile(target, "utf8").catch((e) => {
    if (e.code === "ENOENT") return "[]";
    throw e;
  });
  const old = JSON.parse(previous);
  const ids = new Set(catalog.flatMap((c) => c.stations.map((s) => s.id)));
  review.removed = old.flatMap((c) =>
    c.stations.map((s) => s.id).filter((id) => !ids.has(id)),
  );
  await mkdir(".cache", { recursive: true });
  await writeFile(".cache/crimea-review.json", JSON.stringify(review, null, 2));
  for (const city of old) {
    const next = catalog.find((c) => city.id === c.id);
    if (
      !next ||
      next.date < city.date ||
      next.stations.length < city.stations.length * 0.9
    )
      throw Error("Coverage regression or old snapshot in " + city.name);
  }
  const temp = ".cache/crimea-" + process.pid + ".tmp";
  await writeFile(temp, JSON.stringify(catalog, null, 2) + "\n");
  await rename(temp, target);
  console.log(
    catalog.length,
    "areas,",
    ids.size,
    "stations,",
    review.excluded.length,
    "excluded,",
    review.possible_duplicates.length,
    "close pairs",
  );
}
