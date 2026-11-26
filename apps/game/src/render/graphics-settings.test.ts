import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  DEFAULT_GRAPHICS_SETTINGS,
  getRenderPixelRatio,
  needsReload,
  parseGraphicsSettings,
} from "./graphics-settings";

describe("parseGraphicsSettings", () => {
  it("returns defaults when nothing is stored", () => {
    expect(parseGraphicsSettings(null)).toEqual({
      settings: DEFAULT_GRAPHICS_SETTINGS,
      invalidKeys: [],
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
    expect(needsReload(active, { ...active, shadows: !active.shadows })).toBe(
      false,
    );
    expect(needsReload(active, { ...active, msaa: !active.msaa })).toBe(true);
  });
});
