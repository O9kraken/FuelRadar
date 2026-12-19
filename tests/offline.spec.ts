import { test, expect } from "@playwright/test";

test.use({ serviceWorkers: "allow", viewport: { width: 320, height: 568 } });

test("installed app shell survives offline reload without stale availability", async ({
  page, context,
}) => {
  await page.goto("http://127.0.0.1:4192/");
  await page.locator(".regionRow").filter({ hasText: "Тестовая область" }).tap();
  await page.locator(".regionRow").filter({ hasText: "Прибрежный" }).tap();
  await page.getByRole("button", { name: "АИ-95", exact: true }).tap();
  await expect(page.locator("article .AVAILABLE")).toBeVisible();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const urls = await page.evaluate(async () => {
    const keys = await caches.keys();
    const cache = await caches.open(keys.find(k => k.startsWith("fuelradar-"))!);
    return (await cache.keys()).map(req => new URL(req.url).pathname);
  });
  expect(urls).toContain("/");
  expect(urls.some(path => path.startsWith("/api"))).toBe(false);
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Нет связи. Показан сохранённый каталог")).toBeVisible();
  await expect(page.locator(".city")).toContainText("Прибрежный");
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.locator("article .AVAILABLE")).toBeVisible();
});
