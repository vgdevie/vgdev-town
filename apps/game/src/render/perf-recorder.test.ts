import { describe, expect, it } from "vitest";
import { PerfRecorder } from "./perf-recorder";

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
      "t_s,fps,frames,slow_frames,render_ms_avg,render_ms_max,frame_ms_avg,frame_ms_max,view_h_m,note,sparse",
      '0.1,30,3,2,4,6,50,50,640,"a,b",1',
      "0.2,10,1,1,1,1,50,50,320.12,,0",
    ]);
    expect(recorder.recording).toBe(false);
  });

  it("keeps only the newest samples and ignores frames while stopped", () => {
    const recorder = new PerfRecorder(1, 2, 33);
    expect(recorder.frame(0)).toBe(false);
    recorder.start(0);
    for (let time = 1; time <= 3; time++) {
      recorder.frame(time);
      recorder.sample(time, { i: time });
    }
    expect(recorder.stop().split("\n")).toEqual([
      "# dropped_oldest_samples=1",
      "t_s,fps,frames,slow_frames,i",
      "0,1000,1,0,2",
      "0,1000,1,0,3",
    ]);
  });
});
