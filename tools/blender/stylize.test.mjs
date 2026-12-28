import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { srgbToLab } from "../../packages/shared/color.ts";
import { decodeImage } from "../building-description/validate.mjs";
import {
  modelPaletteQuantizer,
  paletteQuantizer,
  stylizePixel,
} from "./stylize.mjs";

test("model palette preserves light frame contrast without changing other colors", async () => {
  const { data: palette } = await decodeImage(
    "core.png",
    await readFile(new URL("../../assets/palette/core.png", import.meta.url)),
  );
  const nearest = paletteQuantizer(palette);
  const frame = [255, 246, 223];
  const other = [50, 99, 119];
  const lightness = (index) =>
    srgbToLab([...palette.subarray(index * 4, index * 4 + 3)])[0];

  for (const wall of [[243, 223, 188], [248, 230, 200]]) {
    assert.equal(nearest(wall), nearest(frame));
    const colors = [
      { role: "wall_main", rgb: wall },
      { role: "frame", rgb: frame },
      { role: "glass", rgb: other },
    ];
    const quantize = modelPaletteQuantizer(palette, colors);
    assert.equal(quantize(wall), nearest(wall));
    assert.equal(quantize(other), nearest(other));
    const wallShades = [quantize(wall), stylizePixel(quantize(wall), 0, 0)];
    const frameShades = [quantize(frame), stylizePixel(quantize(frame), 0, 0)];
    assert.ok(
      Math.min(...frameShades.map(lightness)) >
        Math.max(...wallShades.map(lightness)),
    );
    assert.equal(quantize(frame), modelPaletteQuantizer(palette, colors)(frame));

    const ambiguous = modelPaletteQuantizer(palette, [
      ...colors,
      { role: "roof", rgb: frame },
    ]);
    assert.equal(ambiguous(frame), nearest(frame));
  }
});
