import { describe, expect, it } from "vitest";
import { uiSfx } from "./ui-sfx";

describe("UI SFX", () => {
  it("stays silent when AudioContext is unavailable", async () => {
    uiSfx.setVolume(1);
    uiSfx.unlock();
    await expect(uiSfx.play("tap")).resolves.toBeUndefined();
  });

  it("stays silent at zero volume", async () => {
    uiSfx.setVolume(0);
    await expect(uiSfx.playFlight("test-flight")).resolves.toBeUndefined();
    expect(() => uiSfx.stopFlight()).not.toThrow();
  });
});
