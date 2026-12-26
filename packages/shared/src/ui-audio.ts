/** Interface sound and music levels, in percent of the authored mix. */
export const UI_AUDIO = {
  defaultMusicPercent: 100,
  defaultSfxPercent: 100,
  volumeStepPercent: 5,
  sliderTickThrottleMs: 85,
  /** Boost of the cloud flight so that it carries like the menu music. */
  flightGain: 2,
} as const;
