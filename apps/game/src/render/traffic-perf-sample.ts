/** mergeTrafficFrameStats: combines traffic frame statistics across perf sample intervals. */
import type { TrafficFrameStats } from "@vgdev/shared";

export function mergeTrafficFrameStats(
  previous: TrafficFrameStats | undefined,
  next: TrafficFrameStats,
): TrafficFrameStats {
  if (!previous) return next;
  const ticks = previous.ticks + next.ticks;
  const average = (a: number, b: number) =>
    ticks === 0 ? 0 : (a * previous.ticks + b * next.ticks) / ticks;
  const phases = { ...next.phases };
  const phaseMaxMs = { ...next.phaseMaxMs };
  for (const key of Object.keys(phases) as (keyof typeof phases)[]) {
    phases[key] = average(previous.phases[key], next.phases[key]);
    phaseMaxMs[key] = Math.max(previous.phaseMaxMs[key], next.phaseMaxMs[key]);
  }
  return {
    ...next,
    elapsedSeconds: previous.elapsedSeconds + next.elapsedSeconds,
    ticks,
    requestQueueWaitMs: Math.max(previous.requestQueueWaitMs, next.requestQueueWaitMs),
    tickMs: {
      average: average(previous.tickMs.average, next.tickMs.average),
      max: Math.max(previous.tickMs.max, next.tickMs.max),
    },
    phases,
    phaseMaxMs,
    routing: {
      ...next.routing,
      searches: previous.routing.searches + next.routing.searches,
      searchMs: previous.routing.searchMs + next.routing.searchMs,
      searchMsMax: Math.max(previous.routing.searchMsMax, next.routing.searchMsMax),
      cacheHits: previous.routing.cacheHits + next.routing.cacheHits,
      cacheMisses: previous.routing.cacheMisses + next.routing.cacheMisses,
      trees: next.routing.trees,
      treeBytes: next.routing.treeBytes,
      treeBuilds: previous.routing.treeBuilds + next.routing.treeBuilds,
      treeMs: previous.routing.treeMs + next.routing.treeMs,
      queueWaitSMax: Math.max(previous.routing.queueWaitSMax, next.routing.queueWaitSMax),
      nodesExpanded: previous.routing.nodesExpanded + next.routing.nodesExpanded,
      routeLocalMs:
        (previous.routing.routeLocalMs ?? 0) + (next.routing.routeLocalMs ?? 0),
      routePartial:
        (previous.routing.routePartial ?? 0) + (next.routing.routePartial ?? 0),
    },
  };
}
