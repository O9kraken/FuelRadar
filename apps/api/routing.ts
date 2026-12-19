import { z } from "zod";
import {
  distance,
  type Route,
  type Point,
} from "../../packages/contracts/index.ts";
import { Failure } from "./access.ts";
export const point = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);
const feature = z.object({
  geometry: z.object({
    type: z.literal("LineString"),
    coordinates: z.array(point).min(2).max(50000),
  }),
  properties: z.object({
    summary: z.object({
      distance: z.number().positive(),
      duration: z.number().positive(),
    }),
  }),
});
export async function route(start: Point, end: Point): Promise<Route> {
  if (distance(start, end) > 100)
    throw new Failure(422, "OUTSIDE_ROUTING_AREA");
  const token = process.env.ORS_KEY;
  if (!token) throw new Failure(503, "ROUTER_UNCONFIGURED");
  try {
    const result = await fetch(
      "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson",
      {
        method: "POST",
        headers: { Authorization: token, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(6000),
        body: JSON.stringify({
          coordinates: [start, end],
          instructions: false,
        }),
      },
    );
    if (!result.ok) throw Error();
    const data = feature.parse((await result.json()).features[0]);
    if (
      distance(data.geometry.coordinates.at(-1)!, end) > 0.3 ||
      distance(data.geometry.coordinates[0], start) > 0.3
    )
      throw Error();
    return {
      coordinates: data.geometry.coordinates,
      ...data.properties.summary,
    };
  } catch {
    throw new Failure(503, "ROUTER_UNAVAILABLE");
  }
}
