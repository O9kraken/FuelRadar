import type { IncomingMessage, ServerResponse } from "node:http";
import { connect, getCities } from "./db.ts";
import { server } from "./server.ts";

async function initialize() {
  if (!process.env.DATABASE_URL || process.env.DEMO_MODE !== "false")
    throw Error("Missing configuration");
  const db = await connect(process.env.DATABASE_URL);
  try {
    return server(db, await getCities(db, false), false);
  } catch (error) {
    await db.close();
    throw error;
  }
}
let service: ReturnType<typeof initialize> | undefined;
export default async function handle(
  req: IncomingMessage,
  res: ServerResponse,
) {
  const url = new URL(req.url ?? "/", "https://fuelradar.invalid");
  const path = url.searchParams.get("_route");
  url.searchParams.delete("_route");
  if (path && /^(health|api\/v1)\/[a-zA-Z0-9_/-]+$/.test(path))
    url.pathname = "/" + path;
  req.url = url.pathname + url.search;
  res.setHeader("Cache-Control", "private, no-store");
  try {
    service ??= initialize();
    const app = await service;
    app(req, res);
  } catch (error) {
    service = undefined;
    console.error(
      "SERVICE_INIT_FAILED",
      error instanceof Error ? error.name : "unknown",
    );
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: "UNAVAILABLE" }));
  }
}
