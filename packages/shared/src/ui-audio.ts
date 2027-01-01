/** Interface sound and music levels, in percent of the authored mix. */
export const UI_AUDIO = {
  defaultMusicPercent: 100,
  defaultSfxPercent: 100,
  volumeStepPercent: 5,
  sliderTickThrottleMs: 85,
  /** Boost of the cloud flight so that it carries like the menu music. */
  flightGain: 2,
} as const;

/** TownPlayer mix. Zoom is the visible height in chunk edges. */
export const TOWN_AUDIO = {
  updateMs: 200,
  radiusTiles: 9,
  localLimit: 3,
  coverageShare: 0.45,
  skyStart: 1.15,
  skySpan: 1.8,
  closeStart: 0.18,
  closeSpan: 0.98,
  wind: 0.68,
  city: 0.5,
  cityDuck: 0.31,
  nature: 0.28,
  local: 0.78,
  fadeSeconds: 0.25,
  volumeSeconds: 0.035,
  releaseSeconds: 1.9,
  selectionGain: 0.63,
  selectionIntervalMs: 115,
  maxLoopLoads: 2,
  minGain: 0.001,
  retryMs: 30000,
} as const;
