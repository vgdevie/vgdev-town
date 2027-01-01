import { it, expect, vi } from "vitest";
import { GAME_CONSTANTS, type PlacementForecast } from "@vgdev/shared";
import { forecastQueue } from "./placement-info";

it("coalesces moves, drops stale forecasts and never runs two requests together", async () => {
  vi.useFakeTimers();
  try {
    const show = vi.fn();
    let finish!: (f: PlacementForecast) => void;
    const first = new Promise<PlacementForecast>((resolve) => {
      finish = resolve;
    });
    const request = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValue({ kind: "noRoad" });
    const schedule = forecastQueue(request, show, vi.fn());
    const q = { assetId: "school", origin: [1, 2], rotation: 0 } as const;
    schedule(q);
    schedule({ ...q, rotation: 1 });
    await vi.advanceTimersByTimeAsync(
      GAME_CONSTANTS.buildingCard.placementDelayMs,
    );
    expect(request).toHaveBeenCalledExactlyOnceWith({ ...q, rotation: 1 });
    schedule(q);
    await vi.advanceTimersByTimeAsync(
      GAME_CONSTANTS.buildingCard.placementDelayMs,
    );
    expect(request).toHaveBeenCalledTimes(1);
    finish({ kind: "study", students: 10, homes: [], estimated: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(show.mock.calls.filter(([v]) => v)).toEqual([[{ kind: "noRoad" }]]);
    expect(request).toHaveBeenCalledTimes(2);
    schedule(q);
    schedule();
    await vi.runAllTimersAsync();
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
