export type Point = [number, number];
export type Fuel = { id: string; name: string };
export type City = {
  id: string;
  country: string;
  region: string;
  name: string;
  center: Point;
  timezone: string;
  currency: string;
  date: string;
  source: string;
  fuels: Fuel[];
  count: number;
};
export type Station = {
  id: string;
  name: string;
  address: string;
  point: Point;
  entrance?: Point;
  phone?: string;
};
export type Catalog = Omit<City, "count"> & { stations: Station[] };
export const statuses = [
  "AVAILABLE",
  "RECENTLY_REPORTED",
  "LOW_STOCK",
  "OUT_OF_STOCK",
  "SALE_SUSPENDED",
  "CLOSED",
  "CONFLICTING",
  "STALE",
  "UNKNOWN",
  "NOT_OFFERED",
] as const;
export type Status = (typeof statuses)[number];
export const labels: Record<Status, string> = {
  AVAILABLE: "Наличие подтверждено",
  RECENTLY_REPORTED: "Недавно заправлялись",
  LOW_STOCK: "Мало топлива",
  OUT_OF_STOCK: "Нет топлива",
  SALE_SUSPENDED: "Продажа приостановлена",
  CLOSED: "Закрыто",
  CONFLICTING: "Данные расходятся",
  STALE: "Данные устарели",
  UNKNOWN: "Наличие неизвестно",
  NOT_OFFERED: "Не продаётся",
};
export type SourceKind = "operator" | "api" | "driver";
export type SourceNetwork = "atan" | "tes";
export type Availability = {
  station_id: string;
  fuel_id: string;
  status: Status;
  source_kind: SourceKind | null;
  source_network?: SourceNetwork | null;
  observed_at: string | null;
  valid_until: string | null;
  server_time: string;
  version: string;
  reason_codes: string[];
  restrictions: {
    max_liters?: number;
    corporate_only?: boolean;
    payment?: string;
  } | null;
  price: { minor: number; currency: string; valid_until: string } | null;
  queue: { minutes: number; valid_until: string } | null;
  inventory: null;
};
export type Place = Station & Availability;
// Third-party observations have no authority over the sale verdict.
export type FuelNote = {
  station_id: string;
  fuel_id: string;
  external_id: number;
  reported: boolean;
  observed_at: string;
  expires_at: string;
  origin: "parser" | "mixed" | "user" | "users";
};
export type Snapshot = {
  city: City;
  items: Place[];
  server_time: string;
  demo: boolean;
  direct: number;
  total: number;
};
export type Route = {
  coordinates: Point[];
  distance: number;
  duration: number;
};
export const results = [
  "success",
  "empty",
  "suspended",
  "closed",
  "other",
  "unchecked",
] as const;
export type Outcome = (typeof results)[number];
export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 +
    Math.cos(a[1] * rad) *
      Math.cos(b[1] * rad) *
      Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}
