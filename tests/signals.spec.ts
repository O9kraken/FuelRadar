import { test, expect } from "@playwright/test";
test("Crimea source links, exact product, no green promotion and independent expiry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("**/api/v1/cities", async (r) => {
    const res = await r.fetch();
    await r.fulfill({
      response: res,
      json: { ...(await res.json()), notes: true },
    });
  });
  await page.route("**/api/v1/signals?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const now = Date.now();
    await route.fulfill({
      json: {
        city: params.get("city"),
        fuel: params.get("fuel"),
        server_time: new Date(now).toISOString(),
        notes: [
          {
            external_id: 123,
            station_id: "ru-osm-way-98105479",
            fuel_id: "ai95",
            reported: true,
            origin: "parser",
            observed_at: new Date(now - 900000).toISOString(),
            expires_at: new Date(now + 4900).toISOString(),
          },
        ],
      },
    });
  });
  await page.goto("/?city=ru-simferopol");
  await page.getByRole("button", { name: "АИ-95", exact: true }).tap();
  const summary = page.locator(".summary");
  await expect(summary).toContainText("АИ-95 · наличие отмечали на 1 АЗС");
  await expect(page.getByRole("link", { name: "Карта АТАН" })).toHaveAttribute(
    "href",
    "https://fuel-status.atan.ru/map?fuel=a95",
  );
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
  if (
    !(await page
      .locator(".explore")
      .evaluate((e) => e.classList.contains("listing")))
  )
    await page.locator(".toggle").tap();
  await expect(page.locator(".station").first()).toContainText(
    "АИ-95 · отмечали наличие",
  );
  await page.locator(".station").first().tap();
  await expect(page.getByText("Карточка Минтопэнерго")).toHaveAttribute(
    "href",
    /azsId=b2fa2a8f/,
  );
  await expect(page.locator("article .externalNote")).toContainText(
    "Автоматическая отметка",
  );
  await expect(page.locator("article .AVAILABLE")).toHaveCount(0);
  await expect(page.locator("article .UNKNOWN")).toHaveCount(0);
  await expect(page.locator("article time")).toContainText("15 мин назад");
  await expect(page.locator("article .externalNote")).toHaveCount(0, {
    timeout: 8500,
  });
  await page.getByRole("button", { name: "АИ-92", exact: true }).tap();
  await expect(page.locator("article .UNKNOWN")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Карта АТАН" })).toHaveAttribute(
    "href",
    "https://fuel-status.atan.ru/map?fuel=a92",
  );
  await expect(page.locator(".externalNote")).toHaveCount(0);
  await expect(page.locator(".AVAILABLE")).toHaveCount(0);
});
