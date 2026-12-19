import { test, expect, type Page, type Locator } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import type { Snapshot } from "../packages/contracts/index.ts";

const demo = "http://127.0.0.1:4192";
const sizes = [
  [320, 568],
  [360, 640],
  [375, 667],
  [390, 844],
  [430, 932],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1440, 900],
];
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const shot = async (page: Page, name: string) => {
  // Give vector tiles and glyphs a chance to paint before capturing a visual reference.
  if (
    [
      "region",
      "dark",
      "fuel",
      "city",
      "chromium-390-demo",
      "chromium-360-demo",
      "chromium-1440-demo",
      "webkit-390-demo",
    ].includes(name)
  ) {
    await page
      .locator(".maplibregl-canvas")
      .first()
      .waitFor({ timeout: 3000 })
      .catch(() => {});
    if (await page.locator(".maplibregl-canvas").count())
      await page.waitForTimeout(2200);
  }
  const bytes = await page.screenshot({
    type: "jpeg",
    quality: 87,
    animations: "disabled",
  });
  await mkdir("docs/screenshots", { recursive: true });
  // A local synchronization client may briefly hold a previous screenshot.
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile("docs/screenshots/" + name + ".jpg", bytes);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        process.platform !== "win32" ||
        attempt >= 4 ||
        !["EBUSY", "EPERM", "UNKNOWN"].includes(code ?? "")
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
};

async function visibleButton(button: Locator) {
  await expect(button).toBeEnabled();
  await expect(button).toBeInViewport({ ratio: 0.98 });
  await expect
    .poll(
      () =>
        button.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(
              r.left + r.width / 2,
              r.top + r.height / 2,
            ),
          );
        }),
      "The primary action is covered",
    )
    .toBe(true);
}
async function checkWidth(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, "Unexpected horizontal scroll").toBeLessThanOrEqual(1);
}
async function choose(page: Page, region: string, city: string) {
  await page.locator(".regionRow").filter({ hasText: region }).first().tap();
  await expect(
    page.getByRole("heading", { name: "Выберите город" }),
  ).toBeVisible();
  await page.locator(".regionRow").filter({ hasText: city }).first().tap();
}
async function demoTrip(page: Page) {
  await page.goto(demo);
  await expect(
    page.getByText("Демо — не используйте для поездок"),
  ).toBeVisible();
  await choose(page, "Тестовая область", "Прибрежный");
  await expect(page.locator(".fuels [aria-pressed=true]")).toHaveCount(0);
  await button(page, "АИ-95").tap();
  await expect(page.locator("article .AVAILABLE")).toBeVisible();
}
async function noWebGL(page: Page) {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value: function (type: string, ...args: unknown[]) {
        if (type.includes("webgl")) return null;
        return Reflect.apply(original, this, [type, ...args]);
      },
    });
  });
}
async function audit(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const problems = violations
    .filter((v) => v.impact === "critical" || v.impact === "serious")
    .map((v) => ({
      rule: v.id,
      nodes: v.nodes.map((n) => [n.target, n.failureSummary]),
    }));
  expect.soft(problems).toEqual([]);
}

for (const [width, height] of sizes) {
  test(
    "mobile " + width + "×" + height + " first and repeat visit",
    async ({ page, browserName, context }) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.setViewportSize({ width, height });
      const visual =
        browserName === "chromium" && [360, 390, 1440].includes(width);
      if (!visual && width !== 390) await noWebGL(page);
      await context.grantPermissions(["geolocation"]);
      await context.setGeolocation({
        latitude: 59.94,
        longitude: 30.32,
        accuracy: 20,
      });
      await demoTrip(page);
      await checkWidth(page);
      const route = button(page, "Маршрут");
      await visibleButton(route);
      if (visual || width === 390 || width === 320 || width === 844) {
        await shot(page, browserName + "-" + width + "-demo");
        if (visual && width === 390) await audit(page);
      }
      await visibleButton(route);
      await route.tap();
      await expect(button(page, "Завершить поездку")).toBeVisible();
      await checkWidth(page);
      if (width === 390) {
        await shot(page, browserName + "-trip");
        await button(page, "Завершить поездку").tap();
        await expect(page.getByLabel("Вид топлива")).toHaveValue("ai95");
        await shot(page, browserName + "-report");
        await button(page, "Да").tap();
        await expect(page.getByText("Спасибо за отчёт")).toBeVisible();
        await button(page, "Готово").tap();
      } else await button(page, "Отменить поездку").tap();
      await page.reload();
      await expect(button(page, "АИ-95")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await visibleButton(route);
      expect(errors).toEqual([]);
    },
  );
}

test("smoke region, city, manual search, filters, location denied, external navigator", async ({
  page,
  browserName,
}) => {
  await noWebGL(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", {
      value: {
        getCurrentPosition: (_success: unknown, deny: () => void) => deny(),
      },
    });
  });
  await page.goto("/");
  await button(page, "Определить моё местоположение").tap();
  await expect(page.getByText(/Геолокация недоступна/)).toBeVisible();
  const input = page.getByPlaceholder("Поиск региона или города");
  await input.fill("Париж");
  await input.press("Escape");
  await choose(page, "Иль-де-Франс", "Париж");
  await button(page, "SP95").tap();
  await expect(
    page.getByText("Сейчас нет подтверждённых данных"),
  ).toBeVisible();
  await expect(page.getByText(/Карта недоступна/)).toBeVisible();
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
  if (browserName === "chromium") await shot(page, "unknown-list");
  await button(page, "Фильтры").tap();
  await page.getByLabel("Подтверждённые").check();
  await expect(page.getByText(/По вашему запросу АЗС/)).toBeVisible();
  if (browserName === "chromium") await shot(page, "filters");
  await button(page, "Сбросить фильтры").first().tap();
  await button(page, "Фильтры").tap();
  await page.getByPlaceholder("Название или адрес АЗС").fill("Bailleul");
  await expect(page.locator(".station")).toHaveCount(1);
  if (browserName === "chromium") await shot(page, "address");
  await page.locator(".station").first().tap();
  await expect(page.locator("article")).toContainText("Наличие неизвестно");
  await checkWidth(page);
  const outbound =
    /^https:\/\/(www\.google\.com\/maps\/dir\/|maps\.apple\.com\/\?)/;
  await page.route(outbound, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: "<p>Navigation intercepted</p>",
    }),
  );
  const request = page.waitForRequest(outbound, { timeout: 10_000 });
  await button(page, "Маршрут").tap();
  const target = new URL((await request).url());
  expect(
    target.searchParams.get("destination") || target.searchParams.get("daddr"),
  ).toBe("48.861,2.341");
  await expect(page.getByText("Navigation intercepted")).toBeVisible();
  await page.goBack();
  await expect(button(page, "Завершить поездку")).toBeVisible();
  await button(page, "Завершить поездку").tap();
  await button(page, "Не проверял").tap();
  await button(page, "Париж").tap();
  await choose(page, "Москва", "Москва");
  await expect(button(page, "АИ-95")).toBeVisible();
  await expect(page.locator(".fuels [aria-pressed=true]")).toHaveCount(0);
});

test("in-flight expiry without polling, resume, conflict and offline", async ({
  page,
  context,
  browserName,
}) => {
  await noWebGL(page);
  await context.tracing.start({
    screenshots: true,
    snapshots: true,
    sources: false,
  });
  let conflict = false;
  await page.route("**/api/v1/stations?**", async (route) => {
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    const data: Snapshot = await result.json();
    for (const item of data.items)
      if (item.status === "AVAILABLE") {
        if (conflict) {
          item.status = "CONFLICTING";
          item.version = "qa-conflict";
        } else
          item.valid_until = new Date(
            Date.parse(data.server_time) + 4500,
          ).toISOString();
      }
    await route.fulfill({ response: result, json: data });
  });
  await demoTrip(page);
  await button(page, "Маршрут").tap();
  await expect(button(page, "Завершить поездку")).toBeVisible();
  await expect(page.locator("article")).toContainText("Данные устарели");
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
  await expect(page.getByText(/Данные изменились/)).toBeVisible();
  if (browserName === "chromium") await shot(page, "expired");
  await context.setOffline(true);
  await expect(page.getByText(/Нет связи/)).toBeVisible();
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
  if (browserName === "chromium") await shot(page, "offline");
  conflict = true;
  await context.setOffline(false);
  await expect(page.locator("article")).toContainText("Данные расходятся");
  if (browserName === "chromium") await shot(page, "conflict");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.locator("article")).toContainText("Данные расходятся");
  await context.tracing.stop({
    path: "docs/traces/" + browserName + "-demo.zip",
  });
});

test("cold start, delayed data and dark theme", async ({
  page,
  browserName,
}) => {
  let ready: () => void;
  const gate = new Promise<void>((resolve) => {
    ready = resolve;
  });
  await page.route("**/api/v1/cities", async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByText("Загружаем регионы…")).toBeVisible();
  if (browserName === "chromium") await shot(page, "cold");
  ready!();
  await expect(
    page.getByRole("heading", { name: "Выберите регион" }),
  ).toBeVisible();
  await checkWidth(page);
  if (browserName === "chromium") {
    await audit(page);
    await shot(page, "region");
    await button(page, "Тёмная тема").tap();
    await audit(page);
    await shot(page, "dark");
  }
  await page.locator(".regionRow").filter({ hasText: "Москва" }).first().tap();
  await expect(
    page.getByRole("heading", { name: "Выберите город" }),
  ).toBeVisible();
  if (browserName === "chromium") await shot(page, "city");
  await page.locator(".regionRow").filter({ hasText: "Москва" }).first().tap();
  await expect(page.getByText("Выберите вид топлива")).toBeVisible();
  await checkWidth(page);
  if (browserName === "chromium") await shot(page, "fuel");
});
for (const role of ["operator", "admin"]) {
  test("office " + role, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium");
    await page.goto(demo + "/" + role);
    await page
      .locator("input[type=password]")
      .fill(
        (role === "admin" ? process.env.QA_ADMIN : process.env.QA_OPERATOR)!,
      );
    await button(page, "Войти").tap();
    await expect(button(page, "Выйти")).toBeVisible();
    await checkWidth(page);
    await shot(page, role);
    await button(page, "Выйти").tap();
    await expect(page.locator("input[type=password]")).toHaveValue("");
  });
}
