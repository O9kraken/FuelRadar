import { test, expect } from "@playwright/test";
import type { Snapshot } from "../packages/contracts/index.ts";

test("Preview follows the matched city, including after choosing a region", async ({
  page,
}) => {
  await page.goto("/");
  const region = page.getByPlaceholder("Поиск региона или города");
  await region.fill("Казань");
  await expect(page.locator(".previewTag")).toContainText("Казань");
  await region.fill("Московская область");
  await page.locator(".regionRow").first().click();
  await page.getByPlaceholder("Поиск города").fill("Химки");
  await expect(page.locator(".previewTag")).toContainText("Химки");
  await page.locator(".previewTag").click();
  await expect(page.locator(".city")).toContainText("Химки");
});
test("Report remains tied to the original station when the recommendation expires", async ({
  page,
}) => {
  await page.route("**/api/v1/stations?**", async (route) => {
    const response = await route.fetch();
    const data: Snapshot = await response.json();
    for (const item of data.items)
      if (item.id === "demo-1" && item.status === "AVAILABLE") {
        item.valid_until = new Date(
          Date.parse(data.server_time) + 5300,
        ).toISOString();
      }
    await route.fulfill({ response, json: data });
  });
  await page.goto("http://127.0.0.1:4192/");
  await page.locator(".regionRow").first().click();
  await page.locator(".regionRow").first().click();
  await page.getByRole("button", { name: "АИ-95" }).click();
  await expect(page.locator("article h2")).toHaveText("Север");
  await page.getByRole("button", { name: "Сообщить о заправке" }).click();
  await expect(page.locator("article h2")).toHaveText("Спектр");
  await expect(page.locator("dialog")).toContainText("Север");
  const post = page.waitForRequest(
    (r) => r.url().endsWith("/reports") && r.method() === "POST",
  );
  await page.getByRole("button", { name: "Да", exact: true }).click();
  expect((await post).postDataJSON().station_id).toBe("demo-1");
  await expect(page.getByText("Спасибо за отчёт")).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});
