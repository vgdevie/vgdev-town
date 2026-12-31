/** Constants of the main-menu planet: seed, camera, terrain colors and markers. */
export const PLANET_SEED = 1703;
export const PLANET_MIN_CITY_DISTANCE_DEG = 4;

export const MENU_PLANET = {
  markerDragThreshold: 6,
  latitudeSegments: 32,
  cloudRadius: 1.015,
  atmosphereRadius: 1.045,
  atmosphereInnerRadius: 0.87,
  light: [-0.68, 0.42, -0.32],
  terrainFrequency: 2.45,
  landThreshold: 0.545,
  coastWidth: 0.025,
  coastBlendWidth: 0.016,
  colors: {
    space: [0.025, 0.035, 0.063],
    ocean: [0.058, 0.14, 0.255],
    shallows: [0.16, 0.38, 0.44],
    sand: [0.57, 0.48, 0.33],
    plains: [0.27, 0.39, 0.26],
    mountains: [0.45, 0.41, 0.38],
    ice: [0.81, 0.87, 0.9],
    cloud: [0.89, 0.91, 0.93],
    atmosphere: [0.22, 0.53, 0.83],
    sunset: [0.92, 0.49, 0.28],
    city: [1, 0.71, 0.36],
  },
  renderScale: 0.5,
  maxFps: 30,
  /** Soft main-thread budget between menu frames; a single upload is atomic. */
  meshApplyBudgetMs: 5,
  maxDrawCalls: 8,
  maxZoom: 1.6,
  landscapeHorizon: 0.3,
  portraitHorizon: 0.33,
  landscapeRadius: 0.83,
  portraitRadius: 1.08,
  cityMarkerTargetHeight: 0.58,
  initialYaw: -0.6,
  initialPitch: 0.21,
  orbitSeconds: 270,
  cloudOrbitSeconds: 480,
  orbitIdleMs: 10_000,
  /** Radians turned by a drag across the shorter screen side at zoom 1. */
  gestureRadians: 1.25,
  inertiaDecay: 3.5,
  /** Radians per second; caps both drag release and inertia. */
  maxDragSpeed: 1.6,
  /** Weight of the newest pointer sample in the smoothed release velocity. */
  dragVelocitySmoothing: 0.25,
  /** Radians per second below which a dragged planet counts as resting. */
  restSpeed: 0.05,
  /** Share of the shorter screen side around the focus point that selects a point after a drag. */
  restSelectRadius: 0.16,
  /** Stage weights (percentage points) and display smoothing during preparation. */
  loadProgress: {
    metadata: 40,
    chunks: 15,
    meshes: 44,
    /** Estimated headroom between measured milestones, in percentage points. */
    estimatedHeadroom: 16,
    estimateHalfLifeMs: 2000,
    catchUpPercentPerSecond: 30,
    maxFrameStepMs: 100,
    /** Leave the final point to actual readiness. */
    loadingLimit: 99,
  },
  /** Attempts to avoid an existing city name when generating a new one. */
  cityNameAttempts: 12,
  cityNameMaxLength: 40,
  cityCount: 32,
  flight: {
    approachMs: 1000,
    coverMs: 400,
    descentMs: 1400,
    planetZoom: 4,
    cityRevealFraction: 0.3,
    cityRadiusScale: 1.45,
  },
  musicVolume: 0.3,
} as const;
