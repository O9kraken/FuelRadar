import { useEffect, useState } from "react";
import type { City, FuelNote, Place } from "../../packages/contracts/index.ts";
import { hasDirectStatus, request } from "./data";
import { ArrowUpRight, Phone } from "lucide-react";

type Feed = {
  city: string;
  fuel: string;
  notes: FuelNote[];
  server_time: string;
};
type TimedNote = FuelNote & { ageMinutes: number };
const empty = new Map<string, TimedNote>();
export function useNotes(city: City, fuel: string, enabled: boolean) {
  const [data, set] = useState<{
    key: string;
    notes: Map<string, TimedNote>;
    failed?: boolean;
  }>();
  const key = city.id + ":" + fuel;
  const active =
    enabled &&
    city.country === "Россия" &&
    ["ai92", "ai95", "ai98", "ai100", "diesel"].includes(fuel);
  useEffect(() => {
    if (!active) {
      set(undefined);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    function stop() {
      controller?.abort();
      clearTimeout(timer);
      set(undefined);
    }
    function load() {
      stop();
      if (document.hidden || !navigator.onLine) return;
      const started = Date.now(),
        mono = performance.now();
      controller = new AbortController();
      const signal = controller.signal;
      request<Feed>(
        "/signals?city=" + city.id + "&fuel=" + fuel,
        undefined,
        AbortSignal.any([signal, AbortSignal.timeout(8500)]),
      )
        .then((feed) => {
          if (signal.aborted) return;
          const time = Date.parse(feed.server_time);
          if (
            feed.city !== city.id ||
            feed.fuel !== fuel ||
            !Number.isFinite(time)
          )
            throw Error("Feed mismatch");
          const update = () => {
            if (signal.aborted) return;
            const elapsed = Math.max(
              Date.now() - started,
              performance.now() - mono,
            );
            const now = time + elapsed;
            let next = 300000 - elapsed;
            if (next <= 0) {
              load();
              return;
            }
            const notes = new Map<string, TimedNote>();
            for (const n of feed.notes) {
              const from = Date.parse(n.observed_at),
                to = Date.parse(n.expires_at);
              if (
                n.fuel_id !== fuel ||
                typeof n.reported !== "boolean" ||
                !Number.isSafeInteger(n.external_id) ||
                !(from <= time && now < to && to <= from + 21600000)
              )
                continue;
              const ageMinutes = Math.floor((now - from) / 60000);
              notes.set(n.station_id, { ...n, ageMinutes });
              next = Math.min(next, to - now, 60000 - ((now - from) % 60000));
            }
            set({ key, notes });
            timer = setTimeout(update, next);
          };
          update();
        })
        .catch(() => {
          if (signal.aborted) return;
          set({ key, notes: empty, failed: true });
          timer = setTimeout(load, 300000);
        });
    }
    load();
    window.addEventListener("offline", stop);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller?.abort();
      clearTimeout(timer);
      window.removeEventListener("offline", stop);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [active, city.id, fuel, key]);
  return active && data?.key === key ? data : { notes: empty, failed: false };
}

export function Note({
  note,
  city,
  detail = false,
}: {
  note?: TimedNote;
  city: City;
  detail?: boolean;
}) {
  if (!note) return null;
  const time = new Date(note.observed_at).toLocaleString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    timeZone: city.timezone,
  });
  const grade = city.fuels.find((f) => f.id === note.fuel_id)?.name;
  const hours = Math.floor(note.ageMinutes / 60);
  const minutes = note.ageMinutes % 60;
  const age =
    note.ageMinutes === 0
      ? "менее минуты назад"
      : [hours && hours + " ч", minutes && minutes + " мин"]
          .filter(Boolean)
          .join(" ") + " назад";
  const text = (
    <>
      <strong>
        {grade} · {note.reported ? "отмечали наличие" : "отмечали отсутствие"}
      </strong>
      <time dateTime={note.observed_at}>
        {time} · {age}
      </time>
    </>
  );
  if (!detail)
    return (
      <span className="externalNote" data-reported={note.reported}>
        {text}
      </span>
    );
  return (
    <div className="externalNote" data-reported={note.reported}>
      {text}
      <div>
        {note.origin === "parser"
          ? "Автоматическая отметка."
          : "Внешняя отметка."}{" "}
        Перед поездкой уточните продажу и способ оплаты.
      </div>
      <a
        target="_blank"
        rel="noopener noreferrer"
        href={
          "https://gde-benzin.ru/?utm_source=ai_agent&utm_medium=referral&utm_campaign=official_skill#station=" +
          note.external_id
        }
      >
        Где бензин · карточка АЗС <ArrowUpRight size={14} />
      </a>
    </div>
  );
}

const official = new Map([
  ["ru-osm-way-98105479", "b2fa2a8f-381b-4269-a42f-1846755632bb"],
  ["ru-osm-node-4039513410", "67a56a85-2228-4a39-813b-6ba6c2fcc472"],
  ["ru-osm-node-4724146489", "30f381c0-508e-4cb5-b101-56b10e399169"],
  ["ru-osm-way-98110188", "44992f7c-447a-451a-a070-9c52fab5ca8c"],
]);
const filters = new Map([
  ["ai92", ["ai92", "a92"]],
  ["ai95", ["ai95", "a95"]],
  ["ai100", ["ai100", "a100"]],
  ["diesel", ["dt", "diesel"]],
  ["gas", ["propane", "lpg"]],
]);
export function Sources({
  city,
  fuel,
  station,
}: {
  city: City;
  fuel: string;
  station?: Place;
}) {
  const sev = city.id === "ru-sevastopol";
  if (!sev && city.region !== "Крым" && city.region !== "Республика Крым")
    return null;
  const pair = filters.get(fuel);
  const id = station && official.get(station.id);
  const regional = new URL(
    sev ? "https://fuel.sevtech.org/map/" : "https://toplivo.rk.gov.ru/",
  );
  if (id) regional.searchParams.set("azsId", id);
  else if (!sev && pair)
    regional.searchParams.set("fuelTypes", JSON.stringify([pair[0]]));
  const atan = new URL("https://fuel-status.atan.ru/map");
  if (pair) atan.searchParams.set("fuel", pair[1]);
  const network = station && hasDirectStatus(station) && station.source_network;
  const isAtan = network
    ? network === "atan"
    : /^(атaн|атан|atan)(?:\s|№|$)/i.test(station?.name || "");
  const isTes = network
    ? network === "tes"
    : /^(тэс|tes)(?:\s|№|$)/i.test(station?.name || "");
  const phone = isAtan
    ? "+79789955555"
    : isTes
      ? "+79788322277"
      : station?.phone;
  return (
    <nav className="checkSources" aria-label="Уточнить наличие">
      {(!station || isAtan) && (
        <a target="_blank" rel="noopener noreferrer" href={atan.href}>
          Карта АТАН <ArrowUpRight size={14} />
        </a>
      )}
      {phone && (
        <a href={"tel:" + phone}>
          <Phone size={15} />
          {isAtan ? "Линия АТАН" : isTes ? "Поддержка ТЭС" : "Позвонить"}
        </a>
      )}
      <a target="_blank" rel="noopener noreferrer" href={regional.href}>
        {id
          ? "Карточка Минтопэнерго"
          : sev
            ? "Карта Севастополя"
            : "Карта Крыма"}{" "}
        <ArrowUpRight size={14} />
      </a>
      {isTes && !network && (
        <small>ТЭС ограничила показ наличия на своём сайте.</small>
      )}
      {isAtan && (
        <small>
          {fuel && !pair ? "Карта АТАН откроется без фильтра по марке. " : ""}
          Проверьте время обновления и способ оплаты.
        </small>
      )}
    </nav>
  );
}
