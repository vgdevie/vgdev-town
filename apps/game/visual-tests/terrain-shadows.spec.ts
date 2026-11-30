import { expect, test } from "@playwright/test";

test("the quay fixture renders its water-facing wall and parapet", async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/?test=quay");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  await expect(page.locator("canvas")).toBeVisible();
  const image = await page.screenshot();
  await testInfo.attach("quay-wall-and-parapet", {
    body: image,
    contentType: "image/png",
  });
  expect(image.byteLength).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("sharp cliffs are textured and hard shadows darken the surrounding terrain", async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto("/?test=cliff_corners");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const off = await page.screenshot();
  await page.goto("/?test=cliff_corners&shadows=on");
  await expect(page.locator("#app")).toHaveAttribute(
    "data-test-ready",
    "true",
    { timeout: 60000 },
  );
  const compare = async () => {
    const on = await page.screenshot();
    const counts = await page.evaluate(
      async ([off, on]) => {
        const read = async (base64: string) => {
          const image = await createImageBitmap(
            await (await fetch(`data:image/png;base64,${base64}`)).blob(),
          );
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Missing image comparison context");
          context.drawImage(image, 0, 0);
          image.close();
          return context.getImageData(0, 0, canvas.width, canvas.height);
        };
        const [beforeImage, afterImage] = await Promise.all([
          read(off),
          read(on),
        ]);
        const before = beforeImage.data;
        const after = afterImage.data;
        let darker = 0;
        let brighter = 0;
        let rock = 0;
        const rockColors = new Set<string>();
        for (let pixel = 0; pixel < before.length; pixel += 4) {
          const difference =
            before[pixel] +
            before[pixel + 1] +
            before[pixel + 2] -
            after[pixel] -
            after[pixel + 1] -
            after[pixel + 2];
          if (difference > 60) darker++;
          if (difference < -60) brighter++;
          if (
            (pixel / 4) % beforeImage.width > beforeImage.width / 4 &&
            (pixel / 4) % beforeImage.width < (beforeImage.width * 3) / 4 &&
            Math.floor(pixel / 4 / beforeImage.width) >
              beforeImage.height / 3 &&
            Math.floor(pixel / 4 / beforeImage.width) <
              (beforeImage.height * 3) / 4 &&
            before[pixel] > 30 &&
            Math.abs(before[pixel] - before[pixel + 1]) < 20 &&
            Math.abs(before[pixel + 1] - before[pixel + 2]) < 20
          ) {
            rock++;
            rockColors.add(
              `${before[pixel]},${before[pixel + 1]},${before[pixel + 2]}`,
            );
          }
        }
        return { darker, brighter, rock, rockColors: rockColors.size };
      },
      [off.toString("base64"), on.toString("base64")],
    );
    return { counts, on };
  };
  const { counts, on } = await compare();
  await testInfo.attach("cliffs-without-shadows", {
    body: off,
    contentType: "image/png",
  });
  await testInfo.attach("cliffs-with-shadows", {
    body: on,
    contentType: "image/png",
  });
  expect(errors).toEqual([]);
  expect(counts.darker).toBeGreaterThan(500);
  expect(counts.brighter).toBeLessThan(50);
  expect(counts.darker).toBeLessThan(25000);
  expect(counts.rock).toBeGreaterThan(100);
  expect(counts.rockColors).toBeGreaterThan(3);
});

test("terrain shadows shade smooth hill slopes and keep flat ground", async ({
  page,
}) => {
  test.setTimeout(60000);
  const capture = async (query: string) => {
    await page.goto(`/?test=chunk_seams${query}`);
    await expect(page.locator("#app")).toHaveAttribute(
      "data-test-ready",
      "true",
      { timeout: 60000 },
    );
    return (await page.screenshot()).toString("base64");
  };
  const off = await capture("");
  const on = await capture("&shadows=on");
  const counts = await page.evaluate(
    async ([off, on]) => {
      const read = async (base64: string) => {
        const image = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${base64}`)).blob(),
        );
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Missing image comparison context");
        context.drawImage(image, 0, 0);
        image.close();
        return context.getImageData(0, 0, canvas.width, canvas.height);
      };
      const [before, after] = await Promise.all([read(off), read(on)]);
      let darker = 0;
      let brighter = 0;
      let cornerChanged = 0;
      for (let pixel = 0; pixel < before.data.length; pixel += 4) {
        const difference =
          after.data[pixel] +
          after.data[pixel + 1] +
          after.data[pixel + 2] -
          before.data[pixel] -
          before.data[pixel + 1] -
          before.data[pixel + 2];
        if (difference < -30) darker++;
        if (difference > 30) brighter++;
        const x = (pixel / 4) % before.width;
        const y = Math.floor(pixel / 4 / before.width);
        if (x < before.width / 8 && y > before.height / 3 && difference !== 0)
          cornerChanged++;
      }
      return { darker, brighter, cornerChanged };
    },
    [off, on],
  );
  expect(counts.darker).toBeGreaterThan(2000);
  expect(counts.brighter).toBeGreaterThan(2000);
  expect(counts.cornerChanged).toBe(0);
});

test("the graphics shadow toggle applies without reload and is saved", async ({
  page,
}) => {
  await page.goto("/");
  const graphics = page.getByRole("region", { name: "Graphics (technical)" });
  await graphics.locator("summary").click();
  const shadows = graphics.getByLabel("Terrain shadows", { exact: true });
  await expect(shadows).not.toBeChecked();
  await shadows.check();
  const saved = () =>
    page.evaluate(() => {
      const raw = localStorage.getItem("vgdev.graphics-settings");
      if (!raw) throw new Error("Graphics settings were not saved");
      return JSON.parse(raw).shadows;
    });
  await expect.poll(saved).toBe(true);
  await shadows.uncheck();
  await expect.poll(saved).toBe(false);
  const quality = graphics.getByLabel("Shadow quality (map resolution)");
  await quality.selectOption("2048");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("vgdev.graphics-settings");
        if (!raw) throw new Error("Graphics settings were not saved");
        return JSON.parse(raw).shadowMapSize;
      }),
    )
    .toBe(2048);
  await expect(
    graphics.getByRole("button", { name: "Reload", exact: true }),
  ).not.toBeVisible();
  await page.reload();
  await graphics.locator("summary").click();
  await expect(quality).toHaveValue("2048");
});
