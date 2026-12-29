/** PerfRecorder: samples frame metrics at intervals and exports them as CSV. */
import { GAME_CONSTANTS } from "@vgdev/shared";

export type PerfValue = number | string | boolean | null | undefined;

interface Aggregate {
  sum: number;
  max: number;
  count: number;
}

const DECIMALS = 100;

function formatValue(value: PerfValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? String(Math.round(value * DECIMALS) / DECIMALS)
      : "";
  }
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/**
 * Collects per-frame timings and periodic scene samples into CSV rows.
 * Per-frame metrics become `<name>_avg`/`<name>_max` columns per sample.
 */
export class PerfRecorder {
  private readonly meta: string[] = [];
  private readonly rows: string[] = [];
  private columns: string[] | undefined;
  private active = false;
  private startedAt = 0;
  private lastSampleAt = 0;
  private lastFrameAt: number | undefined;
  private frames = 0;
  private slowFrames = 0;
  private readonly aggregates = new Map<string, Aggregate>();
  private dropped = 0;

  constructor(
    private readonly sampleIntervalMs: number = GAME_CONSTANTS.debug
      .perfSampleIntervalMs,
    private readonly maxSamples: number = GAME_CONSTANTS.debug.perfMaxSamples,
    private readonly slowFrameMs: number = GAME_CONSTANTS.debug.perfSlowFrameMs,
  ) {}

  get recording(): boolean {
    return this.active;
  }

  get sampleCount(): number {
    return this.rows.length;
  }

  /** Starts a new recording; `meta` lines are written as `# key=value` before the header. */
  start(now: number, meta: Readonly<Record<string, PerfValue>> = {}): void {
    this.active = true;
    this.startedAt = now;
    this.lastSampleAt = now;
    this.lastFrameAt = undefined;
    this.rows.length = 0;
    this.meta.length = 0;
    this.columns = undefined;
    this.dropped = 0;
    this.aggregates.clear();
    this.resetInterval();
    for (const [key, value] of Object.entries(meta)) {
      this.meta.push(
        `# ${key}=${String(value ?? "").replace(/[\r\n]+/g, " ")}`,
      );
    }
  }

  /** Records one rendered frame; returns true when a sample is due. */
  frame(now: number, metrics: Readonly<Record<string, number>> = {}): boolean {
    if (!this.active) return false;
    if (this.lastFrameAt !== undefined) {
      const interval = now - this.lastFrameAt;
      this.add("frame_ms", interval);
      if (interval > this.slowFrameMs) this.slowFrames++;
    }
    this.lastFrameAt = now;
    this.frames++;
    for (const [name, value] of Object.entries(metrics)) {
      if (Number.isFinite(value)) this.add(name, value);
    }
    return now - this.lastSampleAt >= this.sampleIntervalMs;
  }

  /** Closes the current interval and stores one CSV row with the given scene values. */
  sample(now: number, values: Readonly<Record<string, PerfValue>>): void {
    if (!this.active) return;
    const elapsed = now - this.lastSampleAt;
    const row: Record<string, PerfValue> = {
      t_s: (now - this.startedAt) / 1000,
      fps: elapsed > 0 ? (this.frames * 1000) / elapsed : 0,
      frames: this.frames,
      slow_frames: this.slowFrames,
    };
    for (const [name, aggregate] of this.aggregates) {
      const empty = aggregate.count === 0;
      row[`${name}_avg`] = empty ? undefined : aggregate.sum / aggregate.count;
      row[`${name}_max`] = empty ? undefined : aggregate.max;
    }
    Object.assign(row, values);
    this.columns ??= Object.keys(row);
    this.rows.push(
      this.columns.map((column) => formatValue(row[column])).join(","),
    );
    if (this.rows.length > this.maxSamples) {
      this.rows.shift();
      this.dropped++;
    }
    this.lastSampleAt = now;
    this.resetInterval();
  }

  /** Ends the recording and returns the CSV text. */
  stop(): string {
    this.active = false;
    const lines = [...this.meta];
    if (this.dropped > 0)
      lines.push(`# dropped_oldest_samples=${this.dropped}`);
    if (this.columns) lines.push(this.columns.join(","));
    lines.push(...this.rows);
    return lines.join("\n");
  }

  private add(name: string, value: number): void {
    const aggregate = this.aggregates.get(name);
    if (!aggregate) {
      this.aggregates.set(name, { sum: value, max: value, count: 1 });
      return;
    }
    if (aggregate.count === 0 || value > aggregate.max) aggregate.max = value;
    aggregate.sum += value;
    aggregate.count++;
  }

  private resetInterval(): void {
    this.frames = 0;
    this.slowFrames = 0;
    for (const aggregate of this.aggregates.values()) {
      aggregate.sum = 0;
      aggregate.max = 0;
      aggregate.count = 0;
    }
  }
}
