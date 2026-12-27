// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCityFlight } from "./city-flight";

describe("city flight", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps an opaque cloud frame while the menu swaps to the city", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );

    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        now += 16;
        queueMicrotask(() => callback(now));
        return 1;
      }),
    );

    const app = document.createElement("div");
    document.body.append(app);
    let coveredCloudOpacity: string | null = null;
    let coveredPhase: string | undefined;
    let departureCalls = 0;
    let arrivalCalls = 0;

    const result = runCityFlight(app, "Skip flight", {
      direction: "enter",
      depart: () => {
        departureCalls += 1;
      },
      async swap() {
        const clouds = document.querySelector<HTMLElement>(".city-flight");
        coveredPhase = clouds?.dataset.phase;
        coveredCloudOpacity =
          clouds?.style.getPropertyValue("--cloud-opacity") ?? null;
      },
      arrive: () => {
        arrivalCalls += 1;
      },
    });

    await result;

    expect(coveredPhase).toBe("covered");
    expect(coveredCloudOpacity).toBe("1");
    expect(departureCalls).toBe(0);
    expect(arrivalCalls).toBe(1);
    expect(document.querySelector(".city-flight")).toBeNull();
    expect(app.classList.contains("city-flight-active")).toBe(false);
  });
});
