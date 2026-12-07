// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SimulationError } from "../bridge/simulation-client";
import { createDebugOverlay } from "./debug-overlay";
import { UI_STRINGS } from "./strings";
import { workerErrorReason } from "./worker-error";
import { GAME_CONSTANTS } from "@vgdev/shared";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("tool notices", () => {
  it("shows only the FPS metric while still surfacing renderer errors", () => {
    vi.useFakeTimers();
    const overlay = createDebugOverlay(document.body);
    overlay.update(59.6);
    expect(overlay.root.textContent).toBe("FPS60N");
    overlay.setError("Renderer lost");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Renderer lost",
    );
    vi.advanceTimersByTime(GAME_CONSTANTS.ui.toastDurationMs);
    expect(document.querySelector<HTMLElement>(".game-error")?.hidden).toBe(
      false,
    );
    expect(overlay.root.textContent).not.toContain("Renderer");
  });
  it("expires after three seconds, restarts its timer and dismisses on tap", () => {
    vi.useFakeTimers();
    const overlay = createDebugOverlay(document.body);
    const notice = document.querySelector<HTMLElement>(".game-error");
    const message = notice?.querySelector<HTMLElement>('[role="alert"]');

    overlay.showNotice("first");
    vi.advanceTimersByTime(2000);
    overlay.showNotice("second");
    vi.advanceTimersByTime(2999);
    expect(notice?.hidden).toBe(false);
    expect(message?.textContent).toBe("second");
    vi.advanceTimersByTime(1);
    expect(notice?.hidden).toBe(true);

    overlay.showNotice("tap to dismiss");
    message?.click();
    expect(notice?.hidden).toBe(true);
  });

  it("localizes known rejection reasons and preserves unknown details", () => {
    const rejected = new SimulationError(
      "COMMAND_REJECTED",
      "opaque diagnostic",
      { code: "highway_at_grade", tiles: [[1, 2]] },
    );
    expect(workerErrorReason(rejected, UI_STRINGS.ru)).toBe(
      "Пересечение шоссе в одном уровне: пробки и замедление",
    );
    expect(
      workerErrorReason(
        new SimulationError("COMMAND_REJECTED", "opaque", {
          code: "water_on_footprint",
        }),
        UI_STRINGS.ru,
      ),
    ).toBe("На этом месте находится вода");
    expect(
      workerErrorReason(
        new SimulationError("COMMAND_REJECTED", "opaque", {
          code: "demolish_regional_gate",
        }),
        UI_STRINGS.ru,
      ),
    ).toBe("Ворота магистрали нельзя удалить");
    expect(
      workerErrorReason(
        new SimulationError("COMMAND_REJECTED", "opaque", {
          code: "demolish_area_too_large",
        }),
        UI_STRINGS.ru,
      ),
    ).toBe("Область сноса слишком велика");
    expect(
      workerErrorReason(
        new SimulationError("COMMAND_REJECTED", "opaque", {
          code: "demolish_last_connection",
        }),
        UI_STRINGS.ru,
      ),
    ).toBe("Нельзя удалить последнюю связь с внешней магистралью");
    expect(workerErrorReason(rejected, UI_STRINGS.en)).toBe(
      "At-grade highway intersection may cause congestion",
    );
    const diagnostic =
      "internal road build rejected: highway_at_grade at [(1, 2)]";
    expect(
      workerErrorReason(
        new SimulationError("WORKER_COMMAND_FAILED", diagnostic),
        UI_STRINGS.ru,
      ),
    ).toBe(diagnostic);
  });
});
