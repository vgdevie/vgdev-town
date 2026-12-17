import { nearestPaletteIndex } from "../../packages/shared/color.ts";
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
