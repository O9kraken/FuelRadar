import { useEffect, useState, useRef, useCallback } from "react";
import type {
  City,
  Place,
  Snapshot,
  Station,
} from "../../packages/contracts/index.ts";
export const api = "/api/v1";
export function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem("fr:" + key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function save(key: string, value: unknown) {
  try {
    localStorage.setItem("fr:" + key, JSON.stringify(value));
  } catch {
    /* Private browsing can disable storage. */
  }
}
export async function request<T>(
  path: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(api + path, {
    cache: "no-store",
    signal: signal ?? AbortSignal.timeout(9000),
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!res.ok) throw Error(String(res.status));
  return res.json();
}
export type Index = {
  cities: City[];
  demo: boolean;
  routing: boolean;
  events: boolean;
  notes?: boolean;
  writable: boolean;
};
type Batch = { snapshot: Snapshot; wall: number; mono: number; offset: number };
export function safePlace(item: Place, at: number): Place {
  if (item.status === "AVAILABLE") {
    const observed = Date.parse(item.observed_at ?? "");
    const received = Date.parse(item.server_time);
    const end = Date.parse(item.valid_until ?? "");
    const ttl =
      item.source_kind === "api"
        ? 120000
        : item.source_kind === "operator"
          ? 600000
          : 0;
    if (
      item.id !== item.station_id ||
      !item.fuel_id ||
      item.fuel_id === "unspecified" ||
      (item.source_network != null &&
        (item.source_kind !== "api" ||
          !["atan", "tes"].includes(item.source_network))) ||
      !(observed <= received && received < end && end <= observed + ttl) ||
      Object.keys(item.restrictions ?? {}).length
    ) {
      return {
        ...item,
        status: "UNKNOWN",
        version: "rejected",
        valid_until: null,
        price: null,
        queue: null,
        inventory: null,
        observed_at: null,
        source_kind: null,
        source_network: null,
        reason_codes: ["INVALID_EVIDENCE"],
      };
    }
  }
  const valid = !!item.valid_until && Date.parse(item.valid_until) > at;
  if (!valid)
    return {
      ...item,
      version: item.valid_until ? "expired:" + item.version : item.version,
      status: item.status === "UNKNOWN" ? "UNKNOWN" : "STALE",
      price: null,
      queue: null,
      inventory: null,
      restrictions: null,
      valid_until: null,
    };
  return {
    ...item,
    price:
      item.price && Date.parse(item.price.valid_until) > at ? item.price : null,
    queue:
      item.queue && Date.parse(item.queue.valid_until) > at ? item.queue : null,
  };
}
// Use the visible verdict after the local expiry check, even between requests.
export function hasDirectStatus(p: Place) {
  return (
    p.source_kind === "api" &&
    !!p.valid_until &&
    p.status !== "UNKNOWN" &&
    p.status !== "STALE"
  );
}
export function stationPollDelay(
  direct: boolean,
  streamOpen: boolean,
  jitter = Math.random(),
) {
  return (direct && !streamOpen ? 10000 : 25000) + jitter * 4000;
}
function offline(city: City, fuel: string): Place[] {
  return read<Station[]>("catalog:" + city.id, []).map((s) => ({
    ...s,
    station_id: s.id,
    fuel_id: fuel,
    status: "UNKNOWN",
    source_kind: null,
    server_time: "",
    reason_codes: ["OFFLINE"],
    version: "",
    restrictions: null,
    observed_at: null,
    valid_until: null,
    price: null,
    queue: null,
    inventory: null,
  }));
}
export function useStations(city: City, fuel: string, events = false) {
  const [items, setItems] = useState<Place[]>(() => offline(city, fuel));
  const [state, setState] = useState<"loading" | "ready" | "offline">(
    "loading",
  );
  const batch = useRef<Batch | null>(null);
  const refreshRef = useRef<() => Promise<Place[]>>(async () => []);
  const refresh = useCallback(() => refreshRef.current(), []);
  useEffect(() => {
    let stopped = false,
      seq = 0,
      controller: AbortController | undefined;
    let timer: number, expiry: number, source: EventSource | undefined;
    function reset() {
      clearTimeout(expiry);
      batch.current = null;
      setItems(offline(city, fuel));
      setState(navigator.onLine ? "loading" : "offline");
    }
    function show() {
      clearTimeout(expiry);
      const current = batch.current;
      if (!current) return [];
      const elapsed = Math.max(
        Date.now() - current.wall,
        performance.now() - current.mono,
      );
      const now = current.offset + elapsed + 1500;
      const visible = current.snapshot.items.map((p) => safePlace(p, now));
      let wait = Infinity;
      for (const p of visible) {
        for (const stamp of [
          p.valid_until,
          p.price?.valid_until,
          p.queue?.valid_until,
        ])
          if (stamp) wait = Math.min(wait, Date.parse(stamp) - now);
      }
      if (Number.isFinite(wait))
        expiry = window.setTimeout(show, Math.max(1, wait));
      setItems(visible);
      return visible;
    }
    async function load() {
      const serial = ++seq;
      controller?.abort();
      controller = new AbortController();
      clearTimeout(timer);
      if (document.hidden || !navigator.onLine) {
        reset();
        return [];
      }
      const wall = Date.now(),
        mono = performance.now();
      let direct = false;
      try {
        const snapshot = await request<Snapshot>(
          "/stations?city=" + city.id + (fuel ? "&fuel=" + fuel : ""),
          undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        );
        if (stopped || serial !== seq || document.hidden) return [];
        if (
          snapshot.city.id !== city.id ||
          snapshot.demo !== city.id.startsWith("demo-") ||
          snapshot.items.some(
            (p) =>
              p.fuel_id !== (fuel || "unspecified") ||
              p.server_time !== snapshot.server_time ||
              p.id.startsWith("demo-") !== snapshot.demo,
          ) ||
          !Number.isFinite(Date.parse(snapshot.server_time))
        )
          throw Error("catalog mismatch");
        batch.current = {
          snapshot,
          wall,
          mono,
          offset: Date.parse(snapshot.server_time),
        };
        const visible = show();
        direct = visible.some(hasDirectStatus);
        save(
          "catalog:" + city.id,
          snapshot.items.map(
            ({ id, name, address, point, entrance, phone }) => ({
              id,
              name,
              address,
              point,
              entrance,
              phone,
            }),
          ),
        );
        setState("ready");
        return visible;
      } catch {
        if (!stopped && serial === seq) {
          reset();
          setState("offline");
        }
        return [];
      } finally {
        if (!stopped && serial === seq && !document.hidden && navigator.onLine)
          timer = window.setTimeout(
            load,
            stationPollDelay(
              direct,
              !!source && source.readyState === EventSource.OPEN,
            ),
          );
      }
    }
    function resume() {
      seq++;
      controller?.abort();
      source?.close();
      clearTimeout(timer);
      reset();
      if (document.hidden || !navigator.onLine) return;
      void load();
      if (events && "EventSource" in window && fuel) {
        source = new EventSource(api + "/events?city=" + city.id);
        source.onmessage = () => void load();
      }
    }
    const hide = () => {
      seq++;
      controller?.abort();
      source?.close();
      clearTimeout(timer);
      reset();
    };
    // A concurrent SSE update can supersede a route check. Await a new
    // snapshot in that case, never proceed on the previous station data.
    refreshRef.current = async () => {
      const expected = seq + 1;
      const fresh = await load();
      if (stopped || document.hidden || !navigator.onLine) return [];
      if (seq !== expected) return load();
      return fresh;
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("pagehide", hide);
    window.addEventListener("offline", hide);
    window.addEventListener("online", resume);
    return () => {
      stopped = true;
      controller?.abort();
      source?.close();
      clearTimeout(timer);
      clearTimeout(expiry);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("offline", hide);
      window.removeEventListener("online", resume);
    };
  }, [city, fuel, events]);
  return { items, state, refresh };
}
