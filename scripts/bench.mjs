import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

// Keep this independent of any deployed app and of all project credentials.
const origin = "http://127.0.0.1:4287";
const db = ".local/bench";
const env = {
  PATH: process.env.PATH,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  SystemRoot: process.env.SystemRoot,
  LOCAL_DB_PATH: db,
  NODE_ENV: "test",
  PORT: "4287",
};
const now = () => performance.now();
const round = (value) => Math.round(value * 10) / 10;
const kib = (value) => round(value / 1024);
const sizes = {};
for (const name of (await readdir("dist/assets")).filter((name) =>
  name.endsWith(".js"),
)) {
  const file = await readFile("dist/assets/" + name);
  sizes[name] = {
    rawKiB: kib(file.length),
    gzipKiB: kib(gzipSync(file).length),
  };
}
console.log({ sizes, node: process.version, os: process.platform });

async function fetchMeasured(path) {
  const start = now();
  const response = await fetch(origin + path, {
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, path);
  const bytes = await response.arrayBuffer();
  return {
    ms: now() - start,
    bytes: bytes.byteLength,
    payload: JSON.parse(Buffer.from(bytes).toString()),
  };
}

async function warm(path, concurrency) {
  const warmup = await fetchMeasured(path);
  const jobs = Array.from({ length: 40 });
  const times = [];
  const start = now();
  async function client() {
    while (jobs.length > 0) {
      jobs.pop();
      const { ms } = await fetchMeasured(path);
      times.push(ms);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, client));
  const elapsed = now() - start;
  times.sort((a, b) => a - b);
  const percentile = (p) => round(times[Math.ceil(times.length * p) - 1]);
  console.log({
    path,
    concurrency,
    n: times.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: percentile(1),
    reqPerSec: round((1000 * times.length) / elapsed),
    rawKiB: kib(warmup.bytes),
  });
}

async function measureDevice(browser, width, height) {
  const context = await browser.newContext({
    locale: "ru-RU",
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  });
  try {
    await context.addInitScript(() => {
      const stats = (window.fuelBench = {
        cls: 0,
        lcp: 0,
        long: 0,
        longest: 0,
      });
      const observe = (type, cb) =>
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) cb(entry);
        }).observe({ type, buffered: true });
      observe("layout-shift", (e) => {
        if (!e.hadRecentInput) stats.cls += e.value;
      });
      observe("largest-contentful-paint", (e) => {
        stats.lcp = e.startTime;
      });
      observe("longtask", (e) => {
        stats.long++;
        stats.longest = Math.max(stats.longest, e.duration);
      });
      new MutationObserver(() => {
        if (!stats.shell && document.querySelector(".brand"))
          stats.shell = performance.now();
        if (
          !stats.result &&
          document
            .querySelector(".summary strong")
            ?.textContent?.includes("Сейчас нет подтверждённых данных")
        ) {
          stats.result = performance.now();
        }
      }).observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: 1600000 / 8,
      uploadThroughput: 750000 / 8,
      connectionType: "cellular4g",
    });
    await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const failures = [];
    page.on("pageerror", (err) => failures.push(err.message));
    for (const visit of ["first", "repeat"]) {
      const response = await page.goto(origin, {
        waitUntil: "domcontentloaded",
      });
      assert.equal(response.status(), 200);
      if (visit === "first") {
        const choice = page
          .locator(".regionRow")
          .filter({ has: page.locator("strong", { hasText: /^Москва$/ }) });
        await choice.tap();
        await page.getByRole("heading", { name: "Выберите город" }).waitFor();
        await choice.tap();
        await page.getByRole("button", { name: "АИ-95", exact: true }).tap();
      }
      await page.waitForFunction(() => window.fuelBench.result > 0);
      assert.equal(await page.locator(".AVAILABLE").count(), 0);
      const list = page.getByRole("button", { name: "Список", exact: true });
      if (await list.isVisible()) await list.tap();
      await page.locator(".station").first().tap();
      const route = page.getByRole("button", { name: "Маршрут", exact: true });
      await route.tap({ trial: true });
      const values = await page.evaluate(() => {
        const own = performance
          .getEntriesByType("resource")
          .filter((entry) => new URL(entry.name).origin === location.origin);
        const transfer =
          performance.getEntriesByType("navigation")[0].transferSize +
          own.reduce((sum, e) => sum + e.transferSize, 0);
        return {
          ...window.fuelBench,
          cta: performance.now(),
          transferredKiB: transfer / 1024,
          heapMiB: performance.memory.usedJSHeapSize / 1024 ** 2,
          stationReads: own.filter((e) => e.name.includes("/api/v1/stations"))
            .length,
        };
      });
      assert.equal(failures.length, 0, failures.join(" "));
      console.log({
        width,
        height,
        visit,
        ...Object.fromEntries(
          Object.entries(values).map(([k, v]) => [
            k,
            k === "cls" ? Number(v.toFixed(4)) : round(v),
          ]),
        ),
      });
      if (visit === "repeat") {
        // Intercept only the handoff. Routing disables Chromium's cache, so install it last.
        const maps =
          /^https:\/\/(www\.google\.com\/maps\/dir\/|maps\.apple\.com\/\?)/;
        await page.route(maps, (interception) => interception.abort());
        const outgoing = page.waitForRequest(maps);
        const start = now();
        await route.tap();
        await outgoing;
        console.log({ width, tapToNavigationMs: round(now() - start) });
      }
    }
  } catch (error) {
    const page = context.pages()[0];
    if (page)
      console.warn(
        await page
          .locator("body")
          .innerText({ timeout: 2000 })
          .catch(() => "Page unavailable"),
      );
    throw error;
  } finally {
    await context.close();
  }
}

const existing = (await readdir(db).catch(() => [])).length > 0;
const start = now();
const child = spawn(process.execPath, ["--import", "tsx", "apps/api/main.ts"], {
  env,
  windowsHide: true,
  stdio: ["ignore", "pipe", "inherit"],
});
const finished = once(child, "exit");
try {
  const ready = once(child.stdout, "data", {
    signal: AbortSignal.timeout(120000),
  });
  const data = await Promise.race([ready, finished]);
  assert.match(String(data[0]), /FuelRadar CATALOG .*:4287/);
  const check = await fetchMeasured("/health/ready");
  assert.deepEqual(check.payload, { ok: true, demo: false });
  console.log({ existing, coldMs: round(now() - start) });
  await warm("/api/v1/cities", 1);
  const stations = "/api/v1/stations?city=ru-moscow&fuel=ai95";
  await warm(stations, 1);
  await warm(stations, 2);
  const browser = await chromium.launch({
    args: ["--enable-precise-memory-info"],
  });
  try {
    console.log({ chromium: browser.version() });
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [390, 844],
    ]) {
      await measureDevice(browser, width, height);
    }
  } finally {
    await browser.close();
  }
} finally {
  child.kill();
  await finished;
}
