import { MENU_PLANET } from "@vgdev/shared";
import { afterEach, expect, test, vi } from "vitest";
import { createCityLoadProgress } from "./city-load-progress";

function setup() {
  let nextFrame: FrameRequestCallback | undefined;
  let now = performance.now();
  const changes: number[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  const cancel = vi.fn(() => {
    nextFrame = undefined;
  });
  vi.stubGlobal("cancelAnimationFrame", cancel);
  const progress = createCityLoadProgress((percent) => changes.push(percent));
  return {
    changes,
    cancel,
    progress,
    tick(frames: number) {
      for (let frame = 0; frame < frames; frame++) {
        now += MENU_PLANET.loadProgress.maxFrameStepMs;
        const callback = nextFrame;
        nextFrame = undefined;
        callback?.(now);
      }
      return changes.at(-1) ?? 0;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

test("advances during a stalled milestone without exceeding its estimated headroom", () => {
  const { progress, tick } = setup();
  progress.update(2);

  const early = tick(10);
  expect(early).toBeGreaterThan(2);
  expect(tick(30)).toBeGreaterThan(early);
  expect(tick(600)).toBeLessThanOrEqual(
    2 + MENU_PLANET.loadProgress.estimatedHeadroom,
  );
});

test("smooths clustered milestones and never shows readiness before it is reported", () => {
  const { changes, progress, tick } = setup();
  const early = tick(10);
  progress.update(60);
  expect(tick(1)).toBeGreaterThan(early);
  expect(changes.at(-1)).toBeLessThan(60);

  progress.update(100);
  const later = tick(10);
  progress.update(5);
  expect(tick(60)).toBeGreaterThan(later);
  expect(tick(600)).toBe(MENU_PLANET.loadProgress.loadingLimit);
  expect(changes).toEqual([...changes].sort((a, b) => a - b));
});

test("stopping a load cancels its next animation frame", () => {
  const { cancel, progress, tick } = setup();
  const lastPercent = tick(10);

  progress.stop();
  progress.stop();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(tick(100)).toBe(lastPercent);
});
