import { build } from "esbuild";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";

await build({
  entryPoints: ["apps/api/cloud.ts"],
  outfile: "runtime/cloud.mjs",
  bundle: true,
  minifySyntax: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  define: { "process.env.NODE_ENV": '"production"' },
});
const assets = (await readdir("dist/assets")).filter(
  (name) =>
    name.startsWith("index-") ||
    name.startsWith("inter-latin-") ||
    name.startsWith("inter-cyrillic-"),
);
const paths = [
  "/",
  "/mark.svg",
  "/manifest.webmanifest",
  ...assets.map((name) => "/assets/" + name),
];
const worker = await readFile("apps/web/worker.js", "utf8");
const version = createHash("sha256")
  .update(worker + JSON.stringify(paths))
  .digest("hex")
  .slice(0, 12);
await writeFile(
  "dist/sw.js",
  "const shell=" +
    JSON.stringify(paths) +
    ';\nconst version="fuelradar-' +
    version +
    '";\n' +
    worker,
);
