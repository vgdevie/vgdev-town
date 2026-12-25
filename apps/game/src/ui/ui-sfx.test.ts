import { describe, expect, it } from "vitest";
import { uiSfx } from "./ui-sfx";

describe("UI SFX", () => {
  it("stays silent when AudioContext is unavailable", async () => {
    uiSfx.setMuted(false);
    uiSfx.unlock();
    await expect(uiSfx.play("tap")).resolves.toBeUndefined();
  });

  it("mutes immediately and stops a flight", async () => {
    uiSfx.setMuted(true);
    await expect(uiSfx.playFlight("test-flight")).resolves.toBeUndefined();
    expect(() => uiSfx.stopFlight()).not.toThrow();
  });
});
