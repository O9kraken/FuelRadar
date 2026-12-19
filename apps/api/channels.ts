import { createHmac } from "node:crypto";
import { z } from "zod";

export const networks = ["atan", "tes"] as const;
export type Network = (typeof networks)[number];
export type Channel = Network | "api";
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const schema = z
  .array(
    z.strictObject({
      external: id,
      station: id,
      fuels: z.array(id).min(1),
      since: z.iso.datetime(),
    }),
  )
  .min(1);
type Grant = z.infer<typeof schema>[number];
function mappings(network: Network): Grant[] {
  try {
    const rows = schema.parse(
      JSON.parse(process.env[network.toUpperCase() + "_STATION_MAP"] ?? "[]"),
    );
    if (
      (["external", "station"] as const).some(
        (k) => new Set(rows.map((r) => r[k])).size !== rows.length,
      )
    )
      return [];
    return rows;
  } catch {
    return [];
  }
}
export function secret(role: Channel | "admin" | "operator") {
  const keys = {
    api: process.env.PARTNER_SECRET,
    atan: process.env.ATAN_PARTNER_SECRET,
    tes: process.env.TES_PARTNER_SECRET,
    admin: process.env.ADMIN_TOKEN,
    operator: process.env.OPERATOR_TOKEN,
  };
  const value = keys[role];
  if (
    value &&
    value.trim().length >= 32 &&
    Object.values(keys).filter((k) => k === value).length === 1
  )
    return value;
}
export function channels() {
  const lists = { atan: mappings("atan"), tes: mappings("tes") };

  const legacy = new Set(
    (process.env.PARTNER_STATIONS ?? "").split(",").filter(Boolean),
  );
  const counts = new Map<string, number>();
  for (const station of [
    ...legacy,
    ...[...lists.atan, ...lists.tes].map((r) => r.station),
  ])
    counts.set(station, (counts.get(station) ?? 0) + 1);

  function permission(
    channel: Channel,
    id: string,
    fuel: string,
    observed: Date,
    by: "external" | "station",
  ) {
    const key = secret(channel);
    if (!key) return;
    if (channel === "api")
      return legacy.has(id) && counts.get(id) === 1
        ? { station: id, grant: undefined }
        : undefined;
    const row = lists[channel].find((r) => r[by] === id);
    if (
      !row ||
      counts.get(row.station) !== 1 ||
      !row.fuels.includes(fuel) ||
      +observed < Date.parse(row.since)
    )
      return;
    // Invalidate prior confirmations on a new grant, remap or key rotation.
    const grant = createHmac("sha256", key)
      .update(JSON.stringify([channel, row]))
      .digest("hex");
    return { station: row.station, grant };
  }
  return { secret, permission };
}
