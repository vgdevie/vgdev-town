import { test, expect } from "@playwright/test";
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js/index-native.js";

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

test("card form applies an agent suggestion without saving it", async ({ page }) => {
  await page.goto("/");
  await page.locator('.card[data-slug="school_large"]').click();
  await page.locator(".suggestion summary").click();
  await page.getByRole("textbox", { name: "Agent suggestion" }).fill(
    JSON.stringify({ floors: 5, workers: { medium: 70 }, growable: false }),
  );
  await page.getByRole("button", { name: "Apply to form" }).click();
  await expect(page.locator('[data-path="floors"]')).toHaveValue("5");
  await expect(page.locator('[data-path="trip_profile.jobs"]')).toHaveAttribute("placeholder", "70");
  await page.locator('input[data-path="influence.0.radius_tiles"]').fill("25");
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  const draft = JSON.parse(await page.locator("#json-editor").inputValue());
  expect(draft.workers).toEqual({ medium: 70 });
  expect(draft.influence[0]).toMatchObject({ kind: "service", radius_tiles: 25, capacity: 900 });
});

test("catalog copies the latest Blender prompt and reports clipboard errors", async ({ page }) => {
  let version = "first prompt";
  await page.route("**/api/blender-prompt", (route) =>
    route.fulfill({ json: { text: version } }),
  );
  await page.addInitScript(() => {
    window.copiedPrompt = "";
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => { window.copiedPrompt = text; } },
      configurable: true,
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Blender agent prompt" }).click();
  await expect(page.getByLabel("Blender agent prompt")).toHaveValue("first prompt");
  version = "updated prompt";
  await page.getByRole("button", { name: "Copy prompt" }).click();
  await expect(page.getByRole("status")).toHaveText("Prompt copied.");
  expect(await page.evaluate(() => window.copiedPrompt)).toBe("updated prompt");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error("Permission denied"); };
  });
  await page.getByRole("button", { name: "Copy prompt" }).click();
  await expect(page.getByRole("status")).toContainText("Permission denied");
  await expect(page.getByLabel("Blender agent prompt")).toHaveValue("updated prompt");
});

test("catalog reports prompt loading errors", async ({ page }) => {
  await page.route("**/api/blender-prompt", (route) =>
    route.fulfill({ status: 500, json: { message: "Prompt unavailable" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Blender agent prompt" }).click();
  await expect(page.getByRole("status")).toContainText("Prompt unavailable");
  await expect(page.getByRole("button", { name: "Copy prompt" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Download prompt" })).toBeDisabled();
});

test("catalog downloads the latest prompt as a Markdown file", async ({ page }) => {
  let version = "first prompt";
  await page.route("**/api/blender-prompt", (route) =>
    route.fulfill({ json: { text: version } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Blender agent prompt" }).click();
  await expect(page.getByLabel("Blender agent prompt")).toHaveValue("first prompt");
  version = "updated prompt\nwith scripts";
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download prompt" }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe("blender-building-and-lot-prompt.md");
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString("utf8")).toBe(version);
  await expect(page.getByRole("status")).toHaveText("Prompt downloaded.");
  await expect(page.getByLabel("Blender agent prompt")).toHaveValue(version);
});

test("catalog downloads the real agent package with validator files", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Blender agent prompt" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download agent package (.zip)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("blender-agent-package.zip");
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const zip = new ZipReader(new Uint8ArrayReader(Buffer.concat(chunks)));
  const entries = await zip.getEntries();
  expect(entries.map(({ filename }) => filename)).toEqual([
    "prompt.md", "validator/external_check.py", "validator/main.py",
    "validator/check.py", "validator/material_roles.py",
  ]);
  const script = await entries[1].getData(new TextWriter());
  expect(script).toContain("VGDEV_EXTERNAL_CHECK");
  expect(script).not.toContain("__VGDEV_NOTES_SCHEMA__");
  await zip.close();
  await expect(page.getByRole("status")).toHaveText("Agent package downloaded.");
});

test("catalog reports agent package download errors", async ({ page }) => {
  await page.route("**/api/blender-agent-package", (route) =>
    route.fulfill({ status: 500, json: { message: "Validator unavailable" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Blender agent prompt" }).click();
  await page.getByRole("button", { name: "Download agent package (.zip)" }).click();
  await expect(page.getByRole("status")).toContainText("Validator unavailable");
});

test("catalog copies the real prompt into the system clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const prompt = await (await page.request.get("/api/blender-prompt")).json();
  await page.goto("/");
  await page.getByRole("button", { name: "Blender agent prompt" }).click();
  await expect(page.getByLabel("Blender agent prompt")).toHaveValue(prompt.text);
  await page.getByRole("button", { name: "Copy prompt" }).click();
  await expect(page.getByRole("status")).toHaveText("Prompt copied.");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replaceAll("\r\n", "\n")).toBe(prompt.text.replaceAll("\r\n", "\n"));
});
