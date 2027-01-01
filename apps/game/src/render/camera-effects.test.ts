import { expect, it } from "vitest";
import { cameraEffect } from "./camera-effects";
import { parseGraphicsSettings } from "./graphics-settings";

it("starts haze strictly above the saved threshold and increases with zoom out", () => {
  const { settings } = parseGraphicsSettings({});
  expect(settings.hazeStartMeters).toBe(300);
  expect(cameraEffect(300, settings.hazeStartMeters)).toBeUndefined();
  expect(cameraEffect(640, 300)!.haze).toBeGreaterThan(
    cameraEffect(450, 300)!.haze,
  );
  expect(cameraEffect(450, 500)).toBeUndefined();
  expect(
    parseGraphicsSettings({ hazeStartMeters: 500 }).settings.hazeStartMeters,
  ).toBe(500);
  expect(parseGraphicsSettings({ hazeStartMeters: -1 }).invalidKeys).toContain(
    "hazeStartMeters",
  );
});

it("fades close-up blur out before normal zoom", () => {
  expect(cameraEffect(10, 300)!.blur).toBeGreaterThan(
    cameraEffect(30, 300)!.blur,
  );
  expect(cameraEffect(45, 300)).toBeUndefined();
});
