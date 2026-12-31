import { describe, expect, it } from "vitest";
import type { TrafficFrameStats } from "@vgdev/shared";
import { PerfRecorder } from "./perf-recorder";
import { mergeTrafficFrameStats } from "./traffic-perf-sample";

describe("PerfRecorder", () => {
  it("aggregates frames into CSV rows with metadata and stable columns", () => {
    const recorder = new PerfRecorder(100, 10, 33);
    recorder.start(0, { gpu: 'Adreno, "740"' });
    expect(recorder.frame(0, { render_ms: 2 })).toBe(false);
    expect(recorder.frame(50, { render_ms: 4 })).toBe(false);
    expect(recorder.frame(100, { render_ms: 6 })).toBe(true);
    recorder.sample(100, { view_h_m: 640, note: "a,b", sparse: true });
    recorder.frame(150, { render_ms: 1 });
    recorder.sample(200, { view_h_m: 320.123, note: "", sparse: false });

    expect(recorder.stop().split("\n")).toEqual([
      '# gpu=Adreno, "740"',
      "# recording_frame_ms_p50=50",
      "# recording_frame_ms_p95=50",
      "# recording_frame_ms_p99=50",
      "# recording_frames_gt16_7ms=3",
      "# recording_frames_gt33_3ms=3",
      "# recording_frames_gt50ms=0",
      "# recording_frames_gt100ms=0",
      "# recording_frame_intervals=3",
      "# recording_percentile_bucket_ms=0.5",
      "t_s,fps,frames,slow_frames,render_ms_avg,render_ms_max,frame_ms_avg,frame_ms_max,frame_ms_p50,frame_ms_p95,frame_ms_p99,frames_gt16_7ms,frames_gt33_3ms,frames_gt50ms,frames_gt100ms,view_h_m,note,sparse",
      '0.1,30,3,2,4,6,50,50,50,50,50,2,2,0,0,640,"a,b",1',
      "0.2,10,1,1,1,1,50,50,50,50,50,1,1,0,0,320.12,,0",
    ]);
    expect(recorder.recording).toBe(false);
  });

  it("keeps completed ticks and routing work when the last traffic reply has no ticks", () => {
    const phases = {
      tripGenerationMs: 0.5,
      routeQueueMs: 0.25,
      orderingMs: 0,
      laneChangesMs: 0,
      movementMs: 0,
      intersectionsMs: 0,
      frameBuildMs: 0,
    };
    const nextFrame = (ticks: number, average: number): TrafficFrameStats => ({
      elapsedSeconds: 0.1,
      ticks,
      lostSeconds: 0,
      requestQueueWaitMs: 0,
      tickMs: { average, max: average },
      phases: { ...phases, tripGenerationMs: average / 2 },
      phaseMaxMs: phases,
      routing: {
        searches: ticks,
        searchMs: ticks / 4,
        searchMsMax: ticks > 0 ? 0.25 : 0,
        cacheHits: ticks * 5,
        cacheMisses: ticks,
        trees: 12,
        treeBytes: 4096,
        treeBuilds: ticks,
        treeMs: ticks / 2,
        queueLen: 0,
        queueWaitSMax: 0,
        tripsWaitingRoute: 0,
        nodesExpanded: ticks * 30,
      },
      stopReasons: {
        intersectionWait: 0,
        conflictZone: 0,
        mergeWait: 0,
        noRoute: 0,
        zoneEdge: 0,
        closedLane: 0,
        queue: 0,
      },
      microAgents: 10,
      mesoAgents: 0,
      aggregateAgents: 0,
    });
    const last = nextFrame(0, 0);
    last.lostSeconds = 0.5;
    last.routing.queueLen = 3;
    const sample = mergeTrafficFrameStats(
      mergeTrafficFrameStats(nextFrame(2, 2), nextFrame(1, 8)),
      last,
    );
    expect(sample.ticks).toBe(3);
    expect(sample.tickMs).toEqual({ average: 4, max: 8 });
    expect(sample.phases.tripGenerationMs).toBe(2);
    expect(sample.lostSeconds).toBe(0.5);
    expect(sample.routing).toMatchObject({
      searches: 3,
      cacheHits: 15,
      cacheMisses: 3,
      trees: 12,
      treeBuilds: 3,
      treeMs: 1.5,
      queueLen: 3,
      nodesExpanded: 90,
    });
  });

  it("keeps only the newest samples and ignores frames while stopped", () => {
    const recorder = new PerfRecorder(1, 2, 33);
    expect(recorder.frame(0)).toBe(false);
    recorder.start(0);
    for (let time = 1; time <= 3; time++) {
      recorder.frame(time);
      recorder.sample(time, { i: time });
    }
    const lines = recorder.stop().split("\n");
    expect(lines[0]).toBe("# dropped_oldest_samples=1");
    // The whole-recording summary still covers the dropped row.
    expect(lines).toContain("# recording_frame_intervals=2");
    expect(lines.filter((line) => !line.startsWith("#"))).toEqual([
      "t_s,fps,frames,slow_frames,frame_ms_p50,frame_ms_p95,frame_ms_p99,frames_gt16_7ms,frames_gt33_3ms,frames_gt50ms,frames_gt100ms,i",
      "0,1000,1,0,1,1,1,0,0,0,0,2",
      "0,1000,1,0,1,1,1,0,0,0,0,3",
    ]);
  });

  it("reports interval and whole-recording percentiles and slow frame counts", () => {
    const recorder = new PerfRecorder(1000, 10, 33);
    recorder.start(0);
    let now = 0;
    recorder.frame(now);
    // 96 frames of 10 ms, then one each of 20, 40, 60 and 2000 ms.
    for (const ms of [...Array<number>(96).fill(10), 20, 40, 60, 2000]) {
      now += ms;
      recorder.frame(now);
    }
    recorder.sample(now, {});
    recorder.frame((now += 5));
    recorder.sample(now, {});

    const lines = recorder.stop().split("\n");
    const header = lines.find((line) => line.startsWith("t_s"))!.split(",");
    const rows = lines.slice(-2).map((line) => {
      const cells = line.split(",");
      return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
    });
    expect(rows[0]).toMatchObject({
      frame_ms_p50: "10",
      frame_ms_p95: "10",
      frame_ms_p99: "60",
      frames_gt16_7ms: "4",
      frames_gt33_3ms: "3",
      frames_gt50ms: "2",
      frames_gt100ms: "1",
    });
    expect(rows[1]).toMatchObject({
      frame_ms_p99: "5",
      frames_gt16_7ms: "0",
    });
    expect(lines).toContain("# recording_frame_ms_p50=10");
    expect(lines).toContain("# recording_frame_ms_p99=60");
    expect(lines).toContain("# recording_frames_gt100ms=1");

    recorder.start(0);
    expect(recorder.stop()).toBe("");
  });
});
