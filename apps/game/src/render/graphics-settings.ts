/** GraphicsSettings type, defaults, validation, render pixel ratio and storage load/save. */
import { GAME_CONSTANTS } from "@vgdev/shared";

export type BackendPreference = "auto" | "webgpu" | "webgl2";
export type TextureFilter = "pixel" | "smooth";
export type ShaderPrecision = "high" | "medium";
/** Multiplier of CSS pixels, or "device" for `devicePixelRatio`. */
export type RenderScale = number | "device";

export interface GraphicsSettings {
  backend: BackendPreference;
  msaa: boolean;
  shaderPrecision: ShaderPrecision;
  renderScale: RenderScale;
  rotationSupersampling: boolean;
  fxaa: boolean;
  ssao: boolean;
  naturalColorCorrection: boolean;
  textureFilter: TextureFilter;
  anisotropy: number;
  developerTools: boolean;
  chunkBorders: boolean;
  shadows: boolean;
  shadowMapSize: number;
  shadowNormalBias: number;
  decorationDensityPercent: number;
  decorationLodViewHeight: number;
  vehicleLodViewHeight: number;
  hazeStartMeters: number;
  buildingLodViewHeight: number;
  tripIntensity: number;
}

export const RELOAD_REQUIRED_SETTINGS = [
  "backend",
  "msaa",
  "shaderPrecision",
] as const satisfies readonly (keyof GraphicsSettings)[];

export const DEFAULT_GRAPHICS_SETTINGS: Readonly<GraphicsSettings> =
  Object.freeze({
    backend: "auto",
    msaa: false,
    shaderPrecision: "medium",
    renderScale: "device",
    rotationSupersampling: false,
    fxaa: false,
    ssao: false,
    naturalColorCorrection: true,
    textureFilter: "pixel",
    anisotropy: GAME_CONSTANTS.graphics.defaultAnisotropyLevel,
    developerTools: import.meta.env.DEV,
    chunkBorders: false,
    shadows: true,
    shadowMapSize: GAME_CONSTANTS.graphics.shadowMapSize,
    shadowNormalBias: GAME_CONSTANTS.graphics.shadowNormalBias,
    decorationDensityPercent:
      GAME_CONSTANTS.graphics.defaultDecorationDensityPercent,
    decorationLodViewHeight:
      GAME_CONSTANTS.graphics.defaultDecorationLodViewHeightMeters,
    vehicleLodViewHeight:
      GAME_CONSTANTS.graphics.defaultVehicleLodViewHeightMeters,
    hazeStartMeters: GAME_CONSTANTS.graphics.hazeStartMeters,
    buildingLodViewHeight:
      GAME_CONSTANTS.graphics.defaultBuildingLodViewHeightMeters,
    tripIntensity: GAME_CONSTANTS.graphics.defaultTripIntensity,
  });

const RENDER_SCALES: readonly number[] =
  GAME_CONSTANTS.graphics.renderScaleOptions;
const ANISOTROPY_LEVELS: readonly number[] =
  GAME_CONSTANTS.graphics.anisotropyLevels;

const validLodViewHeight = (value: unknown): boolean =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= GAME_CONSTANTS.graphics.lodMinViewHeightMeters &&
  value <= GAME_CONSTANTS.graphics.lodMaxViewHeightMeters;

const validators: {
  [K in keyof GraphicsSettings]: (value: unknown) => boolean;
} = {
  backend: (value) =>
    value === "auto" || value === "webgpu" || value === "webgl2",
  msaa: (value) => typeof value === "boolean",
  shaderPrecision: (value) => value === "high" || value === "medium",
  renderScale: (value) =>
    value === "device" ||
    (typeof value === "number" && RENDER_SCALES.includes(value)),
  rotationSupersampling: (value) => typeof value === "boolean",
  fxaa: (value) => typeof value === "boolean",
  ssao: (value) => typeof value === "boolean",
  naturalColorCorrection: (value) => typeof value === "boolean",
  textureFilter: (value) => value === "pixel" || value === "smooth",
  anisotropy: (value) =>
    typeof value === "number" && ANISOTROPY_LEVELS.includes(value),
  developerTools: (value) => typeof value === "boolean",
  chunkBorders: (value) => typeof value === "boolean",
  shadows: (value) => typeof value === "boolean",
  shadowMapSize: (value) =>
    typeof value === "number" &&
    (
      GAME_CONSTANTS.graphics.shadowMapSizeOptions as readonly number[]
    ).includes(value),
  shadowNormalBias: (value) =>
    typeof value === "number" &&
    (
      GAME_CONSTANTS.graphics.shadowNormalBiasOptions as readonly number[]
    ).includes(value),
  decorationDensityPercent: (value) =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= GAME_CONSTANTS.vegetation.densityMinPercent &&
    value <= GAME_CONSTANTS.vegetation.densityMaxPercent,
  decorationLodViewHeight: validLodViewHeight,
  vehicleLodViewHeight: validLodViewHeight,
  hazeStartMeters: validLodViewHeight,
  buildingLodViewHeight: validLodViewHeight,
  tripIntensity: (value) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= GAME_CONSTANTS.traffic.tripIntensity.minMultiplier &&
    value <= GAME_CONSTANTS.traffic.tripIntensity.maxMultiplier,
};

export interface ParsedGraphicsSettings {
  settings: GraphicsSettings;
  invalidKeys: string[];
}

export function parseGraphicsSettings(raw: unknown): ParsedGraphicsSettings {
  const settings: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };
  if (raw === null || raw === undefined) {
    return { settings, invalidKeys: [] };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { settings, invalidKeys: ["<root>"] };
  }
  const record = raw as Record<string, unknown>;
  const invalidKeys: string[] = [];
  for (const key of Object.keys(record)) {
    if (!(key in validators)) {
      invalidKeys.push(key);
      continue;
    }
    const typedKey = key as keyof GraphicsSettings;
    if (validators[typedKey](record[key])) {
      (settings as unknown as Record<string, unknown>)[key] = record[key];
    } else {
      invalidKeys.push(key);
    }
  }
  return { settings, invalidKeys };
}

/** Render pixels per CSS pixel. */
export function getRenderPixelRatio(
  settings: Pick<GraphicsSettings, "renderScale" | "rotationSupersampling">,
  devicePixelRatio: number,
  rotating: boolean,
): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) {
    throw new RangeError("Device pixel ratio must be finite and positive.");
  }
  const base =
    settings.renderScale === "device" ? devicePixelRatio : settings.renderScale;
  const { maxRenderPixelRatio, rotationSupersamplingFactor } =
    GAME_CONSTANTS.graphics;
  const capped = Math.min(base, maxRenderPixelRatio);
  if (!rotating || !settings.rotationSupersampling) {
    return capped;
  }
  return Math.max(
    capped,
    Math.min(base * rotationSupersamplingFactor, maxRenderPixelRatio),
  );
}

export function needsReload(
  active: GraphicsSettings,
  pending: GraphicsSettings,
): boolean {
  return RELOAD_REQUIRED_SETTINGS.some((key) => active[key] !== pending[key]);
}

const STORAGE_KEY = "vgdev.graphics-settings";

export function loadGraphicsSettings(storage: Storage): GraphicsSettings {
  const text = storage.getItem(STORAGE_KEY);
  let raw: unknown = null;
  if (text !== null) {
    try {
      raw = JSON.parse(text);
    } catch (error) {
      console.warn("Stored graphics settings are not valid JSON.", error);
      return { ...DEFAULT_GRAPHICS_SETTINGS };
    }
  }
  const { settings, invalidKeys } = parseGraphicsSettings(raw);
  if (invalidKeys.length > 0) {
    console.warn(
      "Invalid graphics settings were replaced with defaults:",
      invalidKeys,
    );
  }
  return settings;
}

export function saveGraphicsSettings(
  storage: Storage,
  settings: GraphicsSettings,
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(settings));
}
