/** Tuning of animated prop effects: night lights, smoke plumes, fans and previews. */
export const PROP_EFFECTS = {
  dawnHour: 6,
  duskHour: 20,
  beaconDiameterPixels: 0.94,
  plumePuffsPerIntensity: 3,
  plumeLifetimeSeconds: 3,
  plumeRisePixels: 15,
  plumeDriftPixels: 5,
  plumeStartDiameterPixels: 0.8,
  plumeGrowthPixels: 4.5,
  previewSeconds: 1.4,
  /** Extra size, rise, drift and lifetime per intensity step above 3. */
  heavyPlumeScalePerIntensity: 0.8,
  fanRevolutionsPerSecond: 0.9,
  fanBladeCount: 5,
} as const;
