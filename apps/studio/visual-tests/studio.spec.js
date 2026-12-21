import { test, expect } from "@playwright/test";

test("studio opens catalog, table, card and JSON screens", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Catalog" })).toBeVisible();
  await expect(page.getByText("Large School")).toBeVisible();
  await page.screenshot({ path: "screenshots/catalog.png", fullPage: true });
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Property table" })).toBeVisible();
  await expect(page.locator("table")).toBeVisible();
  await page.screenshot({ path: "screenshots/table.png", fullPage: true });
  await page.getByRole("button", { name: "Card", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Building card" })).toBeVisible();
  await page.screenshot({ path: "screenshots/card.png", fullPage: true });
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  await expect(page.locator("#json-editor")).toBeVisible();
  await page.screenshot({ path: "screenshots/json.png", fullPage: true });
});
