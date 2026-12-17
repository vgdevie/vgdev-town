import type { BuildingDescription, Facade } from "./description.ts";
import { GAME_CONSTANTS } from "../shared/constants.ts";
import { nearestPaletteIndex as nearestPaletteIndexLab } from "../shared/color.ts";
import {
  facadeModuleFor,
  parseFacadePattern,
  resolveMassFacade,
  visibleTokens,
} from "./pattern.ts";

export interface FacadeModule {
  readonly id: string;
  readonly type: string;
  readonly materialId?: string;
  /** `tile` repeats the module over the whole bay instead of centring one copy. */
  readonly fit?: "center" | "tile";
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly emissive: Uint8Array;
  readonly colorSlots: Readonly<
    Record<
      string,
      {
        readonly basePaletteIndex: number;
        readonly paletteIndices: readonly number[];
        readonly colorProperty?: "material";
      }
    >
  >;
}

export interface FacadeRegion {
  readonly mass: string;
  readonly facade: "n" | "e" | "s" | "w";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FacadeAtlas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly emissive: Uint8Array;
  readonly regions: readonly FacadeRegion[];
}

export interface BakedFacadeImage {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly emissive: Uint8Array;
}

export function downsampleFacadeAtlas(
  atlas: FacadeAtlas,
  factor: number,
): Pick<FacadeAtlas, "width" | "height" | "pixels" | "emissive"> {
  if (!Number.isInteger(factor) || factor < 1) {
    throw new RangeError("Facade atlas downsample factor must be positive");
  }
  const width = Math.max(1, Math.floor(atlas.width / factor));
  const height = Math.max(1, Math.floor(atlas.height / factor));
  const pixels = new Uint8Array(width * height);
  const emissive = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(
      atlas.height - 1,
      Math.floor((y + 0.5) * (atlas.height / height)),
    );
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(
        atlas.width - 1,
        Math.floor((x + 0.5) * (atlas.width / width)),
      );
      const sourceIndex = sourceY * atlas.width + sourceX;
      const destinationIndex = y * width + x;
      pixels[destinationIndex] = atlas.pixels[sourceIndex];
      emissive[destinationIndex] = atlas.emissive[sourceIndex];
    }
  }
  return { width, height, pixels, emissive };
}

export interface FacadeEvidence {
  readonly samples?: Readonly<
    Record<string, { readonly rgb: readonly [number, number, number] }>
  >;
}

const facadeSides = ["n", "e", "s", "w"] as const;
const transparent = 255;
const atlasPadding = GAME_CONSTANTS.buildingTextures.atlasPaddingPixels;
const paletteRampWidth =
  GAME_CONSTANTS.palette.coreColorCount / GAME_CONSTANTS.palette.coreRampCount;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
}

function hashAt(seed: number, x: number, y: number): number {
  let value = Math.imul(seed ^ x, 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = Math.imul(value ^ y, 0x45d9f3b);
  return (value ^ (value >>> 16)) >>> 0;
}

function paletteColor(
  palette: Uint8Array,
  index: number,
): readonly [number, number, number] {
  const offset = index * 4;
  return [palette[offset], palette[offset + 1], palette[offset + 2]];
}

function nearestPaletteIndex(
  palette: Uint8Array,
  rgb: readonly [number, number, number],
): number {
  return nearestPaletteIndexLab(palette, [rgb[0], rgb[1], rgb[2]]).index;
}

function shadeIndex(index: number, delta: number): number {
  const ramp = Math.floor(index / paletteRampWidth);
  const shade = Math.max(
    0,
    Math.min(paletteRampWidth - 1, (index % paletteRampWidth) + delta),
  );
  return ramp * paletteRampWidth + shade;
}

function resolveMaterial(
  facade: Facade,
  description: BuildingDescription,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
): number {
  if (!facade.material) throw new Error("Facade has no material reference");
  const color = description.colors[facade.material];
  if (!color) {
    throw new Error(`Facade material "${facade.material}" has no color entry`);
  }
  if (color.palette !== undefined) {
    return color.palette;
  }
  if (color.sample !== undefined) {
    const sample = evidence?.samples?.[color.sample];
    if (!sample) {
      throw new Error(`Facade color sample "${color.sample}" is unavailable`);
    }
    return nearestPaletteIndex(palette, sample.rgb);
  }
  throw new Error(`Facade material "${facade.material}" has no palette color`);
}

function recolorModulePixel(
  module: FacadeModule,
  index: number,
  materialIndex: number,
  palette: Uint8Array,
): number {
  for (const slot of Object.values(module.colorSlots)) {
    if (!slot.paletteIndices.includes(index)) continue;
    if (slot.colorProperty !== "material") return index;
    const sourceBase = paletteColor(palette, slot.basePaletteIndex);
    const sourceColor = paletteColor(palette, index);
    const targetBase = paletteColor(palette, materialIndex);
    return nearestPaletteIndex(palette, [
      Math.max(
        0,
        Math.min(255, targetBase[0] + sourceColor[0] - sourceBase[0]),
      ),
      Math.max(
        0,
        Math.min(255, targetBase[1] + sourceColor[1] - sourceBase[1]),
      ),
      Math.max(
        0,
        Math.min(255, targetBase[2] + sourceColor[2] - sourceBase[2]),
      ),
    ]);
  }
  return index;
}

function drawModule(
  target: Uint8Array,
  emissive: Uint8Array,
  covered: Uint8Array,
  targetWidth: number,
  x: number,
  y: number,
  bayWidth: number,
  floorHeight: number,
  module: FacadeModule,
  materialIndex: number,
  palette: Uint8Array,
): void {
  const cropX = Math.max(0, Math.floor((module.width - bayWidth) / 2));
  const cropY = Math.max(0, Math.floor((module.height - floorHeight) / 2));
  const drawWidth = Math.min(module.width, bayWidth);
  const drawHeight = Math.min(module.height, floorHeight);
  const offsetX = Math.floor((bayWidth - drawWidth) / 2);
  const offsetY = Math.floor((floorHeight - drawHeight) / 2);
  for (let moduleY = 0; moduleY < drawHeight; moduleY += 1) {
    for (let moduleX = 0; moduleX < drawWidth; moduleX += 1) {
      const sourceIndex = (moduleY + cropY) * module.width + moduleX + cropX;
      const paletteIndex = module.pixels[sourceIndex];
      if (paletteIndex === transparent) continue;
      const destinationX = x + offsetX + moduleX;
      const destinationY = y + offsetY + moduleY;
      if (
        destinationX < 0 ||
        destinationX >= targetWidth ||
        destinationY < 0 ||
        destinationY >= target.length / targetWidth
      ) {
        continue;
      }
      const destinationIndex = destinationY * targetWidth + destinationX;
      target[destinationIndex] = recolorModulePixel(
        module,
        paletteIndex,
        materialIndex,
        palette,
      );
      emissive[destinationIndex] = module.emissive[sourceIndex] ? 255 : 0;
      covered[destinationIndex] = 1;
    }
  }
}

/** Repeats a module from the top-left corner of the bay, clipped to the bay. */
function drawTiled(
  target: Uint8Array,
  emissive: Uint8Array,
  covered: Uint8Array,
  targetWidth: number,
  x: number,
  y: number,
  bayWidth: number,
  floorHeight: number,
  module: FacadeModule,
  materialIndex: number,
  palette: Uint8Array,
): void {
  const targetHeight = target.length / targetWidth;
  for (let bayY = 0; bayY < floorHeight; bayY += 1) {
    const destinationY = y + bayY;
    if (destinationY < 0 || destinationY >= targetHeight) continue;
    for (let bayX = 0; bayX < bayWidth; bayX += 1) {
      const destinationX = x + bayX;
      if (destinationX < 0 || destinationX >= targetWidth) continue;
      const sourceIndex =
        (bayY % module.height) * module.width + (bayX % module.width);
      const paletteIndex = module.pixels[sourceIndex];
      if (paletteIndex === transparent) continue;
      const destinationIndex = destinationY * targetWidth + destinationX;
      target[destinationIndex] = recolorModulePixel(
        module,
        paletteIndex,
        materialIndex,
        palette,
      );
      emissive[destinationIndex] = module.emissive[sourceIndex] ? 255 : 0;
      covered[destinationIndex] = 1;
    }
  }
}

function buildFacadeImage(
  description: BuildingDescription,
  massId: string,
  side: (typeof facadeSides)[number],
  width: number,
  height: number,
  modules: Readonly<Record<string, FacadeModule>>,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
  bakedFacades?: Readonly<Record<string, BakedFacadeImage>>,
): { pixels: Uint8Array; emissive: Uint8Array } {
  const mass = description.masses.find(({ id }) => id === massId);
  if (!mass) throw new Error(`Unknown building mass: ${massId}`);
  const { facade, mirrored } = resolveMassFacade(description, mass, side);
  if (facade.source === "baked") {
    const baked = bakedFacades?.[`${massId}:${side}`];
    if (!baked) {
      throw new Error(`Baked facade image is missing for ${massId}:${side}`);
    }
    if (
      baked.width !== width ||
      baked.height !== height ||
      baked.pixels.length !== width * height ||
      baked.emissive.length !== width * height
    ) {
      throw new Error(
        `Baked facade image dimensions do not match ${massId}:${side} (${width}×${height})`,
      );
    }
    return baked;
  }
  const materialIndex = resolveMaterial(facade, description, palette, evidence);
  const bayWidth =
    facade.bay_width_px ?? GAME_CONSTANTS.building.defaultFacadeBayPixels;
  const pixels = new Uint8Array(width * height).fill(materialIndex);
  const emissive = new Uint8Array(width * height);
  const covered = new Uint8Array(width * height);

  const wallModule = Object.values(modules).find(
    (module) => module.type === "wall" && module.materialId === facade.material,
  );
  if (wallModule) {
    for (let y = 0; y < height; y += wallModule.height) {
      for (let x = 0; x < width; x += wallModule.width) {
        drawModule(
          pixels,
          emissive,
          covered,
          width,
          x,
          y,
          Math.min(wallModule.width, width - x),
          Math.min(wallModule.height, height - y),
          wallModule,
          materialIndex,
          palette,
        );
      }
    }
    covered.fill(0);
    emissive.fill(0);
  }

  const groundHeight = mass.ground_floor_height_px ?? mass.floor_height_px;
  const floorPattern = (pattern: string, floor: number) => {
    const parsed = parseFacadePattern(pattern, bayWidth);
    // A wall shorter than the pattern shows its central bays.
    const { tokens, startX } = visibleTokens(
      mirrored ? parsed.reverse() : parsed,
      width,
    );
    const floorHeight =
      floor === 1
        ? groundHeight - (facade.ground_floor?.belt_height_px ?? 0)
        : mass.floor_height_px;
    const floorBase =
      floor === 1 ? 0 : groundHeight + (floor - 2) * mass.floor_height_px;
    const topY = height - floorBase - floorHeight;
    let bayX = startX;
    for (const token of tokens) {
      const moduleId = facadeModuleFor(facade, token.letter);
      const x = bayX;
      bayX += token.width;
      if (moduleId === undefined) continue;
      const module = modules[moduleId];
      if (!module) {
        throw new Error(
          `Facade module "${moduleId}" is missing for token "${token.letter}"`,
        );
      }
      if (module.fit === "tile") {
        drawTiled(
          pixels,
          emissive,
          covered,
          width,
          x,
          topY,
          token.width,
          floorHeight,
          module,
          materialIndex,
          palette,
        );
        continue;
      }
      drawModule(
        pixels,
        emissive,
        covered,
        width,
        x,
        topY,
        token.width,
        floorHeight,
        module,
        materialIndex,
        palette,
      );
    }
  };

  const pattern = facade.pattern ?? "";
  const groundPattern = facade.ground_floor?.pattern ?? pattern;
  for (let floor = 1; floor <= mass.floors; floor += 1) {
    floorPattern(floor === 1 ? groundPattern : pattern, floor);
  }
  if (facade.cornice) {
    const cornice = modules[facade.cornice];
    if (!cornice) {
      throw new Error(`Cornice module "${facade.cornice}" is missing`);
    }
    for (let x = 0; x < width; x += cornice.width) {
      drawModule(
        pixels,
        emissive,
        covered,
        width,
        x,
        0,
        Math.min(cornice.width, width - x),
        Math.min(cornice.height, height),
        cornice,
        materialIndex,
        palette,
      );
    }
  }

  const seed = hashString(`${stableStringify(description)}:${massId}:${side}`);
  for (let x = 0; x < width; x += 1) {
    const top = x;
    if (!covered[top])
      pixels[top] = shadeIndex(
        materialIndex,
        GAME_CONSTANTS.buildingTextures.paletteShadeStep,
      );
  }
  for (let y = 0; y < height; y += 1) {
    for (const x of [0, width - 1]) {
      const sidePixel = y * width + x;
      if (!covered[sidePixel]) {
        pixels[sidePixel] = shadeIndex(
          materialIndex,
          -GAME_CONSTANTS.buildingTextures.paletteShadeStep,
        );
      }
    }
  }
  for (
    let y = 0;
    y < Math.min(GAME_CONSTANTS.buildingTextures.dirtBandPixels, height);
    y += 1
  ) {
    for (let x = 0; x < width; x += 1) {
      const index = (height - 1 - y) * width + x;
      if (!covered[index]) {
        pixels[index] = shadeIndex(
          materialIndex,
          -GAME_CONSTANTS.buildingTextures.dirtShadeStartSteps -
            y * GAME_CONSTANTS.buildingTextures.paletteShadeStep,
        );
      }
    }
  }
  for (let index = 0; index < pixels.length; index += 1) {
    if (covered[index] || emissive[index]) continue;
    const random = hashAt(seed, index % width, Math.floor(index / width));
    if (random % GAME_CONSTANTS.buildingTextures.noiseDenominator === 0) {
      pixels[index] = shadeIndex(
        materialIndex,
        random & 1
          ? GAME_CONSTANTS.buildingTextures.paletteShadeStep
          : -GAME_CONSTANTS.buildingTextures.paletteShadeStep,
      );
    }
  }
  for (let index = 0; index < emissive.length; index += 1) {
    if (!emissive[index]) continue;
    const x = index % width;
    let y = Math.floor(index / width) + 1;
    const length =
      GAME_CONSTANTS.buildingTextures.dripLengthMinPixels +
      (hashAt(seed, x, y) %
        (GAME_CONSTANTS.buildingTextures.dripLengthMaxPixels -
          GAME_CONSTANTS.buildingTextures.dripLengthMinPixels +
          1));
    for (let drop = 0; drop < length && y < height; drop += 1, y += 1) {
      const dropIndex = y * width + x;
      if (!covered[dropIndex] && !emissive[dropIndex]) {
        pixels[dropIndex] = shadeIndex(
          materialIndex,
          -GAME_CONSTANTS.buildingTextures.dripShadeSteps,
        );
      }
    }
  }
  return { pixels, emissive };
}

export function buildFacadeAtlas(
  description: BuildingDescription,
  modules: Readonly<Record<string, FacadeModule>>,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
  bakedFacades?: Readonly<Record<string, BakedFacadeImage>>,
): FacadeAtlas {
  if (palette.length === 0 || palette.length % 4 !== 0) {
    throw new RangeError("Palette must contain RGBA entries");
  }
  const paletteCount = palette.length / 4;
  if (
    paletteCount % paletteRampWidth !== 0 ||
    paletteCount > 256 ||
    paletteCount !== GAME_CONSTANTS.palette.coreColorCount
  ) {
    throw new RangeError(
      "Palette dimensions do not match the building palette",
    );
  }

  const entries = description.masses.flatMap((mass) => {
    const [, , width, depth] = mass.rect_px;
    const height =
      (mass.ground_floor_height_px ?? mass.floor_height_px) +
      (mass.floors - 1) * mass.floor_height_px;
    return facadeSides.map((facade) => ({
      mass: mass.id,
      facade,
      width: facade === "n" || facade === "s" ? width : depth,
      height,
    }));
  });
  let atlasWidth = atlasPadding;
  let atlasHeight = atlasPadding * 2;
  const regions: FacadeRegion[] = [];
  for (const entry of entries) {
    regions.push({
      mass: entry.mass,
      facade: entry.facade,
      x: atlasWidth,
      y: atlasPadding,
      width: entry.width,
      height: entry.height,
    });
    atlasWidth += entry.width + atlasPadding;
    atlasHeight = Math.max(atlasHeight, entry.height + atlasPadding * 2);
  }
  const pixels = new Uint8Array(atlasWidth * atlasHeight);
  const emissive = new Uint8Array(atlasWidth * atlasHeight);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = 0;
  }

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex];
    const region = regions[entryIndex];
    const image = buildFacadeImage(
      description,
      entry.mass,
      entry.facade,
      entry.width,
      entry.height,
      modules,
      palette,
      evidence,
      bakedFacades,
    );
    for (let y = -atlasPadding; y < entry.height + atlasPadding; y += 1) {
      for (let x = -atlasPadding; x < entry.width + atlasPadding; x += 1) {
        const sourceX = Math.max(0, Math.min(entry.width - 1, x));
        const sourceY = Math.max(0, Math.min(entry.height - 1, y));
        const sourceIndex = sourceY * entry.width + sourceX;
        const destinationIndex = (region.y + y) * atlasWidth + region.x + x;
        pixels[destinationIndex] = image.pixels[sourceIndex];
        emissive[destinationIndex] =
          x < 0 || y < 0 || x >= entry.width || y >= entry.height
            ? 0
            : image.emissive[sourceIndex];
      }
    }
  }

  return { width: atlasWidth, height: atlasHeight, pixels, emissive, regions };
}
