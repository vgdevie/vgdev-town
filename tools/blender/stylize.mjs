import {
  ciede2000,
  nearestPaletteIndex,
  srgbToLab,
} from "../../packages/shared/color.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

export function paletteQuantizer(palette) {
  const cache = new Map();
  return (rgb) => {
    const key = rgb.join(",");
    if (!cache.has(key))
      cache.set(key, nearestPaletteIndex(palette, rgb).index);
    return cache.get(key);
  };
}

export function modelPaletteQuantizer(palette, colors) {
  const quantize = paletteQuantizer(palette);
  const entries = colors.map(({ role, rgb }) => ({
    role,
    rgb,
    key: rgb.join(","),
    lab: srgbToLab(rgb),
    index: quantize(rgb),
  }));
  const paletteLabs = Array.from({ length: palette.length / 4 }, (_, index) =>
    srgbToLab([...palette.subarray(index * 4, index * 4 + 3)]),
  );
  const replacements = new Map();
  for (const frame of entries.filter(({ role }) => role === "frame")) {
    if (entries.some(({ role, key }) => role !== "frame" && key === frame.key))
      continue;
    const walls = entries.filter(
      ({ role, index, lab }) =>
        (role === "wall_main" || role === "wall_accent") &&
        index === frame.index &&
        lab[0] < frame.lab[0],
    );
    if (!walls.length) continue;
    const wallLightness = Math.max(
      paletteLabs[frame.index][0],
      paletteLabs[stylizePixel(frame.index, 0, 0)][0],
    );
    let best = Infinity;
    for (let index = 0; index < paletteLabs.length; index++) {
      if (
        Math.min(
          paletteLabs[index][0],
          paletteLabs[stylizePixel(index, 0, 0)][0],
        ) <= wallLightness
      )
        continue;
      const distance = ciede2000(frame.lab, paletteLabs[index]);
      if (distance < best) {
        best = distance;
        replacements.set(frame.key, index);
      }
    }
  }
  return (rgb) => replacements.get(rgb.join(",")) ?? quantize(rgb);
}

export function stylizePixel(index, x, y) {
  const { coreColorCount, coreRampCount } = GAME_CONSTANTS.palette;
  const { paletteShadeStep, noiseDenominator, solidPatchPixels } =
    GAME_CONSTANTS.buildingTextures;
  const ramp = coreColorCount / coreRampCount;
  const noise = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
  // Guarantee a shaded texel in any 4×4 flat patch; scatter additional grain.
  if (
    (x % solidPatchPixels !== 0 || y % solidPatchPixels !== 0) &&
    noise % noiseDenominator !== 0
  )
    return index;
  const shade = index % ramp;
  return shade < ramp - paletteShadeStep
    ? index + paletteShadeStep
    : index - paletteShadeStep;
}
