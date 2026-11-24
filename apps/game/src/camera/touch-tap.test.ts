import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { TouchTapTracker } from "./touch-tap";

describe("TouchTapTracker", () => {
  it("recognizes two nearby short taps and resets afterward", () => {
    const tracker = new TouchTapTracker();
    tracker.start(1, 100, 100, 0, true);
    expect(tracker.end(1, 100, 100, 20)).toBe(false);
    tracker.start(2, 102, 102, 100, true);
    expect(tracker.end(2, 102, 102, 120)).toBe(true);
    tracker.start(3, 102, 102, 150, true);
    expect(tracker.end(3, 102, 102, 170)).toBe(false);
  });

  it("rejects drag, long press, distant or late taps and multitouch", () => {
    const tracker = new TouchTapTracker();
    const movement = GAME_CONSTANTS.camera.touchTapMaxMovementPixels;
    tracker.start(1, 0, 0, 0, true);
    tracker.move(1, movement + 1, 0);
    expect(tracker.end(1, movement + 1, 0, 20)).toBe(false);
    tracker.start(1, 0, 0, 100, true);
    expect(
      tracker.end(
        1,
        0,
        0,
        100 + GAME_CONSTANTS.camera.touchTapMaxDurationMs + 1,
      ),
    ).toBe(false);
    tracker.start(1, 0, 0, 500, true);
    tracker.end(1, 0, 0, 510);
    tracker.start(2, movement + 1, 0, 550, true);
    expect(tracker.end(2, movement + 1, 0, 560)).toBe(false);
    tracker.start(1, 0, 0, 1000, true);
    expect(tracker.end(1, 0, 0, 1010)).toBe(false);
    tracker.start(1, 0, 0, 1500, true);
    expect(tracker.end(1, 0, 0, 1510)).toBe(false);
    tracker.start(1, 0, 0, 1550, true);
    tracker.start(2, 0, 0, 1560, false);
    expect(tracker.end(1, 0, 0, 1570)).toBe(false);
  });
});
