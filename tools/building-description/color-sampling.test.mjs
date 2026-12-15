import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import {
  ciede2000,
  medianRgb,
  nearestPaletteIndex,
  srgbToLab,
} from "../../packages/shared/color.ts";
import {
  parseRegions,
  sampleReferenceColors,
  sampleRegion,
} from "./color-sampling.mjs";

const root = resolve(import.meta.dirname, "../..");

test("CIEDE2000 and median region use known synthetic colors", async (t) => {
  assert.equal(ciede2000(srgbToLab([120, 60, 30]), srgbToLab([120, 60, 30])), 0);
  assert.deepEqual(medianRgb([[10, 20, 30], [110, 120, 130], [210, 220, 230]]), [
    110,
    120,
    130,
  ]);

  const directory = await mkdtemp(join(tmpdir(), "building-color-samples-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = Buffer.alloc(5 * 5 * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = 120;
    data[offset + 1] = 60;
    data[offset + 2] = 30;
    data[offset + 3] = 255;
  }
  const image = { width: 5, height: 5, data };
  assert.deepEqual(sampleRegion(image, [1, 1, 3, 3]), [120, 60, 30]);

  const palette = PNG.sync.read(
    await readFile(join(root, "assets/palette/core.png")),
  ).data;
  const exactIndex = [...palette].length / 4;
  assert.ok(exactIndex >= 128);
  const match = nearestPaletteIndex(palette, [120, 60, 30]);
  assert.equal(
    ciede2000(
      srgbToLab([120, 60, 30]),
      srgbToLab([
        palette[match.index * 4],
        palette[match.index * 4 + 1],
        palette[match.index * 4 + 2],
      ]),
    ),
    match.deltaE,
  );
});

test("CLI region parser and evidence writer produce indexed samples", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "building-color-workspace-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = join(directory, "workspace");
  await mkdir(join(folder, "input"), { recursive: true });
  const imageBytes = PNG.sync.write({
    width: 4,
    height: 4,
    data: Buffer.from(
      Array.from({ length: 16 }, () => [200, 210, 220, 255]).flat(),
    ),
  });
  await writeFile(join(folder, "input", "ref.png"), imageBytes);
  await writeFile(
    join(folder, "input", "source.json"),
    JSON.stringify({
      images: [
        {
          file: "ref.png",
          sha256: (await import("node:crypto")).createHash("sha256").update(imageBytes).digest("hex"),
        },
      ],
    }),
  );
  const regions = parseRegions(["panel:0,0,4,4"]);
  const palettePath = join(root, "assets/palette/core.png");
  const sampled = await sampleReferenceColors({
    folder,
    regions,
    palettePath,
    evidenceVersion: "v1",
  });
  assert.deepEqual(sampled.samples[0].rgb, [200, 210, 220]);
  assert.deepEqual(sampled.evidence.samples.panel.rgb, [200, 210, 220]);
  assert.ok(Number.isInteger(sampled.samples[0].paletteIndex));
  assert.equal(
    (await readFile(join(folder, "evidence_v1.json"), "utf8")).includes(
      '"panel"',
    ),
    true,
  );
  assert.equal(
    (await readFile(join(folder, "evidence.json"), "utf8")).includes(
      '"panel"',
    ),
    true,
  );
});
