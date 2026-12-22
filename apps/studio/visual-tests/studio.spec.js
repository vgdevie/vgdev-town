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

test("studio card renders Babylon model, LOD and influence radius", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Card", exact: true }).click();
  await expect(page.locator("#studio-canvas")).toBeVisible();
  await expect(page.locator("#viewer-loading")).toBeHidden({ timeout: 20000 });
  await expect(page.locator("#viewer-loading")).not.toHaveClass(/error/);
  await expect(page.getByRole("button", { name: "LOD1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "LOD1", exact: true }).click();
  await expect(page.locator("#lod-info")).toContainText("LOD1");
  await expect(page.locator("#prop-info")).toBeVisible();
  const radius = page.locator('input[data-path^="influence."][data-path$=".radius_tiles"]');
  if (await radius.count()) {
    await radius.first().fill("21");
  }
  await page.screenshot({ path: "screenshots/school-card.png", fullPage: true });
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(page.locator(".compare-canvas")).toHaveCount(2);
  await page.screenshot({ path: "screenshots/comparison.png", fullPage: true });
});
