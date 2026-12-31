import { MENU_PLANET } from "@vgdev/shared";

/** Smooths measured progress and adds a bounded estimate between milestones. */
export function createCityLoadProgress(onChange: (percent: number) => void) {
  const settings = MENU_PLANET.loadProgress;
  let measured = 0;
  let displayed = 0;
  let previous = performance.now();
  let frame: number | undefined = requestAnimationFrame(advance);

  function advance(now: number): void {
    const step = Math.min(settings.maxFrameStepMs, Math.max(0, now - previous));
    previous = now;
    const target = Math.min(
      settings.loadingLimit,
      measured + settings.estimatedHeadroom,
    );
    const increase =
      displayed < measured
        ? Math.min(
            measured - displayed,
            (settings.catchUpPercentPerSecond * step) / 1000,
          )
        : (target - displayed) *
          (1 - 0.5 ** (step / settings.estimateHalfLifeMs));
    const oldPercent = Math.floor(displayed);
    displayed += increase;
    const percent = Math.floor(displayed);
    frame = requestAnimationFrame(advance);
    if (percent !== oldPercent) onChange(percent);
  }

  return {
    update(value: number): void {
      measured = Math.max(measured, Math.min(settings.loadingLimit, value));
    },
    stop(): void {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}
