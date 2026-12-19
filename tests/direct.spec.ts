import { test, expect } from "@playwright/test";
import type { Snapshot } from "../packages/contracts/index.ts";

test.use({ viewport: { width: 320, height: 568 } });
test("At 320px official contacts precede navigation without a live feed", async ({
  page,
}) => {
  await page.route("https://**/*", (route) => route.abort());
  for (const [station, contact, href] of [
    [
      "ru-osm-node-306025583",
      "Карта АТАН",
      "https://fuel-status.atan.ru/map?fuel=a95",
    ],
    ["ru-osm-node-796952444", "Поддержка ТЭС", "tel:+79788322277"],
  ]) {
    await page.goto("/?city=ru-sevastopol&fuel=ai95&station=" + station);
    const card = page.locator("article.detail");
    const link = card.getByRole("link", { name: contact });
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toBeInViewport({ ratio: 0.95 });
    await expect(card.locator(".AVAILABLE")).toHaveCount(0);
    if (contact.includes("ТЭС")) await expect(card).toContainText("ограничила");
  }
});
test("A direct closure offers another station and never launches a trip", async ({
  page,
}) => {
  await page.route("https://**/*", (route) => route.abort());
  await page.route("**/api/v1/stations?**", async (route) => {
    const response = await route.fetch();
    const json: Snapshot = await response.json();
    expect(json.demo).toBe(true);
    const item = json.items.find((s) => s.id === "demo-1")!;
    Object.assign(item, {
      status: "CLOSED",
      source_kind: "api",
      source_network: "tes",
      observed_at: json.server_time,
      valid_until: new Date(
        Date.parse(json.server_time) + 120000,
      ).toISOString(),
      price: null,
      queue: null,
    });
    await route.fulfill({ response, json });
  });
  await page.goto(
    "http://127.0.0.1:4192/?city=demo-bay&fuel=ai95&station=demo-1",
  );
  const card = page.locator("article.detail");
  await expect(card.locator(".CLOSED")).toContainText("ТЭС");
  await expect(card.getByRole("button", { name: "Маршрут" })).toHaveCount(0);
  await card.getByRole("button", { name: "Другие АЗС" }).tap();
  await expect(page.locator("button.station").first()).toBeVisible();
});
