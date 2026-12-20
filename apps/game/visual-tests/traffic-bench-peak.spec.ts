import { expect, test } from "@playwright/test";
import type { WorkerToMainMessage } from "@vgdev/shared";
import { GAME_CONSTANTS } from "../../../packages/shared/constants";

for (const size of [128, 256]) {
  for (const target of [2000, 10000]) {
    test(`benchmark ${size}/${target} reaches its peak vehicle target @traffic`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(300_000);
      const peakSampleStartSeconds =
        (GAME_CONSTANTS.traffic.bench.peakSampleHour *
          GAME_CONSTANTS.traffic.gameDaySeconds) /
        GAME_CONSTANTS.traffic.hoursPerDay;
      const peakSampleEndSeconds =
        (GAME_CONSTANTS.traffic.bench.peakSampleEndHour *
          GAME_CONSTANTS.traffic.gameDaySeconds) /
        GAME_CONSTANTS.traffic.hoursPerDay;
      await page.addInitScript(({ startSeconds, endSeconds }) => {
        window.Worker = new Proxy(window.Worker, {
          construct(target, args, newTarget) {
            const worker = Reflect.construct(target, args, newTarget) as Worker;
            if (args[1]?.name !== "sim-worker") return worker;
            worker.addEventListener(
              "message",
              ({ data }: MessageEvent<WorkerToMainMessage>) => {
                if (data.t !== "vehicles.frame") return;
                const root = document.querySelector<HTMLElement>("#app");
                if (!root) return;
                if (
                  data.gameTimeSeconds >= startSeconds &&
                  data.gameTimeSeconds <= endSeconds &&
                  Number(data.count) >
                    Number(root.dataset.peakTrafficCount ?? "-1")
                ) {
                  root.dataset.peakTrafficCount = String(data.count);
                  root.dataset.peakTrafficTime = String(data.gameTimeSeconds);
                }
                if (
                  data.gameTimeSeconds >= startSeconds &&
                  data.gameTimeSeconds <= endSeconds
                ) {
                  root.dataset.peakTrafficStats = JSON.stringify(
                    data.stats ?? null,
                  );
                }
                if (data.gameTimeSeconds >= endSeconds)
                  root.dataset.peakTrafficComplete = "true";
              },
            );
            return worker;
          },
        });
      }, {
        startSeconds: peakSampleStartSeconds,
        endSeconds: peakSampleEndSeconds,
      });
      await page.goto(
        `/?test=traffic_bench&size=${size}&vehicles=${target}&seed=42`,
      );
      const app = page.locator("#app");
      await expect(app).toHaveAttribute(
        "data-traffic-bench-hash",
        /^[0-9a-f]{8}$/,
        {
          timeout: 90_000,
        },
      );
      await expect(app).toHaveAttribute("data-peak-traffic-complete", "true", {
        timeout: 270_000,
      });
      await expect(app).toHaveAttribute("data-peak-traffic-count", /^\d+$/);
      const count = Number(await app.getAttribute("data-peak-traffic-count"));
      const reportAttribute = await app.getAttribute(
        "data-traffic-bench-report",
      );
      if (!reportAttribute) throw new Error("Missing traffic benchmark report.");
      const report = JSON.parse(reportAttribute) as {
        markers: number;
        residents: number;
        expectedVehicles: number;
        estimatedTripDurationSeconds: number;
      };
      testInfo.annotations.push({
        type: "peak-count",
        description: `${count} vehicles; ${report.residents} residents; ${report.markers} markers; expected ${report.expectedVehicles}`,
      });
      expect(report.markers).toBeGreaterThan(0);
      expect(report.residents).toBeGreaterThan(0);
      expect(report.expectedVehicles).toBeGreaterThan(0);
      expect(report.estimatedTripDurationSeconds).toBeGreaterThan(0);
      const stats = await app.getAttribute("data-peak-traffic-stats");
      const reportSummary = JSON.stringify(report);
      expect(
        count,
        `Peak frame stats: ${stats ?? "unavailable"}; report: ${reportSummary}`,
      ).toBeGreaterThanOrEqual(target * 0.75);
      expect(count).toBeLessThanOrEqual(target * 1.25);
    });
  }
}
