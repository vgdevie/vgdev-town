import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  DEFAULT_GRAPHICS_SETTINGS,
  getRenderPixelRatio,
  needsReload,
  parseGraphicsSettings,
} from "./graphics-settings";

describe("parseGraphicsSettings", () => {
  it("uses the build default for developer tools and preserves both explicit choices", () => {
    expect(parseGraphicsSettings({}).settings.developerTools).toBe(
      import.meta.env.DEV,
    );
    for (const developerTools of [false, true]) {
      const { settings } = parseGraphicsSettings({ developerTools });
      expect(settings.developerTools).toBe(developerTools);
      expect(needsReload(DEFAULT_GRAPHICS_SETTINGS, settings)).toBe(false);
    }
    expect(parseGraphicsSettings({ developerTools: "on" }).invalidKeys).toEqual(
      ["developerTools"],
    );
  });

  it("returns defaults when nothing is stored", () => {
    expect(parseGraphicsSettings(null)).toEqual({
      settings: DEFAULT_GRAPHICS_SETTINGS,
      invalidKeys: [],
    });
  });

  it("uses the chosen device profile without overwriting stored settings", () => {
    expect(parseGraphicsSettings(null).settings).toMatchObject({
      backend: "auto",
      msaa: false,
      shaderPrecision: "medium",
      renderScale: "device",
      rotationSupersampling: false,
      fxaa: false,
      naturalColorCorrection: true,
      textureFilter: "pixel",
      anisotropy: 4,
      chunkBorders: false,
      shadows: true,
      shadowMapSize: 1024,
      shadowNormalBias: 0.15625,
      decorationDensityPercent: 30,
      decorationLodViewHeight: 300,
      vehicleLodViewHeight: 350,
      buildingLodViewHeight: 300,
      tripIntensity: 1.5,
    });
    expect(
      parseGraphicsSettings({
        shadows: false,
        decorationDensityPercent: 60,
        tripIntensity: 2,
      }).settings,
    ).toMatchObject({
      shadows: false,
      decorationDensityPercent: 60,
      tripIntensity: 2,
    });
  });

  it("keeps valid values and replaces invalid or unknown ones", () => {
    const { settings, invalidKeys } = parseGraphicsSettings({
      backend: "webgl2",
      renderScale: "device",
      fxaa: "yes",
      anisotropy: 3,
      legacy: true,
      shadows: false,
    });
    expect(settings.backend).toBe("webgl2");
    expect(settings.renderScale).toBe("device");
    expect(settings.shadows).toBe(false);
    expect(settings.fxaa).toBe(DEFAULT_GRAPHICS_SETTINGS.fxaa);
    expect(settings.anisotropy).toBe(DEFAULT_GRAPHICS_SETTINGS.anisotropy);
    expect(invalidKeys).toEqual(["fxaa", "anisotropy", "legacy"]);
  });

  it("rejects a non-object root", () => {
    expect(parseGraphicsSettings([1]).invalidKeys).toEqual(["<root>"]);
  });

  it("accepts supported shadow resolutions and rejects other values", () => {
    const high = GAME_CONSTANTS.graphics.shadowMapSizeOptions[2];
    expect(
      parseGraphicsSettings({ shadowMapSize: high }).settings.shadowMapSize,
    ).toBe(high);
    const invalid = parseGraphicsSettings({ shadowMapSize: 123 });
    expect(invalid.invalidKeys).toEqual(["shadowMapSize"]);
    expect(invalid.settings.shadowMapSize).toBe(
      DEFAULT_GRAPHICS_SETTINGS.shadowMapSize,
    );
    expect(
      parseGraphicsSettings({ shadows: false }).settings.shadowMapSize,
    ).toBe(DEFAULT_GRAPHICS_SETTINGS.shadowMapSize);
  });

  it("accepts only supported shadow normal-bias values", () => {
    const low = GAME_CONSTANTS.graphics.shadowNormalBiasOptions[1];
    expect(
      parseGraphicsSettings({ shadowNormalBias: low }).settings
        .shadowNormalBias,
    ).toBe(low);
    const invalid = parseGraphicsSettings({ shadowNormalBias: 123 });
    expect(invalid.invalidKeys).toEqual(["shadowNormalBias"]);
    expect(invalid.settings.shadowNormalBias).toBe(
      DEFAULT_GRAPHICS_SETTINGS.shadowNormalBias,
    );
  });

  it("preserves the color correction preference and rejects non-booleans", () => {
    expect(parseGraphicsSettings({}).settings.naturalColorCorrection).toBe(
      true,
    );
    expect(
      parseGraphicsSettings({ naturalColorCorrection: true }).settings
        .naturalColorCorrection,
    ).toBe(true);
    const invalid = parseGraphicsSettings({ naturalColorCorrection: "on" });
    expect(invalid.invalidKeys).toEqual(["naturalColorCorrection"]);
    expect(invalid.settings.naturalColorCorrection).toBe(true);
  });

  it("accepts bounded integer decoration density only", () => {
    const density = GAME_CONSTANTS.vegetation.densityMaxPercent;
    expect(
      parseGraphicsSettings({ decorationDensityPercent: density }).settings
        .decorationDensityPercent,
    ).toBe(density);
    expect(
      parseGraphicsSettings({
        decorationDensityPercent: density + 1,
      }).invalidKeys,
    ).toEqual(["decorationDensityPercent"]);
    expect(
      parseGraphicsSettings({
        decorationDensityPercent: density / 2 + 0.5,
      }).invalidKeys,
    ).toEqual(["decorationDensityPercent"]);
  });

  it("accepts a bounded trip multiplier and defaults old preferences", () => {
    expect(parseGraphicsSettings({ msaa: false }).settings.tripIntensity).toBe(
      1.5,
    );
    for (const value of [-1, 5.01, NaN, Infinity, "2"]) {
      expect(
        parseGraphicsSettings({ tripIntensity: value }).invalidKeys,
      ).toEqual(["tripIntensity"]);
    }
    for (const tripIntensity of [0, 0.25, 2.5, 5]) {
      const settings = { ...DEFAULT_GRAPHICS_SETTINGS, tripIntensity };
      expect(
        parseGraphicsSettings({ tripIntensity }).settings.tripIntensity,
      ).toBe(tripIntensity);
      expect(needsReload(DEFAULT_GRAPHICS_SETTINGS, settings)).toBe(false);
    }
  });

  it("persists independent LOD thresholds and rejects invalid stored values", () => {
    const keys = [
      "decorationLodViewHeight",
      "vehicleLodViewHeight",
      "buildingLodViewHeight",
    ] as const;
    const values = {
      decorationLodViewHeight: 40,
      vehicleLodViewHeight: 120,
      buildingLodViewHeight: 300,
    };
    expect(parseGraphicsSettings(values).settings).toMatchObject(values);
    expect(
      needsReload(DEFAULT_GRAPHICS_SETTINGS, {
        ...DEFAULT_GRAPHICS_SETTINGS,
        ...values,
      }),
    ).toBe(false);
    for (const key of keys) {
      for (const value of [
        0,
        Infinity,
        NaN,
        "100",
        GAME_CONSTANTS.graphics.lodMaxViewHeightMeters + 1,
      ]) {
        expect(parseGraphicsSettings({ [key]: value }).invalidKeys).toEqual([
          key,
        ]);
      }
      expect(parseGraphicsSettings({}).settings[key]).toBe(
        DEFAULT_GRAPHICS_SETTINGS[key],
      );
    }
  });
});

describe("getRenderPixelRatio", () => {
  const { maxRenderPixelRatio, rotationSupersamplingFactor } =
    GAME_CONSTANTS.graphics;

  it("uses the selected scale or the device ratio when idle", () => {
    const settings = { renderScale: 1.5, rotationSupersampling: true };
    expect(getRenderPixelRatio(settings, 3, false)).toBe(1.5);
    expect(
      getRenderPixelRatio({ ...settings, renderScale: "device" }, 2, false),
    ).toBe(2);
  });

  it("supersamples only while rotating and when enabled", () => {
    const settings = { renderScale: 1, rotationSupersampling: true };
    expect(getRenderPixelRatio(settings, 1, true)).toBe(
      rotationSupersamplingFactor,
    );
    expect(
      getRenderPixelRatio(
        { ...settings, rotationSupersampling: false },
        1,
        true,
      ),
    ).toBe(1);
  });

  it("caps the ratio and never lowers it while rotating", () => {
    const settings = {
      renderScale: "device" as const,
      rotationSupersampling: true,
    };
    expect(getRenderPixelRatio(settings, 4, false)).toBe(maxRenderPixelRatio);
    expect(getRenderPixelRatio(settings, 4, true)).toBe(maxRenderPixelRatio);
  });

  it("rejects an invalid device ratio", () => {
    expect(() =>
      getRenderPixelRatio(DEFAULT_GRAPHICS_SETTINGS, 0, false),
    ).toThrow(RangeError);
  });
});

describe("needsReload", () => {
  it("is true only for engine-creation settings", () => {
    const active = { ...DEFAULT_GRAPHICS_SETTINGS };
    expect(needsReload(active, { ...active, fxaa: !active.fxaa })).toBe(false);
    expect(
      needsReload(active, {
        ...active,
        naturalColorCorrection: !active.naturalColorCorrection,
      }),
    ).toBe(false);
    expect(needsReload(active, { ...active, shadows: !active.shadows })).toBe(
      false,
    );
    expect(
      needsReload(active, {
        ...active,
        shadowMapSize: GAME_CONSTANTS.graphics.testShadowMapSize,
      }),
    ).toBe(false);
    expect(needsReload(active, { ...active, msaa: !active.msaa })).toBe(true);
  });
});
