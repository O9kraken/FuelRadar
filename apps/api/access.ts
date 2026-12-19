import type { Request } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { City, Station } from "../../packages/contracts/index.ts";
import type { Db, Query } from "./db.ts";
import { key } from "./evidence.ts";
import { secret as credential } from "./channels.ts";

export class Failure extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
export type Context = {
  db: Db;
  cities: City[];
  demo: boolean;
  changed: (city: string) => void;
};
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function equal(a: string, b: string) {
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
export function authorized(req: Request, role: "admin" | "operator") {
  const secret = credential(role);
  if (
    !secret ||
    secret.length < 32 ||
    !equal(req.get("Authorization") ?? "", "Bearer " + secret)
  )
    throw new Failure(401, "UNAUTHORIZED");
}
export function allowed(source: "operator" | "api") {
  return (
    process.env[source === "api" ? "PARTNER_STATIONS" : "OPERATOR_STATIONS"] ||
    ""
  )
    .split(",")
    .filter(Boolean);
}
export async function lookup(ctx: Context, id: unknown, fuel?: string) {
  const [row] = await ctx.db.query<{ metadata: Station; city: string }>(
    "SELECT city,metadata FROM stations WHERE active AND id=$1",
    [key.parse(id)],
  );
  const city = ctx.cities.find((c) => c.id === row?.city);
  if (!city || !row) throw new Failure(404, "STATION_NOT_FOUND");
  if (fuel && !city.fuels.some((f) => f.id === fuel))
    throw new Failure(400, "INVALID_FUEL");
  return { city, station: row.metadata };
}
export const reason = z.string().trim().min(3).max(200);
export async function audit(
  q: Query,
  actor: string,
  action: string,
  target: string,
  why: string,
) {
  await q(
    "INSERT INTO audit_log(actor,action,target,reason) VALUES($1,$2,$3,$4)",
    [actor, action, target, why],
  );
}
