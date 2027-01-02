/** Game app wiring: renderer, simulation client, chunk streaming, UI tools, city menu and saves. */
import "./style.css";
import "./ui/ui-v4.css";
import "./ui/hud-v4.css";
import "./ui/flat-theme.css";
import "./ui/developer-panel.css";
import { createPauseMenu, type PauseMenu } from "./ui/pause-menu";
import { installTownAudio } from "./ui/town-audio";
import { installUiSounds } from "./ui/ui-sounds";
import { failStartupLoading, finishStartupLoading } from "./startup-loading";
import { SimulationClient, SimulationError } from "./bridge/simulation-client";
import { attachCameraControls, createCamera } from "./camera/camera-controller";
import { createRenderer } from "./render/engine";
import { createGameScene } from "./render/scene";
import { createDebugOverlay } from "./ui/debug-overlay";
import { UI_STRINGS } from "./ui/strings";
import {
  GAME_CONSTANTS,
  MENU_PLANET,
  ROAD_PROFILES,
  STREAMING_FRAME,
} from "@vgdev/shared";
import type {
  DemolishResultMessage,
  RoadPreviewResult,
  RoadProfileId,
  RoadRulersResultMessage,
  SimWorkerCommand,
  TrafficDebugData,
  VehicleFrameMessage,
  WorkerEventMessage,
} from "@vgdev/shared";
import { ChunkMeshSet } from "./streaming/chunk-meshes";
import { shiftedOrigin } from "./streaming/chunk-plan";
import { ChunkStreamer } from "./streaming/chunk-streamer";
import { TerrainMeshQueue } from "./streaming/terrain-mesh-queue";
import { startPwaUi } from "./pwa/pwa-ui";
import { GraphicsController } from "./render/graphics";
import { attachFogRing } from "./render/fog-ring";
import { createInfoWhite } from "./render/info-white";
import { InfoLayerController } from "./render/info-layers/controller";
import { InfoDataStore } from "./render/info-layers/data-store";
import { debugField } from "./bridge/info-layer-debug";
import { createInfoWhiteControls } from "./ui/info-white-controls";
import {
  createBuildingSelection,
  type BuildingSelection,
} from "./ui/building-selection";
import {
  cameraViewHeightFromZoom,
  clampCameraTarget,
  clampCameraViewHeight,
} from "./camera/camera-math";
/** Starts the game client, simulation worker, and rendering lifecycle. */
import {
  DEFAULT_GRAPHICS_SETTINGS,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type GraphicsSettings,
} from "./render/graphics-settings";
import { createGraphicsPanel, type GraphicsPanel } from "./ui/graphics-panel";
import { sharedTerrainArt } from "./render/terrain-material";
import {
  createRoadCatalogPreview,
  createRoadPathPreview,
} from "./render/road-catalog-preview";
import {
  createBuildingPreview,
  createReferenceModelPreview,
} from "./render/building-preview";
import { createBuildingConstructionPreview } from "./render/building-construction-preview";
import { roadPathExamples } from "./test-scenes/road-previews";
import type { WaterFixture } from "./streaming/water-fixture";
import {
  createTerrainTools,
  isSurfaceTool,
  type TerrainTool,
} from "./ui/terrain-tools";
import { createRoadTools } from "./ui/road-tools";
import { createDemolitionTool } from "./ui/demolition-tool";
import { createCityDemand } from "./ui/city-demand";
import { createZoneTool } from "./ui/zone-tool";
import { layerTileColors } from "./render/info-layers/mini-map-field";
import { createLayerChoice } from "./ui/layer-choice";
import { createLayersPanel } from "./ui/layers-panel";
import { createBuildToolsPanel, type BuildToolsPanel } from "./ui/tools/panel";
import {
  buildingAssetId,
  isDeveloperTool,
  type ActiveToolId,
} from "./ui/tools/registry";
import { workerErrorReason } from "./ui/worker-error";
import { TerrainShadows } from "./render/terrain-shadows";
import { createMiniMap, type MiniMap } from "./ui/mini-map";
import { createTimeControls } from "./ui/time-controls";
import {
  createNewGameMenu,
  generateRandomSeed,
  MAP_PRESETS,
  type CityAction,
  type NewGameMenu,
  type NewWorldOptions,
} from "./ui/new-game-menu";
import {
  AUTOSAVE_GENERATOR_FINGERPRINT,
  createCityId,
  isAutosaveGeneratorCompatible,
  loadCitySlots,
  savedCityState,
  loadCurrentCityId,
  saveCityLocation,
  saveAutosave,
  selectCurrentCity,
  type NewCitySlot,
  type SavedCameraState,
  type SavedCitySlot,
  type SavedWorldMetadata,
} from "./ui/autosave";
import {
  choosePlanetLocation,
  type CityPreset,
  type PlanetLocation,
} from "./ui/menu-planet/city-location";
import { createCityMenu, type CityMenu } from "./ui/menu-planet/city-menu";
import { createCityLoadProgress } from "./ui/menu-planet/city-load-progress";
import { runCityFlight } from "./ui/menu-planet/city-flight";
import {
  createCitySelection,
  NEW_CITY_SITE_ID,
} from "./ui/menu-planet/city-selection";
import { generateCityName } from "./ui/city-names";
import { createWorldLoadingPanel } from "./ui/world-loading";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { LaneOverlay } from "./render/lane-overlay";
import { TripMarkerOverlay } from "./render/trip-marker-overlay";
import { BuildingLayer } from "./render/building-layer";
import { decodeChunkBuildings } from "./streaming/chunk-buildings";
import { StreamedBuildings } from "./streaming/streamed-buildings";
import { TrafficGateOverlay } from "./render/traffic-gate-overlay";
import { VehicleRenderer } from "./render/vehicle-renderer";
import {
  createTrafficDebugPanel,
  type TrafficDebugPanel,
  type TrafficDebugState,
} from "./ui/traffic-debug-panel";
import { createDebugTools, nextWallType } from "./ui/debug-tools";
import { createBuildingTool } from "./ui/building-tool";
import { createIntersectionPanel } from "./ui/intersection-panel";
import { attachRenderRecovery } from "./render/render-recovery";
import { PerfRecorder, type PerfValue } from "./render/perf-recorder";
import { mergeTrafficFrameStats } from "./render/traffic-perf-sample";
import { activeMeshStats, MESH_CATEGORIES } from "./render/perf-metrics";
import { createPerfRecordPanel } from "./ui/perf-record-panel";
import { SceneInstrumentation } from "@babylonjs/core/Instrumentation/sceneInstrumentation.js";
import { EngineInstrumentation } from "@babylonjs/core/Instrumentation/engineInstrumentation.js";
import "@babylonjs/core/Engines/Extensions/engine.query.js";
import { enableInstalledFullscreen } from "./pwa/fullscreen";
import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import {
  createTrafficBenchPlan,
  trafficBenchSceneParameters,
  type TrafficBenchReport,
} from "./test-scenes/traffic-bench";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) {
  throw new Error("Application root element was not found.");
}
const applicationRoot = app;
const uiStrings = navigator.language.toLowerCase().startsWith("ru")
  ? UI_STRINGS.ru
  : UI_STRINGS.en;

let canvas = document.createElement("canvas");
canvas.className = "game-canvas";
canvas.setAttribute("aria-label", UI_STRINGS.en.canvasLabel);
app.append(canvas);

const overlay = createDebugOverlay(app);
const parameters = new URLSearchParams(location.search);
const isTestMode = parameters.has("test");
const trafficBenchOptions = trafficBenchSceneParameters(parameters);
const mapPresets = [
  ...MAP_PRESETS,
  "islands",
  "mountains",
  "bench_plateau",
] as const;

type WorldStartOptions = Omit<NewWorldOptions, "preset"> & {
  preset: string;
  camera?: { x: number; z: number; alpha: number; viewHeight: number };
  planet?: PlanetLocation;
  growthCatalogHash?: string;
  cityState?: ArrayBuffer;
};

interface BackgroundCityLoad {
  cityId: string;
  cityName: string;
  generation: number;
  status: "loading" | "ready";
  /** Monotonic 0–100 preparation progress shown on the planet point. */
  percent: number;
  progress: ReturnType<typeof createCityLoadProgress>;
  /** Set when the load prepares a city created at the new-city site. */
  newCity?: { id: string; name: string; planet: PlanetLocation };
  prepared?: {
    activate: (skipped: boolean) => Promise<void>;
    setFlight: (amount: number) => void;
  };
}

function isSupportedMapPreset(
  preset: string,
): preset is (typeof mapPresets)[number] {
  return mapPresets.some((supported) => supported === preset);
}

function isRoadTool(
  tool: ActiveToolId | null | undefined,
): tool is RoadProfileId {
  return (
    tool != null && Object.prototype.hasOwnProperty.call(ROAD_PROFILES, tool)
  );
}

function terrainToolFor(tool: ActiveToolId | null): TerrainTool {
  if (isSurfaceTool(tool)) return tool;
  switch (tool) {
    case "raise":
    case "lower":
    case "smooth":
    case "water":
    case "flatten":
    case "erase":
      return tool;
    default:
      return "navigate";
  }
}

function applyTestRotation(camera: ArcRotateCamera): void {
  const value = parameters.get("rotate");
  if (value === null || !isTestMode) return;
  const degrees = Number(value);
  if (![0, 90, 180, 270].includes(degrees)) {
    throw new Error("Test scene rotation must be 0, 90, 180, or 270.");
  }
  camera.alpha += (degrees * Math.PI) / 180;
}

function generatedWorldParameters(options?: WorldStartOptions): {
  seed: string;
  preset: (typeof mapPresets)[number];
  mapTiles: number;
  seaLevelSteps: number;
  treeDensityPercent: number;
  regionalLocked: boolean;
} {
  const transitScene = parameters.get("test") === "traffic_transit";
  const seed =
    options?.seed ??
    parameters.get("seed") ??
    trafficBenchOptions?.seed ??
    (transitScene ? "42" : "0");
  if (!/^(0|[1-9][0-9]*)$/.test(seed)) {
    throw new Error(`Invalid seed: ${seed}`);
  }
  try {
    if (BigInt(seed) > BigInt("18446744073709551615")) {
      throw new Error(`Invalid seed: ${seed}`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Invalid seed")) {
      throw error;
    }
    throw new Error(`Invalid seed: ${seed}`);
  }

  // Test and preview scenes keep the small plain map so their goldens stay stable.
  const preset =
    (options?.trafficBench ? "bench_plateau" : options?.preset) ??
    parameters.get("preset") ??
    (trafficBenchOptions
      ? "bench_plateau"
      : transitScene
        ? "river-valley"
        : isTestMode || waterPreview
          ? "plain"
          : "coast");
  if (!isSupportedMapPreset(preset)) {
    throw new Error(`Invalid preset: ${preset}`);
  }
  if (preset === "islands" && options?.savedChunks === undefined) {
    throw new Error(`Preset is not available for new worlds: ${preset}`);
  }

  const mapParameter = parameters.get("map");
  const mapTiles =
    options?.mapTiles ??
    (trafficBenchOptions
      ? trafficBenchOptions.size
      : mapParameter === null
        ? isTestMode || waterPreview
          ? GAME_CONSTANTS.streaming.defaultMapTilesPerEdge
          : GAME_CONSTANTS.streaming.stressMapTilesPerEdge
        : Number(mapParameter));
  const mapSizeOptions: readonly number[] =
    GAME_CONSTANTS.streaming.mapSizeOptions;
  if (!mapSizeOptions.includes(mapTiles)) {
    throw new Error(`Invalid map size: ${mapParameter}`);
  }

  const seaLevelParameter = parameters.get("sea");
  const seaLevelSteps =
    options?.seaLevelSteps ??
    (seaLevelParameter === null
      ? GAME_CONSTANTS.terrain.seaLevelSteps
      : Number(seaLevelParameter));
  const treeDensityParameter = parameters.get("trees");
  const treeDensityPercent =
    treeDensityParameter === null
      ? graphicsSettings.decorationDensityPercent
      : Number(treeDensityParameter);
  const heightLimit = 2 ** (GAME_CONSTANTS.terrain.storedHeightBits - 1);
  if (
    !Number.isInteger(seaLevelSteps) ||
    seaLevelSteps < -heightLimit ||
    seaLevelSteps >= heightLimit
  ) {
    throw new Error(`Invalid sea level: ${seaLevelParameter}`);
  }
  if (
    !Number.isInteger(treeDensityPercent) ||
    treeDensityPercent < GAME_CONSTANTS.vegetation.densityMinPercent ||
    treeDensityPercent > GAME_CONSTANTS.vegetation.densityMaxPercent
  ) {
    throw new Error(`Invalid tree density: ${treeDensityParameter}`);
  }

  return {
    seed,
    preset,
    mapTiles,
    seaLevelSteps,
    treeDensityPercent,
    regionalLocked: options?.regionalLocked ?? false,
  };
}
const waterScenes: readonly WaterFixture[] = [
  "water_river_3drops",
  "water_depths",
  "water_slope_seam",
  "quay",
];
const previewParameter = parameters.get("preview");
const previewScene = isTestMode
  ? undefined
  : previewParameter === "water"
    ? "water_river_3drops"
    : waterScenes.find((scene) => scene === previewParameter);
const waterPreview = previewScene !== undefined;
let tools: ReturnType<typeof createTerrainTools> | undefined;
let roadTools: ReturnType<typeof createRoadTools> | undefined;
let demolitionTool: ReturnType<typeof createDemolitionTool> | undefined;
let zoneTool: ReturnType<typeof createZoneTool> | undefined;
let debugTools: ReturnType<typeof createDebugTools> | undefined;
let buildingTool: ReturnType<typeof createBuildingTool> | undefined;
let disposeIntersection: (() => void) | undefined;
let buildingSelection: BuildingSelection | undefined;
let buildTools: BuildToolsPanel | undefined;
let toolsLocked = false;
let pwaPanel: HTMLElement | undefined;
if (__PWA_ENABLED__ && !isTestMode && !waterPreview) {
  enableInstalledFullscreen();
  pwaPanel = startPwaUi(app, canvas, (locked) => {
    toolsLocked = locked;
    canvas.inert = locked;
    if (tools) {
      if (locked) tools.cancel();
    }
    if (roadTools) {
      roadTools.setLocked(locked);
      if (locked) roadTools.clearPreview();
    }
    demolitionTool?.setLocked(locked);
    zoneTool?.setLocked(locked);
    if (buildTools) {
      if (locked) buildTools.close();
      buildTools.root.inert = locked;
    }
    newGameMenu?.setLocked(locked);
    if (graphicsPanel) graphicsPanel.root.inert = locked;
    if (mainMenuButton) mainMenuButton.root.disabled = locked;
    if (timeControls) timeControls.root.inert = locked;
  });
}
// Test scenes ignore stored settings to stay deterministic.
const requestedTestShadowMapSize = parameters.get("shadowMapSize");
const testShadowMapSize =
  requestedTestShadowMapSize === null
    ? GAME_CONSTANTS.graphics.testShadowMapSize
    : Number(requestedTestShadowMapSize);
if (
  isTestMode &&
  !(GAME_CONSTANTS.graphics.shadowMapSizeOptions as readonly number[]).includes(
    testShadowMapSize,
  )
) {
  throw new Error(
    `Invalid test shadow map size: ${requestedTestShadowMapSize}`,
  );
}
const graphicsSettings: GraphicsSettings = isTestMode
  ? {
      ...DEFAULT_GRAPHICS_SETTINGS,
      msaa: true,
      shaderPrecision: "high",
      chunkBorders: true,
      decorationDensityPercent: GAME_CONSTANTS.vegetation.defaultDensityPercent,
      decorationLodViewHeight: GAME_CONSTANTS.vegetation.lodViewHeightMeters,
      vehicleLodViewHeight:
        GAME_CONSTANTS.traffic.vehicleRender.rectLodViewHeightMeters,
      buildingLodViewHeight: GAME_CONSTANTS.building.lodViewHeightMeters,
      tripIntensity: GAME_CONSTANTS.traffic.tripIntensity.defaultMultiplier,
      shadows: parameters.get("shadows") === "on",
      shadowMapSize: testShadowMapSize,
      naturalColorCorrection: parameters.get("colorCorrection") === "on",
      ssao: parameters.get("ssao") === "on",
    }
  : loadGraphicsSettings(localStorage);
let graphicsPanel: GraphicsPanel | undefined;
const perfRecorder = new PerfRecorder();
let perfRecordingRevision = 0;
let perfMeta: (() => Record<string, PerfValue>) | undefined;
function stopPerformanceRecording(show: boolean) {
  const csv = perfRecorder.stop();
  perfPanel?.setRecording(false);
  perfPanel?.showLog(csv);
  if (!show && perfPanel) perfPanel.dialog.hidden = true;
}
const perfPanel =
  isTestMode || waterPreview
    ? undefined
    : createPerfRecordPanel(applicationRoot, uiStrings, () => {
        if (perfRecorder.recording) {
          stopPerformanceRecording(true);
        } else {
          perfRecordingRevision++;
          perfRecorder.start(performance.now(), perfMeta?.() ?? {});
          perfPanel?.setRecording(true);
        }
      });
if (perfPanel) perfPanel.button.hidden = true;
overlay.setStatus(UI_STRINGS.en.rendererStarting);
let simulationClient: SimulationClient | undefined;
let disposeStreaming: (() => void) | undefined;
let activeRenderer: Awaited<ReturnType<typeof createRenderer>> | undefined;
let mainMenuButton: PauseMenu | undefined;
let settingsSection: HTMLElement | undefined;
let timeControls: ReturnType<typeof createTimeControls> | undefined;
let newGameMenu: NewGameMenu | undefined;
let savedSlot: SavedCitySlot | undefined;
let savedCities: SavedCitySlot[] = [];
const citySelection = createCitySelection();
const damagedCityNotices = new Set<string>();
let lastEnteredCityId: string | undefined;
let currentCityId = "";
let currentCityName = "";
let cityPlanetMenu: CityMenu | undefined;
let newCitySite: PlanetLocation | undefined;
let cityFlightInProgress = false;
let leavingCity = false;
let activeMiniMap: MiniMap | undefined;
let cameraStateSnapshot: (() => SavedCameraState) | undefined;
let autosaveTimer: number | undefined;
let autosaveQueue: Promise<void> = Promise.resolve();
let activeWorldParameters:
  | {
      seed: string;
      preset: (typeof mapPresets)[number];
      mapTiles: number;
      seaLevelSteps: number;
      regionalLocked: boolean;
      planet?: PlanetLocation;
    }
  | undefined;
let backgroundLoadGeneration = 0;
let backgroundCityLoad: BackgroundCityLoad | undefined;
const worldLoading = createWorldLoadingPanel(app, {
  onCancel: cancelBackgroundCityLoad,
  onEnter: enterBackgroundCity,
  onCreateCity: createNewCityAfterLoadError,
});
const loadingScreen = worldLoading.root;

function cityPreset(preset: string): CityPreset {
  return preset === "coast" || preset === "river-valley" ? preset : "plain";
}

async function restoreCityLocations(
  cities: readonly SavedCitySlot[],
): Promise<SavedCitySlot[]> {
  const locations: PlanetLocation[] = [];
  const updated: SavedCitySlot[] = [];
  for (const city of [...cities].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  )) {
    const world = city.metadata.worldJson;
    let planet = world?.planet;
    if (
      !planet &&
      isAutosaveGeneratorCompatible(city.metadata) &&
      world?.source?.kind === "generated" &&
      /^\d+$/.test(world.source.seed) &&
      typeof world.source.preset === "string"
    ) {
      planet = choosePlanetLocation(
        world.source.seed,
        cityPreset(world.source.preset),
        locations,
      );
      const withLocation: SavedCitySlot = {
        ...city,
        metadata: {
          ...city.metadata,
          worldJson: { ...world, planet },
        },
      };
      await saveCityLocation(city.id, planet);
      updated.push(withLocation);
    } else {
      updated.push(city);
    }
    if (planet) locations.push(planet);
  }
  return updated.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function savedCityLocations(): PlanetLocation[] {
  return savedCities.flatMap(({ metadata }) =>
    metadata.worldJson?.planet ? [metadata.worldJson.planet] : [],
  );
}

function chooseNewCitySite(
  extra: readonly PlanetLocation[] = [],
): PlanetLocation {
  return choosePlanetLocation(generateRandomSeed(), "plain", [
    ...savedCityLocations(),
    ...extra,
  ]);
}

function showCityPlanetMenu(): CityMenu {
  cityPlanetMenu?.dispose();
  cityPlanetMenu = createCityMenu(applicationRoot, {
    onActivate: activateCity,
    onSelect: selectSavedCity,
    labels: { newCity: uiStrings.createCity },
  });
  renderCitySelection();
  return cityPlanetMenu;
}

function renderCitySelection(): void {
  const selection = citySelection.snapshot;
  newCitySite ??= chooseNewCitySite();
  cityPlanetMenu?.setCities(
    selection.cities,
    selection.selectedId,
    newCitySite,
  );
  newGameMenu?.setCities(selection, selectSavedCity);
  newGameMenu?.setSaveState(
    selection.selected !== undefined &&
      isAutosaveGeneratorCompatible(selection.selected.metadata),
  );
  renderCityLoad();
}

function renderCityLoad(): void {
  const load = backgroundCityLoad;
  cityPlanetMenu?.setLoad(
    load && {
      id: load.cityId,
      percent: load.percent,
      ready: load.status === "ready",
      name: load.cityName,
    },
  );
  const { selectedId } = citySelection.snapshot;
  const action: CityAction =
    load && load.cityId === selectedId
      ? load.status === "ready"
        ? { kind: "enter" }
        : { kind: "loading", percent: load.percent }
      : selectedId === NEW_CITY_SITE_ID
        ? { kind: "create" }
        : { kind: "load" };
  newGameMenu?.setCityAction(action);
}

function setBackgroundProgress(load: BackgroundCityLoad, value: number): void {
  load.progress.update(value);
}

function startBackgroundProgress(generation: number) {
  return createCityLoadProgress((percent) => {
    const load = backgroundCityLoad;
    if (!load || load.generation !== generation || load.status !== "loading")
      return;
    load.percent = percent;
    renderCityLoad();
  });
}

function setBackgroundMetadataProgress(
  generation: number | undefined,
  share: number,
): void {
  if (generation === undefined) return;
  const load = backgroundCityLoad;
  if (!load || load.generation !== generation || load.status !== "loading")
    return;
  const clampedShare = Math.max(0, Math.min(1, share));
  setBackgroundProgress(load, MENU_PLANET.loadProgress.metadata * clampedShare);
}

/**
 * Only changes the selection; a saved city loads from an explicit action.
 * Choosing the new-city site opens its form straight away.
 */
function selectSavedCity(id: string): void {
  if (cityFlightInProgress) return;
  const alreadySelected = id === citySelection.snapshot.selectedId;
  if (!citySelection.select(id) && id !== NEW_CITY_SITE_ID) {
    console.warn("Cannot select a city that is no longer saved.", id);
    return;
  }
  renderCitySelection();
  if (alreadySelected) cityPlanetMenu?.focusCity(id);
  else if (id === NEW_CITY_SITE_ID) {
    if (backgroundCityLoad?.cityId !== NEW_CITY_SITE_ID)
      newGameMenu?.showNewMap();
  } else newGameMenu?.closeNewMap();
}

function activateCity(id: string): void {
  if (cityFlightInProgress) return;
  selectSavedCity(id);
  runSelectedCityAction();
}

function runSelectedCityAction(): void {
  if (cityFlightInProgress) return;
  const { selectedId, selected } = citySelection.snapshot;
  if (!selectedId) return;
  const load = backgroundCityLoad;
  if (load?.cityId === selectedId) {
    if (load.status === "ready") enterBackgroundCity();
    return;
  }
  if (selectedId === NEW_CITY_SITE_ID) newGameMenu?.showNewMap();
  else if (selected) beginBackgroundCityLoad(selected);
}

function savedCityStartOptions(city: SavedCitySlot): WorldStartOptions {
  const world = city.metadata.worldJson;
  return {
    seed: world.source.seed,
    preset: world.source.preset,
    mapTiles: world.bounds.max_x - world.bounds.min_x + 1,
    savedChunks: city.metadata.chunks,
    trafficState: city.metadata.traffic,
    tripMarkers: world.debug?.trip_markers,
    seaLevelSteps: world.sea_level,
    regionalLocked: world.regional_locked ?? false,
    growthCatalogHash: world.building_catalog_hash,
    cityState: savedCityState(city.metadata.city),
    cityName: city.name,
    ...(city.camera
      ? {
          camera: {
            x: city.camera.x,
            z: city.camera.z,
            alpha: city.camera.alpha,
            viewHeight: cameraViewHeightFromZoom(city.camera.zoom),
          },
        }
      : {}),
  };
}

function stopCurrentGame(options: { preserveMenu?: boolean } = {}): void {
  backgroundLoadGeneration++;
  backgroundCityLoad?.progress.stop();
  backgroundCityLoad = undefined;
  activeWorldParameters = undefined;
  if (autosaveTimer !== undefined) {
    window.clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
  }
  worldLoading.hide();
  perfMeta = undefined;
  if (perfPanel) perfPanel.button.hidden = true;
  disposeStreaming?.();
  disposeStreaming = undefined;
  simulationClient?.dispose();
  simulationClient = undefined;
  mainMenuButton?.dispose();
  mainMenuButton = undefined;
  timeControls?.dispose();
  timeControls = undefined;
  activeRenderer?.engine.stopRenderLoop();
  activeRenderer?.engine.dispose();
  activeRenderer = undefined;
  activeMiniMap = undefined;
  cameraStateSnapshot = undefined;
  if (!options.preserveMenu) {
    cityPlanetMenu?.dispose();
    cityPlanetMenu = undefined;
  }
  canvas.hidden = true;
  canvas.inert = false;
  overlay.root.style.display = "";
  applicationRoot.dataset.worldStatus = "menu";
  renderCityLoad();
}

function beginBackgroundCityLoad(city: SavedCitySlot): void {
  if (cityFlightInProgress || backgroundCityLoad?.cityId === city.id) return;
  stopCurrentGame({ preserveMenu: true });
  const generation = backgroundLoadGeneration;
  newGameMenu?.show();
  cityPlanetMenu?.focusCity(city.id);
  if (!isAutosaveGeneratorCompatible(city.metadata)) {
    worldLoading.setError(city.name, uiStrings.autosaveMismatch);
    return;
  }

  backgroundCityLoad = {
    cityId: city.id,
    cityName: city.name,
    generation,
    status: "loading",
    percent: 0,
    progress: startBackgroundProgress(generation),
  };
  renderCityLoad();
  canvas.inert = true;
  void startGame(savedCityStartOptions(city), generation).catch(
    (error: unknown) => reportStartError(error, generation),
  );
}

function beginNewCityLoad(options: NewWorldOptions): void {
  if (cityFlightInProgress) return;
  const planet = newCitySite ?? chooseNewCitySite();
  const name =
    options.cityName?.trim() ||
    generateCityName(
      uiStrings === UI_STRINGS.ru ? "ru" : "en",
      citySelection.snapshot.cities.map((city) => city.name),
    );
  stopCurrentGame({ preserveMenu: true });
  const generation = backgroundLoadGeneration;
  citySelection.select(NEW_CITY_SITE_ID);
  backgroundCityLoad = {
    cityId: NEW_CITY_SITE_ID,
    cityName: name,
    generation,
    status: "loading",
    percent: 0,
    progress: startBackgroundProgress(generation),
    newCity: { id: createCityId(), name, planet },
  };
  newGameMenu?.show();
  renderCitySelection();
  canvas.inert = true;
  void startGame({ ...options, cityName: name, planet }, generation).catch(
    (error: unknown) => reportStartError(error, generation),
  );
}

function reportBackgroundLoadError(error: Error, generation: number): void {
  const load = backgroundCityLoad;
  if (!load || load.generation !== generation) return;
  stopCurrentGame({ preserveMenu: true });
  worldLoading.setError(load.cityName, error.message);
}

function cancelBackgroundCityLoad(): void {
  if (cityFlightInProgress) return;
  if (!backgroundCityLoad) {
    worldLoading.hide();
    return;
  }
  stopCurrentGame({ preserveMenu: true });
}

function enterBackgroundCity(): void {
  const load = backgroundCityLoad;
  if (cityFlightInProgress || !load || load.status !== "ready") return;
  const snapshot = citySelection.snapshot;
  if (snapshot.selectedId !== load.cityId) return;
  const city = snapshot.selected;
  const prepared = load.prepared;
  const planet = cityPlanetMenu;
  if (!prepared || !planet || !simulationClient?.isReady()) {
    reportBackgroundLoadError(
      new Error("The prepared city is no longer ready."),
      load.generation,
    );
    return;
  }
  cityFlightInProgress = true;
  const depart = planet.flight(load.cityId, false);
  let switched = false;
  void runCityFlight(applicationRoot, uiStrings.skipCityFlight, {
    direction: "enter",
    depart,
    async swap(skipped) {
      if (backgroundCityLoad !== load || !simulationClient?.isReady()) {
        throw new Error("The prepared city is no longer ready.");
      }
      switched = true;
      newGameMenu?.hide();
      planet.dispose();
      cityPlanetMenu = undefined;
      await prepared.activate(skipped);
      backgroundCityLoad = undefined;
      if (load.newCity) {
        savedSlot = undefined;
        currentCityId = load.newCity.id;
        currentCityName = load.newCity.name;
        newCitySite = chooseNewCitySite([load.newCity.planet]);
        citySelection.select(load.newCity.id);
        void flushAutosave().catch(reportSaveError);
      } else if (city) {
        savedSlot = city;
        currentCityId = city.id;
        currentCityName = city.name;
        lastEnteredCityId = city.id;
        void queueAutosave(() => selectCurrentCity(city.id)).catch(
          reportSaveError,
        );
      }
    },
    arrive: prepared.setFlight,
  })
    .then(() => {
      worldLoading.hide();
      delete applicationRoot.dataset.screen;
      applicationRoot.dataset.worldStatus = "ready";
      canvas.inert = false;
      overlay.root.style.display = "";
      roadTools?.setLocked(toolsLocked);
      demolitionTool?.setLocked(toolsLocked);
      zoneTool?.setLocked(toolsLocked);
      if (buildTools) buildTools.root.inert = toolsLocked;
      if (timeControls) timeControls.root.hidden = false;
      if (mainMenuButton) {
        mainMenuButton.root.hidden = false;
        mainMenuButton.root.disabled = false;
        mainMenuButton.root.focus({ preventScroll: true });
      }
    })
    .catch((error: unknown) => {
      if (switched) reportStartError(error);
      else {
        depart(0);
        reportStartError(error, load.generation);
      }
    })
    .finally(() => {
      cityFlightInProgress = false;
    });
}

function createNewCityAfterLoadError(): void {
  if (cityFlightInProgress) return;
  if (backgroundCityLoad) stopCurrentGame({ preserveMenu: true });
  worldLoading.hide();
  selectSavedCity(NEW_CITY_SITE_ID);
  newGameMenu?.showNewMap();
}

function flushAutosave(): Promise<void> {
  const client = simulationClient;
  const world = activeWorldParameters;
  if (
    !client?.isReady() ||
    !world ||
    !currentCityId ||
    !cameraStateSnapshot ||
    backgroundCityLoad ||
    isTestMode ||
    waterPreview
  )
    return autosaveQueue;
  const city: NewCitySlot = {
    id: currentCityId,
    name: currentCityName,
    camera: cameraStateSnapshot(),
    thumbnail: activeMiniMap?.createSnapshot(),
  };
  return queueAutosave(async () => {
    const {
      chunks,
      tripMarkers,
      trafficState,
      growthCatalogHash,
      city: cityFile,
    } = await client.exportWorld();
    const { seed, preset, mapTiles, seaLevelSteps, regionalLocked } = world;
    const halfMap = mapTiles / 2;
    const currentCity = savedCities.find((entry) => entry.id === city.id);
    const presetForLocation = preset as CityPreset;
    const planet =
      currentCity?.metadata.worldJson?.planet ??
      world.planet ??
      choosePlanetLocation(
        seed,
        presetForLocation,
        savedCities
          .filter((entry) => entry.id !== city.id)
          .flatMap(({ metadata }) =>
            metadata.worldJson?.planet ? [metadata.worldJson.planet] : [],
          ),
      );
    const slot: SavedWorldMetadata = {
      generatorFingerprint: AUTOSAVE_GENERATOR_FINGERPRINT,
      worldJson: {
        version: 1,
        type: "finite",
        bounds: {
          min_x: -halfMap,
          min_z: -halfMap,
          max_x: halfMap - 1,
          max_z: halfMap - 1,
        },
        sea_level: seaLevelSteps,
        planet,
        regional_locked: regionalLocked,
        ...(growthCatalogHash
          ? { building_catalog_hash: growthCatalogHash }
          : {}),
        source: { kind: "generated", seed, preset },
        debug: { trip_markers: tripMarkers },
      },
      chunks,
      traffic: trafficState,
      city: cityFile,
    };
    const enteringNewCity =
      client === simulationClient &&
      city.id === currentCityId &&
      city.id !== lastEnteredCityId;
    await saveAutosave(slot, city, enteringNewCity);
    savedCities = await loadCitySlots(reportDamagedCity);
    if (client === simulationClient && city.id === currentCityId) {
      savedSlot = savedCities.find(({ id }) => id === city.id);
      if (enteringNewCity) lastEnteredCityId = city.id;
    }
    citySelection.update(savedCities, lastEnteredCityId);
    renderCitySelection();
  });
}

function queueAutosave(write: () => Promise<void>): Promise<void> {
  const save = autosaveQueue
    .catch((error: unknown) => {
      console.error("Previous save failed.", error);
    })
    .then(write);
  autosaveQueue = save;
  return save;
}

function reportDamagedCity(error: Error): void {
  if (damagedCityNotices.has(error.message)) return;
  damagedCityNotices.add(error.message);
  reportSaveError(error);
}

function reportSaveError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Autosave failed.", error);
  overlay.showNotice(`${uiStrings.autosaveFailed}: ${message}`);
}

async function startGame(
  options?: WorldStartOptions,
  backgroundGeneration?: number,
): Promise<void> {
  const background = backgroundGeneration !== undefined;
  let backgroundEntered = !background;
  const loadStartedAt = performance.now();
  const testScene = parameters.get("test");
  if (testScene === "building_preview") {
    await startBuildingPreview();
    return;
  }
  if (testScene === "building_construction") {
    await startBuildingConstructionPreview();
    return;
  }
  if (
    testScene === "road_catalog" ||
    testScene === "road_paths" ||
    testScene === "road_diagonal_intersections"
  ) {
    await startRoadCatalogPreview(
      testScene !== "road_catalog",
      testScene === "road_diagonal_intersections",
    );
    return;
  }
  if (!background) delete applicationRoot.dataset.screen;
  if (!isTestMode && !waterPreview && !background) {
    worldLoading.showBlocking();
  }
  const waterScene =
    previewScene ?? waterScenes.find((scene) => scene === testScene);
  if (
    testScene !== null &&
    testScene !== "grid_basic" &&
    testScene !== "chunk_seams" &&
    testScene !== "surface_paint" &&
    testScene !== "surface_smoothing" &&
    testScene !== "chunk_streaming" &&
    testScene !== "fog_ring" &&
    testScene !== "cliff_corners" &&
    testScene !== "road_catalog" &&
    testScene !== "road_surfaces" &&
    testScene !== "road_connections" &&
    testScene !== "road_median_diagonal" &&
    testScene !== "road_levels" &&
    testScene !== "road_ramp_river" &&
    testScene !== "road_ramp_diagonal_bridge" &&
    testScene !== "road_bridge_crossing" &&
    testScene !== "road_bridge_junctions" &&
    testScene !== "road_highway_mountains" &&
    testScene !== "road_highway_median_ramp" &&
    testScene !== "road_highway_ramp_fork" &&
    testScene !== "road_auxiliary_lanes" &&
    testScene !== "road_highway_ramp_split" &&
    testScene !== "road_junction_corners" &&
    testScene !== "road_bridges" &&
    testScene !== "traffic_intersection" &&
    testScene !== "traffic_congestion" &&
    testScene !== "traffic_transit" &&
    testScene !== "traffic_city" &&
    testScene !== "traffic_bench" &&
    testScene !== "traffic_10k" &&
    testScene !== "traffic_20k" &&
    waterScene === undefined
  ) {
    throw new Error(`Unknown test scene: ${testScene}`);
  }
  const worldParameters = generatedWorldParameters(options);
  const {
    seed,
    preset,
    mapTiles,
    seaLevelSteps,
    treeDensityPercent,
    regionalLocked,
  } = worldParameters;
  const autosaveParameters = {
    seed,
    preset,
    mapTiles,
    seaLevelSteps,
    regionalLocked,
    planet: options?.planet,
  };
  if (!background) activeWorldParameters = autosaveParameters;
  const benchTrafficConfig =
    trafficBenchOptions ??
    (options?.trafficBench
      ? { size: mapTiles, vehicles: options.trafficBench.vehicles, seed }
      : undefined);
  const benchTrafficScene = benchTrafficConfig !== undefined;
  const terrainArtPromise = sharedTerrainArt();
  const loadWorkMs: Record<string, number> = {};
  let loadSummary: string | undefined;
  let initialChunksStartedAt: number | undefined;
  let initialChunksReadyAt: number | undefined;
  let firstChunkAt: number | undefined;
  let firstMeshAt: number | undefined;
  let visibleMeshesAt: number | undefined;
  let loadRenderMs = 0;
  let loadFrames = 0;
  let lastHiddenRender = -Infinity;
  let natureMs = 0;
  let natureMaxMs = 0;
  graphicsSettings.decorationDensityPercent = treeDensityPercent;
  graphicsPanel?.setDecorationDensityPercent(treeDensityPercent);

  const client = simulationClient ?? new SimulationClient();
  simulationClient = client;
  const clientSubscriptions: Array<() => void> = [];
  const trackClientSubscription = (unsubscribe: () => void): (() => void) => {
    clientSubscriptions.push(unsubscribe);
    return unsubscribe;
  };
  const disposeClientSubscriptions = () => {
    for (const unsubscribe of clientSubscriptions.splice(0)) unsubscribe();
  };
  const previousDisposeStreaming = disposeStreaming;
  disposeStreaming = () => {
    disposeClientSubscriptions();
    previousDisposeStreaming?.();
  };
  if (benchTrafficScene || background) {
    trackClientSubscription(
      client.onWorkerEvent((event) => {
        if (event.kind !== "load_phase" || loadSummary !== undefined) return;
        loadWorkMs[event.phase] = event.durationMs;
      }),
    );
  }
  setBackgroundMetadataProgress(backgroundGeneration, 0.1);
  await client.waitUntilReady();
  setBackgroundMetadataProgress(backgroundGeneration, 0.25);
  if (background && backgroundCityLoad?.generation !== backgroundGeneration)
    return;
  const ping = await client.ping();
  setBackgroundMetadataProgress(backgroundGeneration, 0.4);
  if (background && backgroundCityLoad?.generation !== backgroundGeneration)
    return;
  console.info("Simulation core ready.", {
    version: ping.coreVersion,
    timestampMs: ping.timestampMs,
  });
  const halfMap = mapTiles / 2;
  const worldBounds = {
    minX: -halfMap,
    minZ: -halfMap,
    maxX: halfMap - 1,
    maxZ: halfMap - 1,
  };
  const ringTiles =
    GAME_CONSTANTS.mapGenerator.fogRingChunks *
    GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const generationBounds = {
    minX: worldBounds.minX - ringTiles,
    minZ: worldBounds.minZ - ringTiles,
    maxX: worldBounds.maxX + ringTiles,
    maxZ: worldBounds.maxZ + ringTiles,
  };
  if (!background) {
    applicationRoot.dataset.worldStatus = "generating";
    overlay.setStatus(`Generating ${preset} map: seed ${seed}`);
  }
  // Overlap the mesh module and WASM with world creation, including menu loads.
  let earlyMeshWorker =
    benchTrafficScene || background
      ? new Worker(new URL("./streaming/mesh-worker.ts", import.meta.url), {
          type: "module",
          name: "mesh-worker",
        })
      : undefined;
  const disposeBeforeWarmup = disposeStreaming;
  disposeStreaming = () => {
    earlyMeshWorker?.terminate();
    disposeBeforeWarmup();
  };
  // If module loading fails before the queue attaches, let it retry normally.
  const abandonWarmup = () => {
    earlyMeshWorker?.terminate();
    earlyMeshWorker = undefined;
  };
  earlyMeshWorker?.addEventListener("error", abandonWarmup);
  const worldStartedAt = performance.now();
  setBackgroundMetadataProgress(backgroundGeneration, 0.5);
  await client.initializeWorld({
    bounds: worldBounds,
    profileTrafficLoad: benchTrafficScene,
    source: {
      kind: "generated",
      seed,
      preset,
      seaLevelSteps,
      regionalLocked,
      savedChunks: options?.savedChunks,
      tripMarkers: options?.tripMarkers,
      trafficState: options?.trafficState,
      // Test and benchmark scenes stay static so their goldens and timings hold.
      growth:
        testScene === null && !benchTrafficScene
          ? {
              savedCatalogHash: options?.growthCatalogHash,
              cityState: options?.cityState,
            }
          : undefined,
    },
  });
  if (background && backgroundCityLoad?.generation !== backgroundGeneration)
    return;
  setBackgroundMetadataProgress(backgroundGeneration, 0.75);
  if (client.cityFileRejected) {
    overlay.showNotice(uiStrings.cityFileRejected);
  }
  const worldReadyAt = performance.now();
  if (!background) {
    applicationRoot.dataset.worldStatus = "ready";
    overlay.setStatus("Generated world ready");
  }

  let fatalWorkerError: SimulationError | undefined;
  client.sendCommand({
    t: "sim.intensity",
    value: graphicsSettings.tripIntensity,
  });
  if (background) client.sendCommand({ t: "sim.speed", value: 0 });
  let reportWorkerFailure = (error: SimulationError) => {
    fatalWorkerError = error;
  };
  const unsubscribeClientError = trackClientSubscription(
    client.onError((error) => {
      if (
        background &&
        !backgroundEntered &&
        backgroundCityLoad?.generation !== backgroundGeneration
      )
        return;
      if (error.fatal) {
        reportWorkerFailure(error);
      } else {
        overlay.showNotice(
          `${uiStrings.errorNotice}: ${workerErrorReason(error, uiStrings)}`,
        );
      }
    }),
  );
  const cityTrafficScene = testScene === "traffic_city";
  if (cityTrafficScene) {
    let setupError: SimulationError | undefined;
    const unsubscribe = client.onError((error) => {
      setupError = error;
    });
    try {
      client.sendCommand({
        t: "road.build",
        path: [
          [-5, 0],
          [5, 0],
        ],
        profile: "street",
        heightMode: "follow",
        level: 0,
      });
      client.sendCommand({
        t: "debug.marker.place",
        tile: [-3, -1],
        kind: "depot",
        size: 4,
      });
      client.sendCommand({
        t: "debug.marker.place",
        tile: [3, 1],
        kind: "shop",
        size: 4,
      });
      await client.ping();
      if (setupError) throw setupError;
    } finally {
      unsubscribe();
    }
  }

  let benchHash: string | undefined;
  let benchReport: TrafficBenchReport | undefined;
  if (benchTrafficConfig) {
    const plan = createTrafficBenchPlan(
      benchTrafficConfig.size,
      benchTrafficConfig.vehicles,
      benchTrafficConfig.seed,
    );
    let setupError: SimulationError | undefined;
    const unsubscribe = client.onError((error) => {
      setupError ??= error;
    });
    try {
      client.sendCommand({ t: "sim.speed", value: 1 });
      client.sendCommand({
        t: "sim.intensity",
        value: GAME_CONSTANTS.traffic.tripIntensity.defaultMultiplier,
      });
      for (const command of plan.commands) {
        client.sendCommand(command);
      }
      client.sendCommand({ t: "load.commands-complete" });
      await client.ping();
      if (setupError) throw setupError;
      benchHash = plan.hash;
      benchReport = plan.report;
      applicationRoot.dataset.trafficBenchHash = plan.hash;
      applicationRoot.dataset.trafficBenchReport = JSON.stringify(plan.report);
      console.info("Traffic bench generated.", plan.report, {
        hash: plan.hash,
        size: plan.options.size,
        seed: plan.options.seed,
      });
    } finally {
      unsubscribe();
    }
  }

  const commandsReadyAt = performance.now();
  let demandPanel: ReturnType<typeof createCityDemand> | undefined;
  if (testScene === null && !waterPreview) {
    const scheduleAutosave = () => {
      if (!backgroundEntered || client !== simulationClient || leavingCity)
        return;
      if (autosaveTimer !== undefined) window.clearTimeout(autosaveTimer);
      autosaveTimer = window.setTimeout(() => {
        autosaveTimer = undefined;
        void flushAutosave().catch(reportSaveError);
      }, GAME_CONSTANTS.autosave.debounceMs);
    };
    trackClientSubscription(client.onWorldDelta(scheduleAutosave));
    // Residents change without chunk edits, so they are saved at a slower pace.
    demandPanel = createCityDemand(
      applicationRoot,
      uiStrings,
      () => buildTools,
    );
    let populationSaveTimer: number | undefined;
    trackClientSubscription(
      client.onCitySummary((summary) => {
        demandPanel?.update(summary);
        applicationRoot.dataset.cityPopulation = String(summary.population);
        populationSaveTimer ??= window.setTimeout(() => {
          populationSaveTimer = undefined;
          scheduleAutosave();
        }, GAME_CONSTANTS.population.autosaveIntervalMs);
      }),
    );
  }

  const terrainArt = await terrainArtPromise;
  setBackgroundMetadataProgress(backgroundGeneration, 0.9);
  if (background && backgroundCityLoad?.generation !== backgroundGeneration)
    return;
  if (fatalWorkerError) throw fatalWorkerError;
  const isFixture =
    testScene === "chunk_seams" ||
    testScene === "surface_paint" ||
    testScene === "surface_smoothing" ||
    testScene === "cliff_corners" ||
    testScene === "road_surfaces" ||
    testScene === "road_connections" ||
    testScene === "road_median_diagonal" ||
    testScene === "road_levels" ||
    testScene === "road_ramp_river" ||
    testScene === "road_ramp_diagonal_bridge" ||
    testScene === "road_bridge_crossing" ||
    testScene === "road_bridge_junctions" ||
    testScene === "road_highway_mountains" ||
    testScene === "road_highway_median_ramp" ||
    testScene === "road_highway_ramp_fork" ||
    testScene === "road_auxiliary_lanes" ||
    testScene === "road_highway_ramp_split" ||
    testScene === "road_junction_corners" ||
    testScene === "road_bridges" ||
    testScene === "traffic_intersection" ||
    testScene === "traffic_congestion" ||
    waterScene !== undefined;
  const isStreaming =
    !isFixture &&
    (testScene === null ||
      testScene === "chunk_streaming" ||
      testScene === "fog_ring" ||
      testScene === "traffic_transit" ||
      benchTrafficScene ||
      cityTrafficScene);
  const liveTraffic =
    testScene === null ||
    testScene === "traffic_transit" ||
    benchTrafficScene ||
    cityTrafficScene;
  const renderer = await createRenderer(canvas, graphicsSettings);
  if (background && backgroundCityLoad?.generation !== backgroundGeneration) {
    renderer.engine.dispose();
    return;
  }
  activeRenderer = renderer;
  graphicsPanel?.setResolvedBackend(renderer.backend);
  const gameMaxFps = renderer.engine.maxFPS;
  if (background) renderer.engine.maxFPS = MENU_PLANET.maxFps;
  if (fatalWorkerError) throw fatalWorkerError;
  canvas.hidden = false;
  canvas.inert = background;
  if (background) overlay.root.style.display = "none";
  const { scene, ground, gridTexture } = createGameScene(
    renderer.engine,
    isStreaming
      ? GAME_CONSTANTS.grid.tilesPerChunkEdge
      : GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge,
  );
  // Before the world materials: their shaders then include the white world.
  const infoWhite =
    isStreaming || isFixture ? createInfoWhite(scene) : undefined;
  const infoData = infoWhite ? new InfoDataStore(scene) : undefined;
  if (testScene !== null || waterPreview) {
    if (testScene !== null) scene.animationsEnabled = false;
    scene.metadata = { seed, preset, seaLevelSteps };
    overlay.root.style.display = "none";
  }
  const camera = createCamera(
    "city-camera",
    scene,
    canvas,
    options?.camera?.viewHeight,
  );
  const fogRing = isStreaming ? attachFogRing(scene, worldBounds) : undefined;
  if (fogRing) infoWhite?.setPrewarmSetup(fogRing.attachMaterial);
  if (testScene === "fog_ring") {
    camera.target.x = -GAME_CONSTANTS.grid.metersPerChunkEdge;
    camera.target.z = worldBounds.minZ * GAME_CONSTANTS.grid.metersPerTile;
  }
  if (testScene === "traffic_transit") {
    camera.target.x = 28 * GAME_CONSTANTS.grid.metersPerTile;
  }
  if (options?.camera) {
    camera.target.x = options.camera.x;
    camera.target.z = options.camera.z;
    camera.alpha = options.camera.alpha;
  }
  if (testScene === "road_bridges") {
    const angle = Number(parameters.get("camera") ?? "0");
    if (!Number.isInteger(angle) || angle < 0 || angle > 2)
      throw new Error("Road bridge preview camera must be 0, 1, or 2.");
    camera.alpha += (angle * Math.PI) / 2;
  }
  applyTestRotation(camera);
  if (
    testScene === "road_junction_corners" ||
    ((testScene === "fog_ring" ||
      testScene === "road_levels" ||
      testScene === "road_ramp_diagonal_bridge" ||
      testScene === "road_bridge_junctions" ||
      testScene === "road_bridge_crossing" ||
      testScene === "road_highway_ramp_fork" ||
      testScene === "road_highway_ramp_split") &&
      parameters.has("focus"))
  ) {
    const [focusX, focusZ] = (parameters.get("focus") ?? "0,0")
      .split(",")
      .map(Number);
    if (!Number.isInteger(focusX) || !Number.isInteger(focusZ))
      throw new Error(`Scene ${testScene} focus must be tile x,z.`);
    camera.target.x = focusX * GAME_CONSTANTS.grid.metersPerTile;
    camera.target.z = focusZ * GAME_CONSTANTS.grid.metersPerTile;
  }
  scene.activeCamera = camera;

  let originX = 0;
  let originZ = 0;
  let lastTrafficView = -Infinity;
  let trafficFramePending = false;
  let originRevision = 0;
  let acknowledgedOrigin = 0;
  let cityTrafficVisible = false;
  let trafficDebugPanel: TrafficDebugPanel | undefined;
  let latestVehicleFrame: VehicleFrameMessage | undefined;
  let perfTrafficFrame:
    | Pick<VehicleFrameMessage, "count" | "tick" | "gameTimeSeconds" | "stats">
    | undefined;
  let perfVehicleFrames = 0;
  let perfChunkMessages = 0;
  let perfChunkHandleMs = 0;
  let perfChunkHandleMaxMs = 0;
  let perfWorkerChunkEvents = 0;
  let perfWorkerRebuildEvents = 0;
  let perfWorkerRebuildLostVehicles = 0;
  let perfWorkerLatestEventMs: number | undefined;
  const vehicleRenderer = new VehicleRenderer(scene);
  trackClientSubscription(
    client.onWorkerEvent((event: WorkerEventMessage) => {
      if (!perfRecorder.recording) return;
      perfWorkerLatestEventMs = event.atMs;
      if (event.kind === "chunk_batch") perfWorkerChunkEvents++;
      if (event.kind === "rebuild_transit") {
        perfWorkerRebuildEvents++;
        perfWorkerRebuildLostVehicles += event.vehiclesLost ?? 0;
      }
    }),
  );
  const unsubscribeVehicleFrames = trackClientSubscription(
    client.onVehicleFrame((frame) => {
      trafficFramePending = false;
      if (benchTrafficScene && loadSummary === undefined) {
        const firstVehicleAt = performance.now();
        if (
          initialChunksStartedAt === undefined ||
          initialChunksReadyAt === undefined
        )
          throw new Error("Incomplete traffic benchmark load timeline.");
        loadSummary = JSON.stringify({
          totalMs: firstVehicleAt - loadStartedAt,
          stagesMs: {
            startup: worldStartedAt - loadStartedAt,
            world: worldReadyAt - worldStartedAt,
            commands: commandsReadyAt - worldReadyAt,
            renderer: initialChunksStartedAt - commandsReadyAt,
            initialChunks: initialChunksReadyAt - initialChunksStartedAt,
            firstVehicleFrame: firstVehicleAt - initialChunksReadyAt,
          },
          workMs: loadWorkMs,
        });
        console.info(`load_phases=${loadSummary}`);
        if (perfPanel) perfPanel.button.hidden = false;
        miniMap?.startScan();
      }
      if (
        perfRecorder.recording &&
        activePerfRevision === perfRecordingRevision
      ) {
        perfVehicleFrames++;
        const { count, tick, gameTimeSeconds } = frame;
        perfTrafficFrame = {
          count,
          tick,
          gameTimeSeconds,
          stats: frame.stats
            ? mergeTrafficFrameStats(perfTrafficFrame?.stats, frame.stats)
            : perfTrafficFrame?.stats,
        };
      }
      if (acknowledgedOrigin !== originRevision) return;
      try {
        if (vehicleRenderer.update(frame, camera.target)) {
          latestVehicleFrame = frame;
          if (
            testScene === "traffic_transit" ||
            benchTrafficScene ||
            cityTrafficScene
          )
            overlay.setVehicleDrawCalls(vehicleRenderer.drawCallCount);
        }
        trafficDebugPanel?.updateFrame(frame.tick, frame.count, frame.stats);
        miniMap?.updateGameTime(frame.gameTimeSeconds);
        buildingLayer?.setGameTime(frame.gameTimeSeconds);
        if (cityTrafficScene && !cityTrafficVisible) {
          const data = new Float64Array(frame.buffer);
          const tile = GAME_CONSTANTS.grid.metersPerTile;
          for (
            let offset = 0;
            offset < data.length;
            offset += GAME_CONSTANTS.traffic.vehicleFrameComponents
          ) {
            if (
              data[offset + 5] ===
                GAME_CONSTANTS.traffic.vehicles.truck.typeIndex &&
              Math.abs(data[offset] + originX) <= 2 * tile &&
              Math.abs(data[offset + 2] + originZ) <= tile
            ) {
              cityTrafficVisible = true;
              break;
            }
          }
        }
      } catch (error) {
        reportActionError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }),
  );
  const sendOrigin = () => {
    vehicleRenderer.setOrigin(originX, originZ);
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    client.sendCommand({
      t: "origin.set",
      chunk: [originX / size, originZ / size],
    });
    if (!liveTraffic) return;
    latestVehicleFrame = undefined;
    const revision = ++originRevision;
    // The ordered pong separates old-origin frames from the new stream.
    void client.ping().then(() => {
      acknowledgedOrigin = revision;
      trafficFramePending = false;
    }, reportActionError);
  };
  const shadows = new TerrainShadows(scene, graphicsSettings.shadowMapSize);
  const meshes =
    isStreaming || isFixture
      ? new ChunkMeshSet(
          scene,
          ground,
          terrainArt,
          shadows,
          BigInt(seed),
          isFixture
            ? GAME_CONSTANTS.vegetation.densityMinPercent
            : treeDensityPercent,
          mapTiles,
        )
      : undefined;
  if (testScene === "road_levels" && meshes) {
    meshes.setSelectedRoadLevel(Number(parameters.get("level") ?? "0"));
  }
  let unsubscribeChunkData: (() => void) | undefined;
  let miniMap: MiniMap | undefined;
  let enteredFrame:
    { resolve: () => void; reject: (error: Error) => void } | undefined;
  let renderingFailure: Error | undefined;
  const reportMeshError = (error: Error) => {
    console.error(error);
    renderingFailure = error;
    enteredFrame?.reject(error);
    enteredFrame = undefined;
    if (backgroundGeneration !== undefined && !backgroundEntered) {
      reportBackgroundLoadError(error, backgroundGeneration);
      return;
    }
    worldLoading.hide();
    unsubscribeChunkData?.();
    miniMap?.dispose();
    miniMap = undefined;
    renderer.engine.stopRenderLoop();
    overlay.root.style.display = "";
    overlay.setError(`${uiStrings.gameStopped}: ${error.message}`);
  };
  const reportActionError = (error: Error) => {
    if (error instanceof SimulationError) return;
    console.error(error);
    overlay.showNotice(`${uiStrings.errorNotice}: ${error.message}`);
  };
  reportWorkerFailure = (error) => {
    fatalWorkerError = error;
    reportMeshError(error);
  };
  const developerScene =
    testScene === "chunk_streaming" && parameters.get("developer") === "1";
  let developerEnabled = isTestMode
    ? developerScene
    : graphicsSettings.developerTools;
  const markerOverlay = meshes
    ? new TripMarkerOverlay(scene, meshes)
    : undefined;
  markerOverlay?.setVisible(developerEnabled || isTestMode);
  const buildingLayer =
    meshes && isStreaming
      ? new BuildingLayer(
          scene,
          Number(BigInt.asUintN(32, BigInt(seed))),
          reportActionError,
          (key, billboards) => meshes.setLotBillboards(key, billboards),
          (count) => {
            applicationRoot.dataset.renderedBuildings = String(count);
          },
          shadows,
          fogRing?.attachMaterial,
        )
      : undefined;
  buildingLayer?.setOrigin(originX, originZ);
  const infoLayers =
    infoData && infoWhite
      ? new InfoLayerController({
          scene,
          store: infoData,
          infoWhite,
          send: isStreaming
            ? (command) => {
                if (client.isReady()) client.sendCommand(command);
              }
            : undefined,
          buildings: buildingLayer,
        })
      : undefined;
  infoLayers?.setOrigin(originX, originZ);
  const unsubscribeLayerData = infoLayers
    ? trackClientSubscription(
        client.onLayerData((message) => infoLayers.receive(message)),
      )
    : undefined;
  // Layers of the transport group show the vehicles over the white world.
  const updateVehicleVisibility = () =>
    vehicleRenderer.setHidden(
      (infoWhite?.enabled ?? false) &&
        infoLayers?.definition?.group !== "transport",
    );
  infoWhite?.onChange((enabled) => {
    meshes?.setInfoWhite(enabled);
    buildingLayer?.setInfoWhite(enabled);
    updateVehicleVisibility();
  });
  infoLayers?.onChange(updateVehicleVisibility);
  const layerChoice =
    infoLayers &&
    createLayerChoice({
      current: () => infoLayers.active,
      apply: (id, source) => infoLayers.setLayer(id, source),
    });
  if (testScene !== null && parameters.get("info") === "white") {
    infoWhite?.setEnabled(true);
  }
  const testLayer = testScene === null ? null : parameters.get("layer");
  if (testLayer || isStreaming) infoLayers?.setLayer(testLayer ?? undefined);
  let streamedBuildings: StreamedBuildings | undefined;
  const gateOverlay = meshes ? new TrafficGateOverlay(scene) : undefined;
  earlyMeshWorker?.removeEventListener("error", abandonWarmup);
  const meshQueue = meshes
    ? new TerrainMeshQueue(
        {
          set: (cx, cz, geometry, water, texture) => {
            firstMeshAt ??= performance.now();
            meshes.set(
              cx,
              cz,
              geometry,
              water,
              texture,
              testScene === null && !benchTrafficScene,
            );
            markerOverlay?.refreshChunk(cx, cz);
            streamedBuildings?.rendered(cx, cz);
          },
          remove: (cx, cz) => {
            meshes.remove(cx, cz);
            markerOverlay?.refreshChunk(cx, cz);
            streamedBuildings?.hidden(cx, cz);
          },
          dispose: () => {
            buildingLayer?.dispose();
            meshes.dispose();
          },
        },
        reportMeshError,
        isFixture
          ? {
              minX: -GAME_CONSTANTS.grid.tilesPerChunkEdge,
              minZ: -GAME_CONSTANTS.grid.tilesPerChunkEdge,
              maxX: GAME_CONSTANTS.grid.tilesPerChunkEdge - 1,
              maxZ: GAME_CONSTANTS.grid.tilesPerChunkEdge - 1,
            }
          : generationBounds,
        earlyMeshWorker,
        isFixture && testScene !== "surface_smoothing"
          ? undefined
          : seaLevelSteps,
        { art: terrainArt, seed: BigInt(seed) },
      )
    : undefined;
  if (!meshQueue) earlyMeshWorker?.terminate();
  earlyMeshWorker = undefined; // Ownership passed to the queue.
  const laneOverlay = meshes ? new LaneOverlay(scene) : undefined;
  let laneBuffers: readonly ArrayBuffer[] = [];
  let trafficDebugData: TrafficDebugData | undefined;
  const unsubscribeMarkers = markerOverlay
    ? trackClientSubscription(
        client.onDebugMarkers((markers) => markerOverlay.setMarkers(markers)),
      )
    : undefined;
  let laneGraphVisible =
    parameters.get("lanes") === "1" || testScene === "traffic_congestion";
  let trafficLayerState: TrafficDebugState["layers"] = {
    lanes: laneGraphVisible,
    congestion: false,
    markers: true,
    gates: false,
  };
  const updateTrafficLaneOverlay = () => {
    if (!laneGraphVisible || !laneOverlay) return;
    const selectedVehicleId = trafficDebugPanel?.getState().selectedVehicleId;
    const selectedVehicle = trafficDebugData?.selectedVehicle;
    laneOverlay.update(
      laneBuffers,
      trafficLayerState.congestion ? trafficDebugData?.laneLoads : undefined,
      selectedVehicle && selectedVehicle.id === selectedVehicleId
        ? (selectedVehicle.route ?? [])
        : [],
      trafficLayerState.lanes,
    );
  };
  const setLaneGraphVisible = (visible: boolean) => {
    if (visible === laneGraphVisible) return;
    if (!visible && client.isReady()) {
      client.sendCommand({
        t: "debug.lanes",
        enabled: false,
        area: {
          kind: "tile",
          tile: [worldBounds.minX, worldBounds.minZ],
        },
      });
    }
    laneGraphVisible = visible;
    if (!visible) laneOverlay?.dispose();
    else {
      laneOverlay?.setOrigin(originX, originZ);
    }
  };
  if (laneOverlay) {
    const activeOverlay = laneOverlay;
    const unsubscribe = trackClientSubscription(
      client.onDebugLanes((message) => {
        if (!laneGraphVisible) return;
        try {
          laneBuffers = message.buffers;
          updateTrafficLaneOverlay();
        } catch (error) {
          activeOverlay.dispose();
          laneGraphVisible = false;
          trafficDebugPanel?.resetGraph();
          reportActionError(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }),
    );
    scene.onDisposeObservable.addOnce(() => {
      unsubscribe();
      activeOverlay.dispose();
      unsubscribeMarkers?.();
      markerOverlay?.dispose();
      gateOverlay?.dispose();
      unsubscribeTrafficDebug();
    });
  }
  let trafficDebugPending = false;
  let lastTrafficDebugRequest = -Infinity;
  const requestTrafficDebug = () => {
    if (
      !developerEnabled ||
      !trafficDebugPanel?.isOpen ||
      !liveTraffic ||
      !client.isReady() ||
      trafficDebugPending
    )
      return;
    const now = performance.now();
    if (
      now - lastTrafficDebugRequest <
      GAME_CONSTANTS.traffic.debugRefreshIntervalMs
    )
      return;
    const state = trafficDebugPanel.getState();
    const layers: ("counters" | "load" | "selected_vehicle_route")[] = [
      "counters",
      ...(state.layers.congestion ? (["load"] as const) : []),
      ...(state.selectedVehicleId ? (["selected_vehicle_route"] as const) : []),
    ];
    trafficDebugPending = true;
    lastTrafficDebugRequest = now;
    try {
      client.sendCommand({
        t: "debug.traffic",
        layers,
        ...(state.selectedVehicleId
          ? { vehicleId: state.selectedVehicleId }
          : {}),
      });
    } catch (error) {
      trafficDebugPending = false;
      reportActionError(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  };
  const unsubscribeTrafficDebug = trackClientSubscription(
    client.onDebugTraffic(({ data }) => {
      trafficDebugPending = false;
      if (!developerEnabled) return;
      trafficDebugData = data;
      trafficDebugPanel?.update(data);
      markerOverlay?.setMarkers([...data.sources, ...data.targets]);
      markerOverlay?.setUnlinked(data.unlinkedBuildings ?? []);
      gateOverlay?.setGates(data.gates);
      try {
        updateTrafficLaneOverlay();
      } catch (error) {
        reportActionError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }),
  );
  if (meshQueue) {
    gridTexture.uScale = 1;
    gridTexture.vScale = 1;
  }
  const streamer =
    meshQueue && isStreaming
      ? new ChunkStreamer(
          mapTiles,
          {
            want: (list) => client.sendCommand({ t: "chunks.want", list }),
            release: (list) => {
              for (const [cx, cz] of list) streamedBuildings?.released(cx, cz);
              if (client.isReady())
                client.sendCommand({ t: "chunks.release", list });
            },
          },
          meshQueue,
        )
      : undefined;
  if (streamer && meshQueue && buildingLayer) {
    streamedBuildings = new StreamedBuildings(
      buildingLayer,
      (cx, cz) => streamer.hasChunk(cx, cz),
      (cx, cz) => meshQueue.isRendered(cx, cz),
      reportActionError,
    );
  }
  miniMap =
    meshes && streamer && testScene === null
      ? createMiniMap(
          applicationRoot,
          worldBounds,
          {
            want: (list) => client.sendCommand({ t: "chunks.want", list }),
            release: (list) => {
              if (client.isReady())
                client.sendCommand({ t: "chunks.release", list });
            },
            hasChunk: (cx, cz) => streamer.hasChunk(cx, cz),
          },
          reportActionError,
          (globalX, globalZ) => {
            tools?.clearPreview();
            roadTools?.clearPreview();
            const nextOrigin = shiftedOrigin(
              globalX,
              globalZ,
              originX,
              originZ,
            );
            if (nextOrigin) {
              [originX, originZ] = nextOrigin;
              fogRing?.setOrigin(originX, originZ);
              meshes.setOrigin(originX, originZ);
              markerOverlay?.setOrigin(originX, originZ);
              gateOverlay?.setOrigin(originX, originZ);
              buildingLayer?.setOrigin(originX, originZ);
              infoLayers?.setOrigin(originX, originZ);
              sendOrigin();
            }
            camera.target.x = globalX - originX;
            camera.target.z = globalZ - originZ;
          },
        )
      : undefined;
  activeMiniMap = miniMap;
  const layersPanel =
    infoLayers && layerChoice && isStreaming && testScene === null
      ? createLayersPanel(applicationRoot, {
          choice: layerChoice,
          active: () => infoLayers.definition,
          summary: () => infoLayers.summary,
        })
      : undefined;
  const showMiniMapLayer = () =>
    miniMap?.setLayer(infoLayers?.definition !== undefined);
  infoLayers?.onChange(() => {
    layersPanel?.refresh();
    showMiniMapLayer();
  });
  infoLayers?.onData((message) => {
    layersPanel?.refreshSummary();
    const layer = infoLayers.definition;
    if (!layer) return;
    for (const chunk of message.chunks) {
      const colors = layerTileColors(layer, chunk);
      if (colors) miniMap?.setLayerChunk(chunk.cx, chunk.cz, colors);
    }
    for (const [cx, cz] of message.removed)
      miniMap?.setLayerChunk(cx, cz, undefined);
  });
  showMiniMapLayer();
  if (!benchTrafficScene && !background) miniMap?.startScan();
  const disposeBeforeScene = disposeStreaming;
  disposeStreaming = () => {
    unsubscribeClientError();
    unsubscribeVehicleFrames();
    vehicleRenderer.dispose();
    disposeIntersection?.();
    disposeIntersection = undefined;
    tools?.dispose();
    roadTools?.dispose();
    demolitionTool?.dispose();
    zoneTool?.dispose();
    demandPanel?.dispose();
    layersPanel?.dispose();
    unsubscribeLayerData?.();
    infoLayers?.dispose();
    debugTools?.dispose();
    buildingTool?.dispose();
    buildTools?.dispose();
    miniMap?.dispose();
    if (activeMiniMap === miniMap) activeMiniMap = undefined;
    if (streamer) streamer.dispose();
    else meshQueue?.dispose();
    shadows.dispose();
    disposeBeforeScene?.();
  };
  if (isFixture && meshQueue) {
    const chunks = waterScene
      ? await (
          await import("./streaming/water-fixture")
        ).waterFixture(waterScene)
      : testScene === "cliff_corners"
        ? await (await import("./streaming/wall-fixture")).wallFixture()
        : testScene === "surface_smoothing" || testScene === "surface_paint"
          ? await (
              await import("./streaming/surface-fixture")
            ).surfaceFixture(testScene === "surface_paint")
          : testScene === "road_surfaces" ||
              testScene === "road_bridges" ||
              testScene === "road_connections" ||
              testScene === "road_median_diagonal" ||
              testScene === "road_levels" ||
              testScene === "road_ramp_river" ||
              testScene === "road_ramp_diagonal_bridge" ||
              testScene === "road_bridge_crossing" ||
              testScene === "road_bridge_junctions" ||
              testScene === "road_highway_mountains" ||
              testScene === "road_highway_median_ramp" ||
              testScene === "road_highway_ramp_fork" ||
              testScene === "road_auxiliary_lanes" ||
              testScene === "road_highway_ramp_split" ||
              testScene === "road_junction_corners" ||
              testScene === "traffic_intersection" ||
              testScene === "traffic_congestion"
            ? await (
                await import("./streaming/road-mesh-fixture")
              ).roadMeshFixture(
                testScene,
                laneOverlay && laneGraphVisible
                  ? (serialized, congestion) =>
                      laneOverlay?.update(
                        [new TextEncoder().encode(serialized).buffer],
                        congestion,
                      )
                  : undefined,
              )
            : await (
                await import("./streaming/chunk-seams-fixture")
              ).chunkSeamsFixture();
    if (fatalWorkerError) throw fatalWorkerError;
    for (const { cx, cz, buffer } of chunks) {
      meshQueue.setChunk(
        cx,
        cz,
        buffer,
        true,
        new ArrayBuffer(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8),
      );
    }
    meshes?.setBordersVisible(false);
    if (infoLayers?.active) {
      // Fixtures have no simulation world: feed the field of the debug layer.
      infoLayers.receive({
        t: "layer.data",
        worldId: 0,
        requestId: infoLayers.subscription,
        layerId: infoLayers.active,
        version: 1,
        chunks: chunks.map(({ cx, cz }) => ({
          cx,
          cz,
          field: debugField(cx, cz, 0).buffer as ArrayBuffer,
        })),
        removed: [],
        summary: [],
      });
    }
  }
  if (testScene === "traffic_intersection") {
    const height = GAME_CONSTANTS.debug.roadCatalogPreviewLaneHeightMeters;
    const values = Float64Array.from([
      -15,
      height,
      0,
      Math.PI / 2,
      0,
      0,
      15,
      height,
      0,
      (Math.PI * 3) / 2,
      0,
      1,
      0,
      height,
      -15,
      0,
      0,
      2,
      0,
      height,
      15,
      Math.PI,
      0,
      3,
    ]);
    vehicleRenderer.update(
      {
        t: "vehicles.frame",
        tick: 0,
        count: 4,
        gameTimeSeconds: 0,
        buffer: values.buffer,
        vehicleIds: new BigUint64Array([1n, 2n, 3n, 4n]),
      },
      camera.target,
    );
    overlay.setVehicleDrawCalls(vehicleRenderer.drawCallCount);
  }
  if (streamer) {
    unsubscribeChunkData = trackClientSubscription(
      client.onChunkData((message) => {
        firstChunkAt ??= performance.now();
        const startedAt = perfRecorder.recording
          ? performance.now()
          : undefined;
        if (startedAt !== undefined) perfChunkMessages++;
        try {
          const encoded = message.buffers[0];
          if (miniMap && encoded instanceof ArrayBuffer) {
            miniMap.receiveChunk(message, encoded.slice(0));
          }
          if (
            streamedBuildings &&
            encoded instanceof ArrayBuffer &&
            streamer.hasChunk(message.cx, message.cz)
          ) {
            const { cx, cz } = message;
            streamedBuildings.receive(
              cx,
              cz,
              decodeChunkBuildings(encoded.slice(0), cx, cz),
            );
          }
          streamer.receive(message);
        } catch (error) {
          meshQueue?.dispose();
          reportMeshError(
            error instanceof Error ? error : new Error(String(error)),
          );
        } finally {
          if (startedAt !== undefined) {
            const elapsed = performance.now() - startedAt;
            perfChunkHandleMs += elapsed;
            perfChunkHandleMaxMs = Math.max(perfChunkHandleMaxMs, elapsed);
          }
        }
      }),
    );
  }

  const graphics = new GraphicsController(
    {
      engine: renderer.engine,
      camera,
      textures: [gridTexture],
      cameraEffects: !isTestMode || parameters.get("cameraEffects") === "on",
      setShadows: (enabled, mapSize, normalBias) => {
        if (!enabled) shadows.setEnabled(false);
        shadows.setMapSize(mapSize);
        shadows.setNormalBias(normalBias);
        if (enabled) shadows.setEnabled(true);
      },
      setChunkBordersVisible:
        meshes && !isFixture
          ? (visible) => meshes.setBordersVisible(visible)
          : undefined,
      setChunkTextureFilter: meshes
        ? (filter, anisotropy) => meshes.setTextureFilter(filter, anisotropy)
        : undefined,
    },
    graphicsSettings,
    graphicsSettings.msaa,
  );
  if (
    testScene === "fog_ring" ||
    testScene === "traffic_transit" ||
    cityTrafficScene
  )
    meshes?.setBordersVisible(false);
  const showPixelRatio = () =>
    graphicsPanel?.setRenderPixelRatio(graphics.getRenderPixelRatio());
  let activeTreeDensity = treeDensityPercent;
  let activeTripIntensity = graphicsSettings.tripIntensity;
  const updateGraphics = (settings: GraphicsSettings) => {
    graphics.apply(settings);
    if (!isTestMode && developerEnabled !== settings.developerTools) {
      developerEnabled = settings.developerTools;
      trafficDebugPanel?.setEnabled(developerEnabled);
      if (!developerEnabled) {
        if (buildTools && isDeveloperTool(buildTools.currentTool))
          buildTools.setCurrentTool(null);
        if (infoLayers?.definition?.group === "debug")
          infoLayers.setLayer(undefined);
        if (!infoLayers?.active) infoWhite?.setEnabled(false);
        if (perfRecorder.recording) stopPerformanceRecording(false);
        if (perfPanel) perfPanel.dialog.hidden = true;
      }
    }
    if (settings.tripIntensity !== activeTripIntensity) {
      client.sendCommand({ t: "sim.intensity", value: settings.tripIntensity });
      activeTripIntensity = settings.tripIntensity;
    }
    if (settings.decorationDensityPercent !== activeTreeDensity) {
      meshes?.setTreeDensityPercent(settings.decorationDensityPercent);
      activeTreeDensity = settings.decorationDensityPercent;
    }
    showPixelRatio();
  };
  applyGraphics = updateGraphics;
  const resizeGraphics = () => {
    graphics.refreshScaling();
    showPixelRatio();
  };
  window.addEventListener("resize", resizeGraphics);
  showPixelRatio();

  tools =
    meshes &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createTerrainTools(
          canvas,
          scene,
          meshes,
          worldBounds,
          () => [originX, originZ],
          (command) => client.sendCommand(command),
          reportActionError,
          () => overlay.showNotice(uiStrings.brushUnavailable),
        )
      : undefined;
  roadTools =
    meshes &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createRoadTools(
          applicationRoot,
          canvas,
          scene,
          meshes,
          worldBounds,
          () => [originX, originZ],
          (command) => requestRoadRulers(client, command),
          (command) => requestRoadBuild(client, command),
          reportActionError,
          (notice) => overlay.showNotice(notice),
          (level) => meshes.setSelectedRoadLevel(level),
          (rows) => buildTools?.setSubmenuRows(rows),
        )
      : undefined;
  roadTools?.setLocked(toolsLocked);
  demolitionTool =
    meshes &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createDemolitionTool(
          canvas,
          scene,
          meshes,
          worldBounds,
          () => [originX, originZ],
          (command) => requestDemolishArea(client, command),
          reportActionError,
          (notice) => overlay.showNotice(notice),
        )
      : undefined;
  demolitionTool?.setLocked(toolsLocked);
  zoneTool =
    meshes &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createZoneTool(
          canvas,
          scene,
          meshes,
          worldBounds,
          () => [originX, originZ],
          client,
          reportActionError,
          (notice) => overlay.showNotice(notice),
        )
      : undefined;
  zoneTool?.setLocked(toolsLocked);
  debugTools =
    meshes &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createDebugTools(
          canvas,
          scene,
          meshes,
          worldBounds,
          () => [originX, originZ],
          (command) => client.sendCommand(command),
          reportActionError,
          () => overlay.showNotice(uiStrings.brushUnavailable),
        )
      : undefined;
  let updateBuildingSubmenu: (() => void) | undefined;
  buildingTool =
    meshes &&
    buildingLayer &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createBuildingTool(
          canvas,
          scene,
          meshes,
          buildingLayer,
          client,
          () => [originX, originZ],
          () => updateBuildingSubmenu?.(),
          () => buildTools?.setCurrentTool(null),
          reportActionError,
        )
      : undefined;
  buildTools =
    tools && roadTools
      ? createBuildToolsPanel(applicationRoot, {
          onDeveloperTool: (tool) => trafficDebugPanel?.openTool(tool),
          onToolChange: (tool) => {
            if (tool !== null) buildingSelection?.close();
            tools?.cancel();
            demolitionTool?.setActive(tool === "demolish");
            const zoneSelection = tool?.match(
              /^zone-(residential|commercial|office|industrial)-(low|medium|high)$/,
            );
            if (tool === "zone-logistics") {
              zoneTool?.setSelection({ zone: "logistics", density: "one" });
            } else if (tool === "zone-mixed") {
              zoneTool?.setSelection({ zone: "mixed", density: "one" });
            } else if (zoneSelection) {
              const density =
                zoneSelection[2] === "medium"
                  ? "medium"
                  : zoneSelection[2] === "high"
                    ? "high"
                    : "low";
              zoneTool?.setSelection({
                zone: zoneSelection[1] as
                  "residential" | "commercial" | "office" | "industrial",
                density,
              });
            }
            const zoning = typeof tool === "string" && tool.startsWith("zone-");
            zoneTool?.setActive(zoning);
            layerChoice?.setZoneTool(zoning);
            updateBuildingSubmenu = undefined;
            debugTools?.setTool(
              buildingAssetId(tool) === undefined ? tool : null,
            );
            buildingTool?.setTool(buildingAssetId(tool));
            demandPanel?.select(tool);
            if (zoning) {
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            const terrainTool = terrainToolFor(tool);
            if (
              tool === "home" ||
              tool === "work" ||
              tool === "shop" ||
              tool === "warehouse"
            ) {
              const { minTripMarkerSize, maxTripMarkerSize } =
                GAME_CONSTANTS.worldFormat;
              const updateMarkerSubmenu = () => {
                const size = debugTools?.getMarkerSize() ?? minTripMarkerSize;
                buildTools?.setSubmenuRows([
                  {
                    id: "marker-size",
                    label: uiStrings.debugMarkerSize,
                    value: size,
                    buttons: [
                      {
                        id: "marker-size-decrease",
                        label: uiStrings.debugMarkerSizeDecrease,
                        icon: "minus",
                        unavailableReason:
                          size <= minTripMarkerSize
                            ? uiStrings.debugMarkerSizeMinimum
                            : undefined,
                        onPress: () => {
                          if (size > minTripMarkerSize)
                            debugTools?.setMarkerSize(size - 1);
                          updateMarkerSubmenu();
                        },
                      },
                      {
                        id: "marker-size-increase",
                        label: uiStrings.debugMarkerSizeIncrease,
                        icon: "plus",
                        unavailableReason:
                          size >= maxTripMarkerSize
                            ? uiStrings.debugMarkerSizeMaximum
                            : undefined,
                        onPress: () => {
                          if (size < maxTripMarkerSize)
                            debugTools?.setMarkerSize(size + 1);
                          updateMarkerSubmenu();
                        },
                      },
                    ],
                  },
                ]);
              };
              updateMarkerSubmenu();
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            if (buildingAssetId(tool) !== undefined) {
              updateBuildingSubmenu = () => {
                const rotation = buildingTool?.getRotation() ?? 0;
                buildTools?.setSubmenuRows([
                  {
                    id: "building-rotation",
                    label: uiStrings.debugBuildingRotation,
                    value: `${rotation * 90}°`,
                    buttons: [
                      {
                        id: "building-rotation-previous",
                        label: uiStrings.debugBuildingRotatePrevious,
                        icon: "undo",
                        onPress: () => {
                          buildingTool?.setRotation(rotation - 1);
                          updateBuildingSubmenu?.();
                        },
                      },
                      {
                        id: "building-rotation-next",
                        label: uiStrings.debugBuildingRotateNext,
                        icon: "redo",
                        onPress: () => {
                          buildingTool?.setRotation(rotation + 1);
                          updateBuildingSubmenu?.();
                        },
                      },
                    ],
                  },
                  {
                    id: "building-confirm",
                    label: uiStrings.buildingBuild,
                    buttons: [
                      {
                        id: "building-confirm",
                        label: uiStrings.buildingBuild,
                        icon: "hammer",
                        unavailableReason: buildingTool?.canBuild()
                          ? undefined
                          : buildingTool?.isOccupied()
                            ? uiStrings.demolishBuildingFirst
                            : uiStrings.buildingBuildUnavailable,
                        onPress: () => buildingTool?.confirm(),
                      },
                    ],
                  },
                  {
                    id: "building-repeat",
                    label: uiStrings.buildingRepeat,
                    buttons: [
                      {
                        id: "building-repeat",
                        label: uiStrings.buildingRepeat,
                        icon: "plus",
                        active: buildingTool?.getRepeat() ?? false,
                        onPress: () =>
                          buildingTool?.setRepeat(!buildingTool.getRepeat()),
                      },
                    ],
                  },
                ]);
              };
              updateBuildingSubmenu();
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            if (tool === "traffic-bench") {
              const updateBenchSubmenu = () => {
                const size = debugTools?.getTrafficBenchSize() ?? 128;
                const vehicles = debugTools?.getTrafficBenchVehicles() ?? 10000;
                const seed = debugTools?.getTrafficBenchSeed() ?? 42;
                const sizeOptions = GAME_CONSTANTS.traffic.bench.sizeOptions;
                const sizeIndex = (sizeOptions as readonly number[]).indexOf(
                  size,
                );
                buildTools?.setSubmenuRows([
                  {
                    id: "traffic-bench-size",
                    label: uiStrings.debugTrafficBenchSize,
                    value: size,
                    buttons: [
                      {
                        id: "traffic-bench-size-decrease",
                        label: uiStrings.debugTrafficBenchSize,
                        icon: "minus",
                        unavailableReason:
                          sizeIndex <= 0 ? "Minimum bench size" : undefined,
                        onPress: () => {
                          debugTools?.setTrafficBenchSize(
                            sizeOptions[sizeIndex - 1]!,
                          );
                          updateBenchSubmenu();
                        },
                      },
                      {
                        id: "traffic-bench-size-increase",
                        label: uiStrings.debugTrafficBenchSize,
                        icon: "plus",
                        unavailableReason:
                          sizeIndex >= sizeOptions.length - 1
                            ? "Maximum bench size"
                            : undefined,
                        onPress: () => {
                          debugTools?.setTrafficBenchSize(
                            sizeOptions[sizeIndex + 1]!,
                          );
                          updateBenchSubmenu();
                        },
                      },
                    ],
                  },
                  {
                    id: "traffic-bench-vehicles",
                    label: uiStrings.debugTrafficBenchVehicles,
                    value: vehicles,
                    buttons: [
                      {
                        id: "traffic-bench-vehicles-decrease",
                        label: uiStrings.debugTrafficBenchVehicles,
                        icon: "minus",
                        unavailableReason:
                          vehicles <= 2000 ? "Minimum 2000" : undefined,
                        onPress: () => {
                          debugTools?.setTrafficBenchVehicles(
                            Math.max(2000, vehicles - 1000),
                          );
                          updateBenchSubmenu();
                        },
                      },
                      {
                        id: "traffic-bench-vehicles-increase",
                        label: uiStrings.debugTrafficBenchVehicles,
                        icon: "plus",
                        onPress: () => {
                          debugTools?.setTrafficBenchVehicles(vehicles + 1000);
                          updateBenchSubmenu();
                        },
                      },
                    ],
                  },
                  {
                    id: "traffic-bench-seed",
                    label: uiStrings.debugTrafficBenchSeed,
                    value: seed,
                    buttons: [
                      {
                        id: "traffic-bench-seed-decrease",
                        label: uiStrings.debugTrafficBenchSeed,
                        icon: "minus",
                        unavailableReason:
                          seed <= 0 ? "Minimum seed" : undefined,
                        onPress: () => {
                          debugTools?.setTrafficBenchSeed(
                            Math.max(0, seed - 1),
                          );
                          updateBenchSubmenu();
                        },
                      },
                      {
                        id: "traffic-bench-seed-increase",
                        label: uiStrings.debugTrafficBenchSeed,
                        icon: "plus",
                        onPress: () => {
                          debugTools?.setTrafficBenchSeed(seed + 1);
                          updateBenchSubmenu();
                        },
                      },
                    ],
                  },
                ]);
              };
              updateBenchSubmenu();
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            if (tool === "remove-marker") {
              buildTools?.setSubmenuRows([]);
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            if (tool === "demolish") {
              let mode: "surface" | "zones" = "surface";
              const updateDemolishSubmenu = () => {
                const underBridge = demolitionTool?.isUnderBridge() ?? false;
                buildTools?.setSubmenuRows([
                  {
                    id: "demolish-mode",
                    label: uiStrings.demolishTitle,
                    buttons: [],
                    choices: (
                      ["surface", "zones", "pipes", "fences"] as const
                    ).map((id) => ({
                      id,
                      label: uiStrings.demolitionModes[id],
                      checked: mode === id,
                      disabledReason:
                        id === "pipes" || id === "fences"
                          ? uiStrings.demolitionUnavailable
                          : undefined,
                      select: () => {
                        if (id !== "surface" && id !== "zones") return;
                        mode = id;
                        demolitionTool?.setActive(id === "surface");
                        zoneTool?.setClear(id === "zones");
                        zoneTool?.setActive(id === "zones");
                        layerChoice?.setZoneTool(id === "zones");
                        updateDemolishSubmenu();
                      },
                    })),
                  },
                  ...(mode === "surface"
                    ? [
                        {
                          id: "demolish-under-bridge",
                          label: uiStrings.demolishUnderBridge,
                          buttons: [
                            {
                              id: "demolish-under-bridge-toggle",
                              label: underBridge
                                ? uiStrings.demolishUnderBridgeDisable
                                : uiStrings.demolishUnderBridgeEnable,
                              icon: underBridge
                                ? ("close" as const)
                                : ("plus" as const),
                              active: underBridge,
                              onPress: () => {
                                demolitionTool?.setUnderBridge(!underBridge);
                                updateDemolishSubmenu();
                              },
                            },
                          ],
                        },
                      ]
                    : []),
                ]);
              };
              updateDemolishSubmenu();
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            if (tool === "wall") {
              const wallLabels = {
                auto: uiStrings.debugWallAuto,
                retaining_wall: uiStrings.debugWallRetaining,
                cliff: uiStrings.debugWallCliff,
                quay: uiStrings.debugWallQuay,
              } as const;
              const updateWallSubmenu = () => {
                const wallType = debugTools?.getWallType() ?? "retaining_wall";
                buildTools?.setSubmenuRows([
                  {
                    id: "wall-type",
                    label: uiStrings.debugWallType,
                    value: wallLabels[wallType],
                    buttons: [
                      {
                        id: "wall-type-previous",
                        label: uiStrings.debugWallTypePrevious,
                        icon: "minus",
                        onPress: () => {
                          debugTools?.setWallType(nextWallType(wallType, -1));
                          updateWallSubmenu();
                        },
                      },
                      {
                        id: "wall-type-next",
                        label: uiStrings.debugWallTypeNext,
                        icon: "plus",
                        onPress: () => {
                          debugTools?.setWallType(nextWallType(wallType, 1));
                          updateWallSubmenu();
                        },
                      },
                    ],
                  },
                ]);
              };
              updateWallSubmenu();
              roadTools?.deactivate();
              tools?.setTool("navigate");
              return;
            }
            if (
              isSurfaceTool(terrainTool) ||
              terrainTool === "raise" ||
              terrainTool === "lower" ||
              terrainTool === "smooth" ||
              terrainTool === "water"
            ) {
              const sizes = GAME_CONSTANTS.terrain.brushSizesTiles;
              const updateBrushSubmenu = () => {
                const index = sizes.findIndex(
                  (size) => size === tools?.getBrushSize(),
                );
                buildTools?.setSubmenuRows([
                  {
                    id: "brush",
                    label: uiStrings.brushSize,
                    value: tools?.getBrushSize(),
                    buttons: [
                      {
                        id: "brush-decrease",
                        label: uiStrings.brushDecrease,
                        icon: "minus",
                        unavailableReason:
                          index <= 0 ? uiStrings.brushMinimum : undefined,
                        onPress: () => {
                          if (index > 0) tools?.setBrushSize(sizes[index - 1]);
                          updateBrushSubmenu();
                        },
                      },
                      {
                        id: "brush-increase",
                        label: uiStrings.brushIncrease,
                        icon: "plus",
                        unavailableReason:
                          index >= sizes.length - 1
                            ? uiStrings.brushMaximum
                            : undefined,
                        onPress: () => {
                          if (index < sizes.length - 1)
                            tools?.setBrushSize(sizes[index + 1]);
                          updateBrushSubmenu();
                        },
                      },
                    ],
                  },
                ]);
              };
              updateBrushSubmenu();
            } else {
              buildTools?.setSubmenuRows([]);
            }
            if (isRoadTool(tool)) {
              tools?.setTool("navigate");
              roadTools?.activate(tool);
              return;
            }
            roadTools?.deactivate();
            tools?.setTool(terrainTool);
            if (tool && tool !== "eyedropper" && terrainTool === "navigate") {
              overlay.showNotice(uiStrings.toolComingSoon);
            }
          },
          onUnavailable: (reason) => overlay.showNotice(reason),
        })
      : undefined;
  let unsubscribeHistory: (() => void) | undefined;
  if (buildTools) {
    buildTools.root.inert = toolsLocked;
    unsubscribeHistory = trackClientSubscription(
      client.onHistoryState((history) => {
        buildTools?.setHistoryRow({
          id: "history",
          label: uiStrings.buildToolUndoRedo,
          buttons: (["undo", "redo"] as const).map((command) => ({
            id: command,
            label: uiStrings[command],
            icon: command,
            unavailableReason: !history
              ? uiStrings.buildToolHistoryUnavailable
              : !(command === "undo" ? history.canUndo : history.canRedo)
                ? command === "undo"
                  ? uiStrings.buildToolNothingToUndo
                  : uiStrings.buildToolNothingToRedo
                : undefined,
            onPress: () => {
              try {
                client.sendCommand({ t: command });
              } catch (error) {
                reportActionError(
                  error instanceof Error ? error : new Error(String(error)),
                );
              }
            },
          })),
        });
      }),
    );
  }

  const cameraControls = attachCameraControls(
    camera,
    canvas,
    (mesh) => (meshes ? meshes.isGround(mesh) : mesh === ground),
    scene,
    (rotating) => {
      graphics.setRotating(rotating);
      showPixelRatio();
    },
    () => (tools?.isNavigating() ?? true) && !(roadTools?.isActive() ?? false),
    () => roadTools?.allowSinglePointerPan() ?? true,
  );
  cameraStateSnapshot = () => ({
    x: camera.target.x + originX,
    z: camera.target.z + originZ,
    alpha: camera.alpha,
    zoom:
      GAME_CONSTANTS.grid.metersPerChunkEdge /
      clampCameraViewHeight(cameraControls.viewHeight),
  });
  if (testScene === null && !waterPreview && !background) {
    void flushAutosave().catch(reportSaveError);
  }
  if (background && backgroundCityLoad?.generation === backgroundGeneration) {
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cameraControls.setFlight(1);
    }
    backgroundCityLoad.prepared = {
      activate(skipped) {
        cameraControls.setFlight(skipped ? 0 : 1);
        backgroundEntered = true;
        activeWorldParameters = autosaveParameters;
        renderer.engine.maxFPS = gameMaxFps;
        client.sendCommand({ t: "sim.speed", value: 1 });
        return new Promise<void>((resolve, reject) => {
          enteredFrame = { resolve, reject };
        });
      },
      setFlight(amount) {
        if (renderingFailure) throw renderingFailure;
        if (activeRenderer !== renderer)
          throw new Error("City renderer stopped during the flight.");
        cameraControls.setFlight(amount);
      },
    };
  }
  if (buildTools && isStreaming && testScene === null) {
    const intersectionPanel = createIntersectionPanel(
      applicationRoot,
      (tile, crosswalks) => {
        client.sendCommand({
          t: "intersection.set",
          tile,
          crosswalks,
        });
      },
      reportActionError,
    );
    const townAudio = installTownAudio(
      { meshes, buildings: streamedBuildings, roads: miniMap },
      () => ({
        x: (camera.target.x + originX) / GAME_CONSTANTS.grid.metersPerTile,
        z: (camera.target.z + originZ) / GAME_CONSTANTS.grid.metersPerTile,
        zoom:
          cameraControls.viewHeight / GAME_CONSTANTS.grid.metersPerChunkEdge,
      }),
      () =>
        backgroundEntered &&
        !cityFlightInProgress &&
        !leavingCity &&
        !canvas.hidden &&
        loadingScreen.hidden,
    );
    const selection =
      buildingLayer &&
      createBuildingSelection({
        container: applicationRoot,
        canvas,
        scene,
        camera,
        layer: buildingLayer,
        onSelect: townAudio.select,
        client,
        strings: uiStrings.buildingCard,
        viewHeight: () => cameraControls.viewHeight,
        locked: () => toolsLocked,
        openLayer: (id, source) => layerChoice?.openLayer(id, source),
        activeLayer: () => infoLayers?.active,
        onError: reportActionError,
      });
    buildingSelection = selection;
    infoLayers?.onChange(() => selection?.layerChanged());
    let pointerStart: { id: number; x: number; y: number } | undefined;
    let latestRequest = 0;
    const handlePointerDown = (event: PointerEvent) => {
      pointerStart =
        event.isPrimary && event.button === 0
          ? { id: event.pointerId, x: event.clientX, y: event.clientY }
          : undefined;
    };
    const handlePointerUp = (event: PointerEvent) => {
      const start = pointerStart;
      pointerStart = undefined;
      if (
        !start ||
        start.id !== event.pointerId ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5 ||
        (buildTools?.currentTool !== null &&
          buildTools?.currentTool !== "eyedropper") ||
        canvas.inert
      ) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (buildTools?.currentTool === "eyedropper" && meshes) {
        const pick = scene.pick(
          event.clientX - rect.left,
          event.clientY - rect.top,
          (mesh) => meshes.isGround(mesh) || meshes.isRoad(mesh),
        );
        if (pick?.hit && pick.pickedMesh) {
          const profile = meshes.roadProfile(pick.pickedMesh, pick.faceId);
          if (profile) {
            buildTools.setCurrentTool(profile);
            roadTools?.setLevel(
              meshes.roadLevel(pick.pickedMesh, pick.faceId) ?? 0,
            );
          }
        }
        return;
      }
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const pick = scene.pick(x, y, (mesh) =>
        meshes ? meshes.isGround(mesh) : mesh === ground,
      );
      let groundHit:
        { tile: readonly [number, number]; distance: number } | undefined;
      if (pick?.hit && pick.pickedPoint) {
        const meters = GAME_CONSTANTS.grid.metersPerTile;
        const tile: readonly [number, number] = [
          Math.floor((pick.pickedPoint.x + originX) / meters),
          Math.floor((pick.pickedPoint.z + originZ) / meters),
        ];
        if (
          tile[0] >= worldBounds.minX &&
          tile[0] <= worldBounds.maxX &&
          tile[1] >= worldBounds.minZ &&
          tile[1] <= worldBounds.maxZ
        ) {
          groundHit = { tile, distance: pick.distance };
        }
      }
      const request = ++latestRequest;
      const openIntersection = async () => {
        if (!groundHit) return;
        const { tile } = groundHit;
        const info = await client.getIntersection(tile);
        if (
          request !== latestRequest ||
          buildTools?.currentTool !== null ||
          canvas.inert
        ) {
          return;
        }
        intersectionPanel.open(tile, info.crosswalks, [
          event.clientX,
          event.clientY,
        ]);
      };
      const tapBuilding =
        selection && buildTools?.currentTool === null
          ? selection.tap(x, y, groundHit)
          : Promise.resolve(false);
      void tapBuilding
        .then((opened) => (opened ? undefined : openIntersection()))
        .catch((error: unknown) => {
          if (
            error instanceof SimulationError &&
            (error.reason?.code === "not_an_intersection" ||
              error.code === "CHUNK_OUTSIDE_WORLD")
          ) {
            return;
          }
          reportActionError(
            error instanceof Error ? error : new Error(String(error)),
          );
        });
    };
    const handlePointerCancel = () => {
      pointerStart = undefined;
    };
    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointerup", handlePointerUp);
    canvas.addEventListener("pointercancel", handlePointerCancel);
    disposeIntersection = () => {
      latestRequest++;
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointerup", handlePointerUp);
      canvas.removeEventListener("pointercancel", handlePointerCancel);
      townAudio.dispose();
      intersectionPanel.dispose();
      selection?.dispose();
      if (buildingSelection === selection) buildingSelection = undefined;
    };
  }
  const disposeWorld = disposeStreaming;
  disposeStreaming = () => {
    unsubscribeHistory?.();
    enteredFrame?.reject(
      new Error("City renderer stopped before the first frame."),
    );
    enteredFrame = undefined;
    cameraControls.dispose();
    window.removeEventListener("resize", resizeGraphics);
    applyGraphics = undefined;
    disposeWorld?.();
  };
  overlay.setRenderer(renderer);
  if (testScene === null && !waterPreview) {
    timeControls?.dispose();
    timeControls = createTimeControls(
      applicationRoot,
      (value) => client.sendCommand({ t: "sim.speed", value }),
      reportActionError,
    );
    timeControls.root.hidden = background;
    timeControls.root.inert = toolsLocked;
    mainMenuButton?.dispose();
    const controls = timeControls;
    const returnToPlanet = () => {
      if (cityFlightInProgress) return;
      cityFlightInProgress = true;
      leavingCity = true;
      if (mainMenuButton) mainMenuButton.root.disabled = true;
      canvas.inert = true;
      tools?.cancel();
      buildingSelection?.close();
      buildTools?.setCurrentTool(null);
      roadTools?.setLocked(true);
      demolitionTool?.setLocked(true);
      zoneTool?.setLocked(true);
      if (buildTools) {
        buildTools.close();
        buildTools.root.inert = true;
      }
      if (autosaveTimer !== undefined) {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = undefined;
      }
      const cityId = currentCityId;
      let switched = false;
      let arrive: ((amount: number) => void) | undefined;
      void (async () => {
        try {
          await flushAutosave();
        } catch (error) {
          reportSaveError(error);
          return;
        }
        if (activeRenderer !== renderer) return;
        if (client.isReady()) client.sendCommand({ t: "sim.speed", value: 0 });
        applicationRoot.dataset.screen = "menu";
        await runCityFlight(applicationRoot, uiStrings.skipCityFlight, {
          direction: "return",
          depart: cameraControls.setFlight,
          async swap(skipped) {
            switched = true;
            stopCurrentGame();
            overlay.root.style.display = "none";
            currentCityId = "";
            currentCityName = "";
            citySelection.select(cityId);
            newGameMenu?.show();
            const planet = showCityPlanetMenu();
            arrive = planet.flight(cityId, true);
            arrive(skipped ? 0 : 1);
            await planet.ready;
          },
          arrive: (amount) => arrive?.(amount),
        });
      })()
        .then(() => {
          if (switched) {
            newGameMenu?.root
              .querySelector<HTMLButtonElement>("#selected-city")
              ?.focus({ preventScroll: true });
          }
        })
        .catch((error: unknown) => {
          arrive?.(0);
          console.error("Unable to return to the planet menu.", error);
          const message =
            error instanceof Error ? error.message : String(error);
          overlay.showNotice(`${uiStrings.errorNotice}: ${message}`);
        })
        .finally(() => {
          cityFlightInProgress = false;
          leavingCity = false;
          if (switched || activeRenderer !== renderer) return;
          delete applicationRoot.dataset.screen;
          cameraControls.setFlight(0);
          canvas.inert = false;
          roadTools?.setLocked(toolsLocked);
          demolitionTool?.setLocked(toolsLocked);
          zoneTool?.setLocked(toolsLocked);
          if (buildTools) buildTools.root.inert = toolsLocked;
          if (mainMenuButton) mainMenuButton.root.disabled = false;
        });
    };
    mainMenuButton = createPauseMenu(applicationRoot, {
      settings: settingsSection,
      onPause: () => controls.suspend(),
      onMainMenu: returnToPlanet,
    });
    mainMenuButton.root.hidden = background;
  }

  if ((testScene === null && !waterPreview && liveTraffic) || developerScene) {
    const reportMode = parameters.get("trafficReport") === "1";
    trafficDebugPanel = createTrafficDebugPanel(applicationRoot, {
      enabled: developerEnabled,
      recording: perfPanel,
      onError: reportActionError,
      onTool: (tool) => {
        if (!developerEnabled || toolsLocked) return;
        buildTools?.close();
        buildTools?.setCurrentTool(tool);
      },
      extra: infoWhite && createInfoWhiteControls(infoWhite, infoLayers),
      initialOpen: reportMode || parameters.get("trafficDebug") === "1",
      initialReportMode: reportMode,
      onChange: (state) => {
        setLaneGraphVisible(
          state.layers.lanes ||
            state.layers.congestion ||
            state.selectedVehicleId !== undefined,
        );
        trafficLayerState = state.layers;
        markerOverlay?.setVisible(developerEnabled && state.layers.markers);
        gateOverlay?.setVisible(state.layers.gates);
        try {
          updateTrafficLaneOverlay();
        } catch (error) {
          reportActionError(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
        requestTrafficDebug();
      },
      onReportMode: (enabled) => {
        if (enabled) applicationRoot.dataset.trafficScreenshot = "true";
        else delete applicationRoot.dataset.trafficScreenshot;
      },
    });
    let pointerStart: { pointerId: number; x: number; y: number } | undefined;
    const handlePointerDown = (event: PointerEvent) => {
      pointerStart = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
    };
    const handlePointerUp = (event: PointerEvent) => {
      const start = pointerStart;
      pointerStart = undefined;
      if (
        !trafficDebugPanel?.isOpen ||
        !start ||
        start.pointerId !== event.pointerId ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8
      )
        return;
      const frame = latestVehicleFrame;
      const rect = canvas.getBoundingClientRect();
      if (!frame || rect.width <= 0 || rect.height <= 0) return;
      camera.getViewMatrix();
      camera.getProjectionMatrix();
      const viewport = camera.viewport.toGlobal(
        renderer.engine.getRenderWidth(),
        renderer.engine.getRenderHeight(),
      );
      const transform = camera.getTransformationMatrix();
      const identity = Matrix.Identity();
      const projected = Vector3.Zero();
      const data = new Float64Array(frame.buffer);
      const pointerX =
        ((event.clientX - rect.left) * renderer.engine.getRenderWidth()) /
        rect.width;
      const pointerY =
        ((event.clientY - rect.top) * renderer.engine.getRenderHeight()) /
        rect.height;
      let selectedId: string | undefined;
      let nearestDistance: number =
        (GAME_CONSTANTS.traffic.vehicleSelectionRadiusPixels *
          renderer.engine.getRenderWidth()) /
        rect.width;
      for (let index = 0; index < frame.count; index++) {
        const offset = index * GAME_CONSTANTS.traffic.vehicleFrameComponents;
        Vector3.ProjectToRef(
          new Vector3(data[offset]!, data[offset + 1]!, data[offset + 2]!),
          identity,
          transform,
          viewport,
          projected,
        );
        if (projected.z < 0 || projected.z > 1) continue;
        const distance = Math.hypot(
          projected.x - pointerX,
          projected.y - pointerY,
        );
        if (
          distance <= nearestDistance &&
          frame.vehicleIds[index] !== undefined
        ) {
          nearestDistance = distance;
          selectedId = frame.vehicleIds[index]!.toString();
        }
      }
      trafficDebugPanel.setSelectedVehicle(selectedId);
      requestTrafficDebug();
    };
    const handlePointerCancel = () => {
      pointerStart = undefined;
    };
    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointerup", handlePointerUp);
    canvas.addEventListener("pointercancel", handlePointerCancel);
    const disposeTrafficDebug = () => {
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointerup", handlePointerUp);
      canvas.removeEventListener("pointercancel", handlePointerCancel);
      if (perfRecorder.recording) stopPerformanceRecording(false);
      trafficDebugPanel?.dispose();
      trafficDebugPanel = undefined;
    };
    const previousDisposeStreaming = disposeStreaming;
    disposeStreaming = () => {
      disposeTrafficDebug();
      unsubscribeTrafficDebug();
      previousDisposeStreaming?.();
    };
  }

  if (testScene === "grid_basic") {
    scene.executeWhenReady(() => {
      scene.render();
      applicationRoot.dataset.testReady = "true";
    });
  }

  let lastOverlayUpdate = 0;
  let lastLaneUpdate = 0;
  const animationStart = performance.now();
  const detachRecovery = attachRenderRecovery(
    renderer.engine,
    () => {
      scene.resetCachedMaterial();
      streamer?.reconnect();
    },
    async () => {
      if (toolsLocked)
        throw new Error(
          "Cannot restore rendering while the application is updating.",
        );
      overlay.showNotice(uiStrings.renderRecovering);
      const restoreFromSave = !client.isReady();
      if (
        restoreFromSave &&
        (!savedSlot ||
          !isAutosaveGeneratorCompatible(savedSlot.metadata) ||
          savedSlot.metadata.worldJson.source.seed !== seed ||
          savedSlot.metadata.worldJson.source.preset !== preset ||
          savedSlot.metadata.worldJson.sea_level !== seaLevelSteps ||
          savedSlot.metadata.worldJson.regional_locked !== regionalLocked ||
          savedSlot.metadata.worldJson.bounds.max_x -
            savedSlot.metadata.worldJson.bounds.min_x +
            1 !==
            mapTiles)
      ) {
        throw new Error(
          "The simulation was lost and no matching autosave is available.",
        );
      }
      const { chunks, tripMarkers, growthCatalogHash, city } =
        restoreFromSave && savedSlot
          ? {
              chunks: savedSlot.metadata.chunks,
              tripMarkers: savedSlot.metadata.worldJson.debug?.trip_markers,
              growthCatalogHash:
                savedSlot.metadata.worldJson.building_catalog_hash,
              city: savedCityState(savedSlot.metadata.city),
            }
          : await client.exportWorld();
      if (restoreFromSave)
        console.warn(
          "Restoring the lost simulation from the last autosave.",
          fatalWorkerError,
        );
      const target = camera.target.clone();
      const cameraState = {
        alpha: camera.alpha,
        viewHeight: cameraControls.viewHeight,
      };
      const savedOrigin: readonly [number, number] = [originX, originZ];
      stopCurrentGame();
      const replacement = document.createElement("canvas");
      replacement.className = canvas.className;
      replacement.setAttribute("aria-label", UI_STRINGS.en.canvasLabel);
      canvas.replaceWith(replacement);
      canvas = replacement;
      try {
        await startGame({
          ...worldParameters,
          savedChunks: chunks,
          tripMarkers,
          growthCatalogHash,
          cityState: city,
          camera: {
            x: target.x + savedOrigin[0],
            z: target.z + savedOrigin[1],
            ...cameraState,
          },
        });
        if (restoreFromSave)
          overlay.showNotice(uiStrings.worldRestoredFromAutosave);
      } catch (error) {
        reportStartError(error);
        throw error;
      }
    },
    reportMeshError,
  );
  const disposeBeforeRecovery = disposeStreaming;
  disposeStreaming = () => {
    detachRecovery();
    disposeBeforeRecovery?.();
  };
  let renderedFrame = 0;
  let perfScene: SceneInstrumentation | undefined;
  let perfGpu: EngineInstrumentation | undefined;
  let perfShaders: EngineInstrumentation | undefined;
  // Shader counters are cumulative; rows report the difference between samples.
  let perfShaderCount = 0;
  let perfShaderMs = 0;
  let activePerfRevision = -1;
  let previousPerfFrameEnd: number | undefined;
  const disposePerfInstrumentation = () => {
    perfScene?.dispose();
    perfGpu?.dispose();
    perfShaders?.dispose();
    perfScene = undefined;
    perfGpu = undefined;
    perfShaders = undefined;
    perfShaderCount = perfShaderMs = 0;
  };
  perfMeta = () => {
    const engine = renderer.engine;
    const gl = (
      engine as { getGlInfo?: () => { vendor: string; renderer: string } }
    ).getGlInfo?.();
    return {
      started: new Date().toISOString(),
      user_agent: navigator.userAgent,
      backend: renderer.backend,
      gpu_vendor: gl?.vendor,
      gpu_renderer: gl?.renderer,
      gpu_timer: Boolean(engine.getCaps().timerQuery),
      device_pixel_ratio: window.devicePixelRatio,
      screen: `${screen.width}x${screen.height}`,
      hardware_concurrency: navigator.hardwareConcurrency,
      seed,
      preset,
      map_tiles: mapTiles,
      route_tree_budget_bytes: GAME_CONSTANTS.traffic.routeTreeBudgetBytes,
      ...(benchTrafficConfig &&
        benchReport && {
          traffic_bench_hash: benchHash,
          traffic_bench_target_vehicles: benchTrafficConfig.vehicles,
          traffic_bench_residents: benchReport.residents,
          traffic_bench_markers: benchReport.markers,
          traffic_bench_expected_vehicles: benchReport.expectedVehicles,
          traffic_bench_estimated_trip_duration_seconds:
            benchReport.estimatedTripDurationSeconds,
        }),
      ...(loadSummary && { load_phases: loadSummary }),
      sample_interval_ms: GAME_CONSTANTS.debug.perfSampleIntervalMs,
      slow_frame_ms: GAME_CONSTANTS.debug.perfSlowFrameMs,
      graphics: JSON.stringify(graphicsSettings),
    };
  };
  if (perfPanel && !benchTrafficScene) perfPanel.button.hidden = false;
  const collectPerfSample = (): Record<string, PerfValue> => {
    const engine = renderer.engine;
    const scaling = engine.getHardwareScalingLevel();
    const memory = (performance as { memory?: { usedJSHeapSize: number } })
      .memory;
    const decorations = meshes?.diagnostics;
    const buildings = buildingLayer?.diagnostics;
    const streaming = streamer?.diagnostics;
    const meshWork = meshQueue?.takeDiagnostics();
    const buildingWork = buildingLayer?.takeDiagnostics();
    const natureWork = { nature_ms_sum: natureMs, nature_ms_max: natureMaxMs };
    natureMs = natureMaxMs = 0;
    const activeStats = activeMeshStats(scene);
    const shaderCounter = perfShaders?.shaderCompilationTimeCounter;
    const shaderCount = shaderCounter?.count ?? 0;
    const shaderMs = shaderCounter?.total ?? 0;
    const shaderValues = {
      shader_compiles: shaderCounter && shaderCount - perfShaderCount,
      shader_compile_ms: shaderCounter && shaderMs - perfShaderMs,
    };
    perfShaderCount = shaderCount;
    perfShaderMs = shaderMs;
    const trafficStats = perfTrafficFrame?.stats;
    const values: Record<string, PerfValue> = {
      engine_fps: engine.getFps(),
      gpu_ms: perfGpu
        ? perfGpu.gpuFrameTimeCounter.lastSecAverage * 1e-6
        : undefined,
      view_h_m:
        camera.orthoTop !== null && camera.orthoBottom !== null
          ? camera.orthoTop - camera.orthoBottom
          : undefined,
      cam_x: camera.target.x + originX,
      cam_z: camera.target.z + originZ,
      cam_yaw_deg: (camera.alpha * 180) / Math.PI,
      css_w: engine.getRenderWidth(true) * scaling,
      css_h: engine.getRenderHeight(true) * scaling,
      render_w: engine.getRenderWidth(true),
      render_h: engine.getRenderHeight(true),
      active_meshes: scene.getActiveMeshes().length,
      total_meshes: scene.meshes.length,
      active_tris: scene.getActiveIndices() / 3,
      materials: scene.materials.length,
      active_materials: activeStats.activeMaterials,
      hw_instances: activeStats.hardwareInstances,
      thin_instances: activeStats.thinInstances,
      ...shaderValues,
      textures: scene.textures.length,
      geometries: scene.getGeometries().length,
      chunks_loaded: decorations?.chunks,
      chunks_loading: streaming?.loading,
      chunks_resident: streaming?.resident,
      chunks_visible: streaming?.visible,
      chunks_render_wanted: streaming?.render,
      mesh_pending: meshWork?.pending,
      mesh_active: meshWork?.active,
      mesh_completed: meshWork?.completed,
      mesh_discarded: meshWork?.discarded,
      mesh_worker_ms_sum: meshWork?.workerMs,
      mesh_worker_ms_max: meshWork?.workerMaxMs,
      mesh_apply_ms_sum: meshWork?.applyMs,
      mesh_apply_ms_max: meshWork?.applyMaxMs,
      mesh_texture_ms_sum: meshWork?.textureMs,
      mesh_texture_ms_max: meshWork?.textureMaxMs,
      ...natureWork,
      nature_pending: meshes?.naturePending,
      building_pending: buildingWork?.pending,
      building_completed: buildingWork?.completed,
      building_discarded: buildingWork?.discarded,
      building_apply_ms_sum: buildingWork?.applyMs,
      building_apply_ms_max: buildingWork?.applyMaxMs,
      deco_lod: decorations?.decorationLod,
      deco_cull_band: decorations?.cullBand,
      ground_cover_hidden: decorations?.groundCoverHidden,
      buildings: buildings?.buildings,
      building_lod: buildings?.buildingLod,
      lot_prop_lod: buildings?.propLod,
      lot_prop_cull_band: buildings?.propCullBand,
      lot_vehicle_lod: buildings?.lotVehicleLod,
      vehicles: vehicleRenderer.vehicleCount,
      vehicles_active: perfTrafficFrame?.count,
      traffic_tick: perfTrafficFrame?.tick,
      traffic_game_seconds: perfTrafficFrame?.gameTimeSeconds,
      traffic_ticks: trafficStats?.ticks,
      traffic_elapsed_s: trafficStats?.elapsedSeconds,
      traffic_lag_s: trafficStats?.lostSeconds,
      traffic_request_queue_ms: trafficStats?.requestQueueWaitMs,
      traffic_tick_ms_avg: trafficStats?.tickMs.average,
      traffic_tick_ms_max: trafficStats?.tickMs.max,
      traffic_trip_generation_ms: trafficStats?.phases.tripGenerationMs,
      traffic_trip_generation_ms_max: trafficStats?.phaseMaxMs.tripGenerationMs,
      traffic_route_queue_ms: trafficStats?.phases.routeQueueMs,
      traffic_route_queue_ms_max: trafficStats?.phaseMaxMs.routeQueueMs,
      traffic_ordering_ms: trafficStats?.phases.orderingMs,
      traffic_ordering_ms_max: trafficStats?.phaseMaxMs.orderingMs,
      traffic_lane_changes_ms: trafficStats?.phases.laneChangesMs,
      traffic_lane_changes_ms_max: trafficStats?.phaseMaxMs.laneChangesMs,
      traffic_movement_ms: trafficStats?.phases.movementMs,
      traffic_movement_ms_max: trafficStats?.phaseMaxMs.movementMs,
      traffic_intersections_ms: trafficStats?.phases.intersectionsMs,
      traffic_intersections_ms_max: trafficStats?.phaseMaxMs.intersectionsMs,
      traffic_frame_build_ms: trafficStats?.phases.frameBuildMs,
      traffic_frame_build_ms_max: trafficStats?.phaseMaxMs.frameBuildMs,
      route_searches: trafficStats?.routing.searches,
      route_search_ms: trafficStats?.routing.searchMs,
      route_search_ms_max: trafficStats?.routing.searchMsMax,
      route_cache_hits: trafficStats?.routing.cacheHits,
      route_cache_misses: trafficStats?.routing.cacheMisses,
      route_trees: trafficStats?.routing.trees,
      route_tree_kb:
        trafficStats && Math.round(trafficStats.routing.treeBytes / 1024),
      route_tree_builds: trafficStats?.routing.treeBuilds,
      route_tree_ms: trafficStats?.routing.treeMs,
      route_queue_len: trafficStats?.routing.queueLen,
      route_queue_wait_s_max: trafficStats?.routing.queueWaitSMax,
      trips_waiting_route: trafficStats?.routing.tripsWaitingRoute,
      route_nodes_expanded: trafficStats?.routing.nodesExpanded,
      route_local_ms: trafficStats?.routing.routeLocalMs,
      route_partial: trafficStats?.routing.routePartial,
      traffic_stop_intersection_wait:
        trafficStats?.stopReasons.intersectionWait,
      traffic_stop_conflict_zone: trafficStats?.stopReasons.conflictZone,
      traffic_stop_merge_wait: trafficStats?.stopReasons.mergeWait,
      traffic_stop_no_route: trafficStats?.stopReasons.noRoute,
      traffic_stop_zone_edge: trafficStats?.stopReasons.zoneEdge,
      traffic_stop_closed_lane: trafficStats?.stopReasons.closedLane,
      traffic_stop_queue: trafficStats?.stopReasons.queue,
      traffic_micro: trafficStats?.microAgents,
      traffic_meso: trafficStats?.mesoAgents,
      traffic_aggregate: trafficStats?.aggregateAgents,
      world_worker_chunk_events: perfWorkerChunkEvents,
      world_worker_rebuild_events: perfWorkerRebuildEvents,
      world_worker_rebuild_lost_vehicles: perfWorkerRebuildLostVehicles,
      world_worker_latest_event_ms: perfWorkerLatestEventMs,
      vehicle_rect_lod: vehicleRenderer.rectLodActive,
      vehicle_sparse: vehicleRenderer.sparseUpdatesActive,
      vehicle_draws: vehicleRenderer.drawCallCount,
      vehicle_frames: perfVehicleFrames,
      chunk_msgs: perfChunkMessages,
      chunk_handle_ms_sum: perfChunkHandleMs,
      chunk_handle_ms_max: perfChunkHandleMaxMs,
      heap_mb: memory ? memory.usedJSHeapSize / 2 ** 20 : undefined,
      shadows: graphicsSettings.shadows,
      shadow_map: graphicsSettings.shadowMapSize,
      render_scale: graphicsSettings.renderScale,
      deco_density: graphicsSettings.decorationDensityPercent,
      deco_lod_h: graphicsSettings.decorationLodViewHeight,
      vehicle_lod_h: graphicsSettings.vehicleLodViewHeight,
      building_lod_h: graphicsSettings.buildingLodViewHeight,
      graphics_current: JSON.stringify(graphicsSettings),
    };
    for (const category of MESH_CATEGORIES) {
      const stats = activeStats.categories[category];
      values[`${category}_m`] = stats.meshes;
      values[`${category}_i`] = stats.instances;
      values[`${category}_src`] = stats.sources;
      values[`${category}_tris`] = stats.triangles;
    }
    perfTrafficFrame = undefined;
    perfVehicleFrames = 0;
    perfChunkMessages = 0;
    perfChunkHandleMs = 0;
    perfChunkHandleMaxMs = 0;
    perfWorkerChunkEvents = 0;
    perfWorkerRebuildEvents = 0;
    perfWorkerRebuildLostVehicles = 0;
    perfWorkerLatestEventMs = undefined;
    perfWorkerChunkEvents = 0;
    perfWorkerRebuildEvents = 0;
    perfWorkerRebuildLostVehicles = 0;
    perfWorkerLatestEventMs = undefined;
    return values;
  };
  const disposeBeforePerf = disposeStreaming;
  disposeStreaming = () => {
    disposePerfInstrumentation();
    disposeBeforePerf?.();
  };
  setBackgroundMetadataProgress(backgroundGeneration, 1);
  renderer.engine.runRenderLoop(() => {
    const frameStart = performance.now();
    if (
      perfRecorder.recording &&
      activePerfRevision !== perfRecordingRevision
    ) {
      activePerfRevision = perfRecordingRevision;
      previousPerfFrameEnd = undefined;
      perfTrafficFrame = undefined;
      perfChunkMessages = 0;
      perfVehicleFrames = 0;
      perfChunkHandleMs = 0;
      perfChunkHandleMaxMs = 0;
      meshQueue?.setRecording(false);
      meshQueue?.setRecording(true);
      buildingLayer?.takeDiagnostics();
      natureMs = natureMaxMs = 0;
      perfShaderCount = perfShaders?.shaderCompilationTimeCounter.count ?? 0;
      perfShaderMs = perfShaders?.shaderCompilationTimeCounter.total ?? 0;
    } else if (!perfRecorder.recording) {
      meshQueue?.setRecording(false);
    }
    let loadingFinished = false;
    let streamMs = 0;
    if (camera.orthoTop !== null && camera.orthoBottom !== null) {
      const height = camera.orthoTop - camera.orthoBottom;
      graphics.setViewHeight(height);
      vehicleRenderer.setViewHeight(
        height,
        graphicsSettings.vehicleLodViewHeight,
      );
      // Use CSS pixels without reading layout or tying visibility to render scale.
      const viewportHeight =
        renderer.engine.getRenderHeight(true) *
        renderer.engine.getHardwareScalingLevel();
      if (viewportHeight > 0) {
        meshes?.setTreeLodViewHeight(
          height,
          viewportHeight,
          graphicsSettings.decorationLodViewHeight,
        );
        buildingLayer?.setViewHeight(
          height,
          viewportHeight,
          graphicsSettings.buildingLodViewHeight,
          graphicsSettings.decorationLodViewHeight,
          graphicsSettings.vehicleLodViewHeight,
        );
      }
    }
    meshes?.setWaterTime(
      scene.animationsEnabled ? performance.now() - animationStart : 0,
    );
    if (isFixture && meshQueue) {
      meshQueue.updateCamera({
        x: camera.target.x,
        z: camera.target.z,
        alpha: camera.alpha,
        width: GAME_CONSTANTS.grid.metersPerChunkEdge,
        height: GAME_CONSTANTS.grid.metersPerChunkEdge,
      });
      if (meshQueue.isIdle() && scene.isReady()) {
        applicationRoot.dataset.testReady = "true";
      }
    }
    if (streamer && meshes && client.isReady()) {
      const [globalX, globalZ] = clampCameraTarget(
        camera.target.x + originX,
        camera.target.z + originZ,
        worldBounds,
      );
      camera.target.x = globalX - originX;
      camera.target.z = globalZ - originZ;
      const nextOrigin = shiftedOrigin(globalX, globalZ, originX, originZ);
      if (nextOrigin) {
        tools?.clearPreview();
        roadTools?.clearPreview();
        camera.target.x -= nextOrigin[0] - originX;
        camera.target.z -= nextOrigin[1] - originZ;
        [originX, originZ] = nextOrigin;
        fogRing?.setOrigin(originX, originZ);
        meshes.setOrigin(originX, originZ);
        laneOverlay?.setOrigin(originX, originZ);
        markerOverlay?.setOrigin(originX, originZ);
        gateOverlay?.setOrigin(originX, originZ);
        buildingLayer?.setOrigin(originX, originZ);
        infoLayers?.setOrigin(originX, originZ);
        sendOrigin();
      }
      if (
        camera.orthoLeft === null ||
        camera.orthoRight === null ||
        camera.orthoTop === null ||
        camera.orthoBottom === null
      ) {
        throw new Error("Orthographic camera bounds are unavailable.");
      }
      const streamStart = perfRecorder.recording ? performance.now() : 0;
      initialChunksStartedAt ??= performance.now();
      // Behind the loading screen chunks mesh back to back, not one per frame.
      meshQueue?.setEager(
        (background && loadSummary === undefined) ||
          (!background && !loadingScreen.hidden) ||
          (benchTrafficScene && initialChunksReadyAt === undefined),
      );
      streamer.update(
        {
          x: globalX,
          z: globalZ,
          alpha: camera.alpha,
          width: camera.orthoRight - camera.orthoLeft,
          height: camera.orthoTop - camera.orthoBottom,
        },
        (!background && !benchTrafficScene) || loadSummary !== undefined,
      );
      if (perfRecorder.recording) streamMs = performance.now() - streamStart;
      const preparing = background && loadSummary === undefined;
      // Buildings and nature are invisible while loading, so only progress matters.
      const loading = preparing || (!background && !loadingScreen.hidden);
      buildingLayer?.update(
        loading
          ? STREAMING_FRAME.loadingBuildingMs
          : STREAMING_FRAME.buildingMs,
      );
      try {
        const elapsed = meshes.updateNature(
          loading ? STREAMING_FRAME.loadingNatureMs : STREAMING_FRAME.natureMs,
        );
        if (preparing || perfRecorder.recording) {
          natureMs += elapsed;
          natureMaxMs = Math.max(natureMaxMs, elapsed);
        }
      } catch (error) {
        reportMeshError(
          error instanceof Error ? error : new Error(String(error)),
        );
        return;
      }
      const now = performance.now();
      // Load the first chunks before sharing their worker with benchmark traffic.
      const canUpdateTraffic =
        liveTraffic &&
        (!background || backgroundEntered) &&
        (!benchTrafficScene || initialChunksReadyAt !== undefined);
      if (
        canUpdateTraffic &&
        now - lastTrafficView >= GAME_CONSTANTS.traffic.viewUpdateIntervalMs
      ) {
        lastTrafficView = now;
        const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
        const cx = Math.floor(globalX / size);
        const cz = Math.floor(globalZ / size);
        camera.getViewMatrix();
        camera.getProjectionMatrix();
        const frustum = Float32Array.from(
          Frustum.GetPlanes(camera.getTransformationMatrix()).flatMap(
            ({ normal, d }) => [normal.x, normal.y, normal.z, d],
          ),
        );
        client.sendCommand({
          t: "view.update",
          frustum,
          cameraChunk: [cx, cz],
          cameraLocal: [
            globalX - cx * size,
            camera.target.y,
            globalZ - cz * size,
          ],
        });
      }
      if (
        canUpdateTraffic &&
        !trafficFramePending &&
        acknowledgedOrigin === originRevision
      ) {
        client.sendCommand({
          t: "vehicles.request",
          requestedAtMs: performance.timeOrigin + performance.now(),
        });
        trafficFramePending = true;
      }
      if (canUpdateTraffic) requestTrafficDebug();
      miniMap?.updateCamera(globalX, globalZ);
      if (
        laneOverlay &&
        laneGraphVisible &&
        performance.now() - lastLaneUpdate >=
          GAME_CONSTANTS.debug.overlayRefreshIntervalMs
      ) {
        lastLaneUpdate = performance.now();
        const regionSide = GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge;
        const tileX = Math.floor(globalX / GAME_CONSTANTS.grid.metersPerTile);
        const tileZ = Math.floor(globalZ / GAME_CONSTANTS.grid.metersPerTile);
        const minX = Math.floor(tileX / regionSide) * regionSide;
        const minZ = Math.floor(tileZ / regionSide) * regionSide;
        client.sendCommand({
          t: "debug.lanes",
          enabled: true,
          area: {
            kind: "area",
            min: [minX, minZ],
            max: [minX + regionSide - 1, minZ + regionSide - 1],
          },
        });
      }
      if (background ? !backgroundEntered : !loadingScreen.hidden) {
        if (background) {
          if (
            backgroundCityLoad?.generation === backgroundGeneration &&
            backgroundCityLoad.status === "loading"
          ) {
            const stages = streamer.getStageProgress(true);
            const share = ({ completed, total }: typeof stages.chunks) =>
              total > 0 ? completed / total : 0;
            const weights = MENU_PLANET.loadProgress;
            setBackgroundProgress(
              backgroundCityLoad,
              weights.metadata +
                weights.chunks * share(stages.chunks) +
                weights.meshes * share(stages.meshes),
            );
          }
        } else {
          const progress = streamer.getLoadingProgress();
          worldLoading.setBlockingProgress(progress.completed, progress.total);
        }
        loadingFinished = streamer.isVisibleReady();
        if (loadingFinished) visibleMeshesAt ??= performance.now();
        if (
          preparing &&
          (meshes.naturePending ||
            buildingLayer?.pending ||
            streamedBuildings?.decodingVisible)
        ) {
          loadingFinished = false;
        }
      }
      if (
        benchTrafficScene &&
        initialChunksReadyAt === undefined &&
        (loadingFinished ||
          (loadingScreen.hidden && streamer.isReady() && scene.isReady()))
      ) {
        initialChunksReadyAt = performance.now();
        if (!meshQueue) throw new Error("Missing initial terrain mesh queue.");
        client.sendCommand({
          t: "load.mesh-applied",
          durationMs: meshQueue.takeLoadTotals().applyMs,
        });
      }
      if (
        (testScene === "chunk_streaming" ||
          testScene === "fog_ring" ||
          testScene === "traffic_transit" ||
          benchTrafficScene ||
          (cityTrafficScene && cityTrafficVisible)) &&
        streamer.isReady() &&
        !buildingLayer?.pending &&
        !streamedBuildings?.decodingVisible &&
        scene.isReady()
      ) {
        applicationRoot.dataset.testReady = "true";
      }
    }
    // The planet covers this canvas. Keep streaming each frame, but only
    // render occasional warm-up frames until the visible content is complete.
    if (background && !backgroundEntered && !loadingFinished && !enteredFrame) {
      if (
        frameStart - lastHiddenRender <
        STREAMING_FRAME.hiddenRenderIntervalMs
      )
        return;
      lastHiddenRender = frameStart;
    }
    infoWhite?.update();
    if (camera.orthoTop !== null && camera.orthoBottom !== null)
      infoLayers?.update(camera.orthoTop - camera.orthoBottom);
    const shadowStart = perfRecorder.recording ? performance.now() : 0;
    shadows.update(camera);
    const shadowMs = perfRecorder.recording
      ? performance.now() - shadowStart
      : 0;
    const renderStart = performance.now();
    scene.render();
    if (
      enteredFrame &&
      (!streamer || streamer.isVisibleReady()) &&
      scene.isReady()
    ) {
      enteredFrame.resolve();
      enteredFrame = undefined;
    }
    const frameEnd = performance.now();
    if (background && loadSummary === undefined) {
      loadFrames++;
      loadRenderMs += frameEnd - renderStart;
    }
    if (perfRecorder.recording) {
      if (!perfScene) {
        perfScene = new SceneInstrumentation(scene);
        perfScene.captureActiveMeshesEvaluationTime = true;
        perfScene.captureRenderTargetsRenderTime = true;
        perfShaders = new EngineInstrumentation(renderer.engine);
        perfShaders.captureShaderCompilationTime = true;
        if (
          renderer.engine.getCaps().timerQuery &&
          typeof (renderer.engine as { captureGPUFrameTime?: unknown })
            .captureGPUFrameTime === "function"
        ) {
          perfGpu = new EngineInstrumentation(renderer.engine);
          perfGpu.captureGPUFrameTime = true;
        }
      } else if (
        perfRecorder.frame(frameEnd, {
          update_ms: renderStart - frameStart,
          render_ms: frameEnd - renderStart,
          between_frames_ms:
            previousPerfFrameEnd === undefined
              ? 0
              : frameStart - previousPerfFrameEnd,
          stream_ms: streamMs,
          shadow_update_ms: shadowMs,
          eval_ms: perfScene.activeMeshesEvaluationTimeCounter.current,
          rtt_ms: perfScene.renderTargetsRenderTimeCounter.current,
          draw_calls: perfScene.drawCallsCounter.current,
        })
      ) {
        perfRecorder.sample(frameEnd, collectPerfSample());
      }
      previousPerfFrameEnd = frameEnd;
    } else if (perfScene) {
      disposePerfInstrumentation();
      previousPerfFrameEnd = undefined;
    }
    if (loadingFinished) {
      if (!background) {
        worldLoading.setBlockingProgress(1, 1);
        worldLoading.hide();
      } else if (
        !backgroundEntered &&
        backgroundCityLoad?.generation === backgroundGeneration &&
        backgroundCityLoad.status !== "ready" &&
        scene.isReady()
      ) {
        const readyAt = performance.now();
        const chunksAt = initialChunksStartedAt ?? readyAt;
        const work = meshQueue?.takeLoadTotals();
        const buildingWork = buildingLayer?.takeDiagnostics();
        loadSummary = JSON.stringify({
          totalMs: readyAt - loadStartedAt,
          stagesMs: {
            startup: worldStartedAt - loadStartedAt,
            world: worldReadyAt - worldStartedAt,
            commands: commandsReadyAt - worldReadyAt,
            renderer: chunksAt - commandsReadyAt,
            initialChunks: readyAt - chunksAt,
          },
          initial: {
            frames: loadFrames,
            meshes: work?.completed,
            discarded: work?.discarded,
            firstDataMs: (firstChunkAt ?? readyAt) - chunksAt,
            firstMeshStartMs: (firstMeshAt ?? readyAt) - chunksAt,
            visibleMeshesMs: (visibleMeshesAt ?? readyAt) - chunksAt,
            sceneWaitMs: readyAt - (visibleMeshesAt ?? readyAt),
          },
          workMs: {
            ...loadWorkMs,
            initial_render: loadRenderMs,
            initial_building_apply: buildingWork?.applyMs,
            initial_nature_apply: natureMs,
            initial_chunk_mesh_apply: work?.applyMs,
            initial_chunk_texture: work?.textureMs,
            initial_chunk_worker_roundtrip: work?.workerMs,
          },
        });
        backgroundCityLoad.progress.stop();
        backgroundCityLoad.status = "ready";
        backgroundCityLoad.percent = 100;
        renderCityLoad();
        miniMap?.startScan();
      }
    }
    if (isTestMode || waterPreview) {
      applicationRoot.dataset.renderFrame = String(++renderedFrame);
    }
    const now = performance.now();
    if (
      now - lastOverlayUpdate <
      GAME_CONSTANTS.debug.overlayRefreshIntervalMs
    ) {
      return;
    }
    lastOverlayUpdate = now;
    overlay.update(renderer.engine.getFps());
    if (!isTestMode) trafficDebugPanel?.updateFps(renderer.engine.getFps());
  });
}

function requestRoadPreview(
  client: SimulationClient,
  command: Extract<SimWorkerCommand, { t: "road.preview" }>,
): Promise<RoadPreviewResult> {
  return new Promise((resolve, reject) => {
    const unsubscribePreview = client.onRoadPreview((result) => {
      unsubscribePreview();
      unsubscribeError();
      resolve(result);
    });
    const unsubscribeError = client.onError((error) => {
      unsubscribePreview();
      unsubscribeError();
      reject(error);
    });
    try {
      client.sendCommand(command);
    } catch (error) {
      unsubscribePreview();
      unsubscribeError();
      reject(error);
    }
  });
}

function requestRoadBuild(
  client: SimulationClient,
  command: Extract<SimWorkerCommand, { t: "road.build" }>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const unsubscribeDelta = client.onWorldDelta(() => {
      unsubscribeDelta();
      unsubscribeError();
      resolve();
    });
    const unsubscribeError = client.onError((error) => {
      unsubscribeDelta();
      unsubscribeError();
      reject(error);
    });
    try {
      client.sendCommand(command);
    } catch (error) {
      unsubscribeDelta();
      unsubscribeError();
      reject(error);
    }
  });
}

function requestRoadRulers(
  client: SimulationClient,
  command: Extract<SimWorkerCommand, { t: "road.rulers" }>,
): Promise<RoadRulersResultMessage> {
  return new Promise((resolve, reject) => {
    let unsubscribeRulers = () => {};
    let unsubscribeError = () => {};
    const cleanup = () => {
      unsubscribeRulers();
      unsubscribeError();
    };
    unsubscribeRulers = client.onRoadRulers((result) => {
      if (result.requestId !== command.requestId) return;
      cleanup();
      resolve(result);
    });
    unsubscribeError = client.onError((error) => {
      cleanup();
      reject(error);
    });
    try {
      client.sendCommand(command);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function requestDemolishArea(
  client: SimulationClient,
  command: Extract<SimWorkerCommand, { t: "demolish.area" }>,
): Promise<DemolishResultMessage> {
  return new Promise((resolve, reject) => {
    let unsubscribeResult = () => {};
    let unsubscribeError = () => {};
    const cleanup = () => {
      unsubscribeResult();
      unsubscribeError();
    };
    unsubscribeResult = client.onDemolishResult((result) => {
      cleanup();
      resolve(result);
    });
    unsubscribeError = client.onError((error) => {
      cleanup();
      reject(error);
    });
    try {
      client.sendCommand(command);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

async function loadRoadPathExamples(diagonalOnly: boolean) {
  const client = new SimulationClient();
  simulationClient = client;
  const halfMap = GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge / 2;
  try {
    await client.initializeWorld({
      bounds: {
        minX: -halfMap,
        minZ: -halfMap,
        maxX: halfMap - 1,
        maxZ: halfMap - 1,
      },
      source: { kind: "flat" },
    });
    return await roadPathExamples(
      diagonalOnly,
      (path, profile) =>
        requestRoadPreview(client, {
          t: "road.preview",
          path,
          profile,
          heightMode: "follow",
          level: 0,
        }),
      (path, profile) =>
        requestRoadBuild(client, {
          t: "road.build",
          path,
          profile,
          heightMode: "follow",
          level: 0,
        }),
    );
  } finally {
    client.dispose();
    simulationClient = undefined;
  }
}

async function startRoadCatalogPreview(
  paths: boolean,
  diagonalOnly = false,
): Promise<void> {
  const examples = paths ? await loadRoadPathExamples(diagonalOnly) : undefined;
  const renderer = await createRenderer(canvas, graphicsSettings);
  activeRenderer = renderer;
  graphicsPanel?.setResolvedBackend(renderer.backend);
  canvas.hidden = false;
  overlay.root.style.display = "none";
  const { scene, ground } = createGameScene(
    renderer.engine,
    GAME_CONSTANTS.debug.roadCatalogPaddingTiles,
  );
  ground.isVisible = false;
  scene.animationsEnabled = false;
  const layout = examples
    ? createRoadPathPreview(scene, examples.examples, examples.columns)
    : createRoadCatalogPreview(scene);
  const camera = createCamera("road-catalog-camera", scene, canvas);
  const cameraAngle = Number(parameters.get("camera") ?? "0");
  if (
    diagonalOnly &&
    (!Number.isInteger(cameraAngle) || cameraAngle < 0 || cameraAngle > 2)
  ) {
    throw new Error("Road diagonal preview camera must be 0, 1, or 2.");
  }
  camera.alpha =
    -Math.PI / 2 + (diagonalOnly ? cameraAngle * (Math.PI / 4) : 0);
  applyTestRotation(camera);
  const pitchRadians = (GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180;
  camera.beta = diagonalOnly ? Math.PI / 2 - pitchRadians : 0.001;
  camera.lowerBetaLimit = camera.beta;
  camera.upperBetaLimit = camera.beta;
  camera.target = Vector3.Zero();
  scene.activeCamera = camera;

  const resize = () => {
    renderer.engine.resize();
    const aspectRatio = canvas.clientWidth / canvas.clientHeight;
    const horizontalProjection =
      Math.abs(Math.cos(camera.alpha)) * layout.widthMeters +
      Math.abs(Math.sin(camera.alpha)) * layout.heightMeters;
    const verticalProjection =
      Math.sin(camera.beta) *
      (Math.abs(Math.sin(camera.alpha)) * layout.widthMeters +
        Math.abs(Math.cos(camera.alpha)) * layout.heightMeters);
    const viewHeight = diagonalOnly
      ? Math.max(verticalProjection, horizontalProjection / aspectRatio) * 1.08
      : Math.max(layout.heightMeters, layout.widthMeters / aspectRatio) * 1.08;
    const viewWidth = viewHeight * aspectRatio;
    camera.orthoLeft = -viewWidth / 2;
    camera.orthoRight = viewWidth / 2;
    camera.orthoTop = viewHeight / 2;
    camera.orthoBottom = -viewHeight / 2;
    camera.radius = Math.max(layout.widthMeters, layout.heightMeters);
  };
  resize();
  window.addEventListener("resize", resize);
  disposeStreaming = () => window.removeEventListener("resize", resize);
  applicationRoot.dataset.worldStatus = "ready";
  let renderedFrame = 0;
  renderer.engine.runRenderLoop(() => {
    scene.render();
    if (isTestMode || waterPreview) {
      applicationRoot.dataset.renderFrame = String(++renderedFrame);
    }
  });
  scene.executeWhenReady(() => {
    applicationRoot.dataset.testReady = "true";
  });
}

async function startBuildingConstructionPreview(): Promise<void> {
  const time = Number(parameters.get("time") ?? "0.5");
  const viewHeightParameter = parameters.get("viewHeight");
  if (!Number.isFinite(time) || time < 0) {
    throw new Error("Building construction time must be a finite number.");
  }
  const renderer = await createRenderer(canvas, graphicsSettings);
  activeRenderer = renderer;
  graphicsPanel?.setResolvedBackend(renderer.backend);
  canvas.hidden = false;
  overlay.root.style.display = "none";
  const { scene, ground } = createGameScene(renderer.engine);
  ground.isVisible = false;
  scene.animationsEnabled = false;
  const preview = createBuildingConstructionPreview(scene, time, (error) => {
    console.error(error);
    applicationRoot.dataset.worldStatus = "error";
  });
  const camera = createCamera("construction-camera", scene, canvas);
  camera.target.copyFrom(preview.target);
  applyTestRotation(camera);
  scene.activeCamera = camera;
  const viewHeight = Number(viewHeightParameter ?? preview.viewHeightMeters);
  const resize = () => {
    renderer.engine.resize();
    const viewWidth =
      viewHeight * (canvas.clientWidth / canvas.clientHeight || 1);
    camera.orthoLeft = -viewWidth / 2;
    camera.orthoRight = viewWidth / 2;
    camera.orthoTop = viewHeight / 2;
    camera.orthoBottom = -viewHeight / 2;
    preview.layer.setViewHeight(viewHeight, canvas.clientHeight || 1);
  };
  resize();
  window.addEventListener("resize", resize);
  disposeStreaming = () => {
    window.removeEventListener("resize", resize);
    preview.layer.dispose();
    preview.shadows.dispose();
  };
  applicationRoot.dataset.worldStatus = "ready";
  let renderedFrame = 0;
  let idleFrames = 0;
  renderer.engine.runRenderLoop(() => {
    preview.layer.update(STREAMING_FRAME.loadingBuildingMs);
    preview.shadows.update(camera);
    scene.render();
    applicationRoot.dataset.renderFrame = String(++renderedFrame);
    idleFrames =
      preview.layer.pending === 0 && scene.isReady() ? idleFrames + 1 : 0;
    // A finished construction rebuilds its chunk, so wait for a few calm frames.
    if (idleFrames === 10) {
      applicationRoot.dataset.constructions = String(
        preview.layer.constructions,
      );
      applicationRoot.dataset.testReady = "true";
    }
  });
}

async function startBuildingPreview(): Promise<void> {
  const assetDirectory = parameters.get("asset");
  if (
    !assetDirectory ||
    !/^\/render-headless-[a-f0-9-]+$/.test(assetDirectory)
  ) {
    throw new Error(
      "Building preview requires a render-headless asset directory.",
    );
  }
  const renderer = await createRenderer(canvas, graphicsSettings);
  activeRenderer = renderer;
  graphicsPanel?.setResolvedBackend(renderer.backend);
  canvas.hidden = false;
  overlay.root.style.display = "none";
  const { scene, ground } = createGameScene(renderer.engine);
  ground.isVisible = false;
  scene.animationsEnabled = false;
  const lod = Number(parameters.get("lod") ?? "0");
  if (lod !== 0 && lod !== 1 && lod !== 2) {
    throw new Error("Building preview LOD must be 0, 1, or 2.");
  }
  const emissiveOnly = parameters.has("emissiveOnly");
  if (emissiveOnly && (lod !== 0 || parameters.has("model"))) {
    throw new Error("Emissive-only preview requires a built LOD0 asset.");
  }
  const requestedHeight = parameters.get("viewHeight");
  const fixedViewHeight =
    requestedHeight === null ? undefined : Number(requestedHeight);
  if (
    fixedViewHeight !== undefined &&
    !(Number.isFinite(fixedViewHeight) && fixedViewHeight > 0)
  ) {
    throw new Error("Building preview viewHeight must be positive and finite.");
  }
  const layout = parameters.has("model")
    ? await createReferenceModelPreview(
        scene,
        assetDirectory,
        parameters.has("flat"),
      )
    : await createBuildingPreview(scene, assetDirectory, lod, emissiveOnly);
  const camera = createCamera("building-preview-camera", scene, canvas);
  camera.target.copyFrom(layout.center);
  const view = parameters.get("view") ?? "iso";
  const sideCameraAngles: Record<string, number> = {
    north: Math.PI / 2,
    east: 0,
    south: -Math.PI / 2,
    west: Math.PI,
  };
  if (
    view !== "custom" &&
    view !== "iso" &&
    view !== "top" &&
    !(view in sideCameraAngles)
  ) {
    throw new Error(`Unknown building preview view: ${view}`);
  }
  if (view === "top") {
    camera.beta = GAME_CONSTANTS.debug.buildingPreviewTopBetaRadians;
  } else if (view === "custom") {
    const alphaValue = parameters.get("alpha");
    const betaValue = parameters.get("beta");
    const alphaDegrees = Number(alphaValue);
    const betaDegrees = Number(betaValue);
    if (
      alphaValue === null ||
      betaValue === null ||
      !Number.isFinite(alphaDegrees) ||
      !Number.isFinite(betaDegrees) ||
      betaDegrees < 0 ||
      betaDegrees > 90
    ) {
      throw new Error(
        "Custom building camera requires alpha and beta degrees.",
      );
    }
    camera.alpha = (alphaDegrees * Math.PI) / 180;
    camera.beta = Math.max(
      GAME_CONSTANTS.debug.buildingPreviewTopBetaRadians,
      Math.PI / 2 - (betaDegrees * Math.PI) / 180,
    );
  } else if (view !== "iso") {
    camera.alpha = sideCameraAngles[view];
  }
  camera.lowerBetaLimit = camera.beta;
  camera.upperBetaLimit = camera.beta;
  const maxDimension = Math.max(layout.width, layout.height, layout.depth);
  camera.radius =
    maxDimension * GAME_CONSTANTS.debug.buildingPreviewCameraDistanceMultiplier;
  applyTestRotation(camera);
  scene.activeCamera = camera;

  const viewHeight =
    fixedViewHeight ??
    maxDimension * GAME_CONSTANTS.debug.buildingPreviewCameraViewScale;
  const resize = () => {
    renderer.engine.resize();
    const aspectRatio = canvas.clientWidth / canvas.clientHeight;
    const viewWidth = viewHeight * aspectRatio;
    camera.orthoLeft = -viewWidth / 2;
    camera.orthoRight = viewWidth / 2;
    camera.orthoTop = viewHeight / 2;
    camera.orthoBottom = -viewHeight / 2;
  };
  resize();
  window.addEventListener("resize", resize);
  disposeStreaming = () => window.removeEventListener("resize", resize);
  applicationRoot.dataset.worldStatus = "ready";
  let renderedFrame = 0;
  renderer.engine.runRenderLoop(() => {
    scene.render();
    if (renderedFrame === 0) {
      applicationRoot.dataset.previewCamera = JSON.stringify({
        alpha: camera.alpha,
        beta: camera.beta,
        viewHeight,
      });
    }
    applicationRoot.dataset.renderFrame = String(++renderedFrame);
  });
  scene.executeWhenReady(() => {
    const measure = layout.silhouetteAspect;
    if (parameters.has("measure") && measure) {
      scene.onAfterRenderObservable.addOnce(() => {
        applicationRoot.dataset.silhouetteAspect = String(measure());
      });
    }
    applicationRoot.dataset.testReady = "true";
  });
}

window.addEventListener("pagehide", () => {
  if (autosaveTimer !== undefined) {
    window.clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
  }
  if (!leavingCity) void flushAutosave().catch(reportSaveError);
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (autosaveTimer !== undefined) window.clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
    if (!leavingCity) void flushAutosave().catch(reportSaveError);
  }
});

function reportStartError(error: unknown, backgroundGeneration?: number): void {
  if (backgroundGeneration !== undefined) {
    const message = error instanceof Error ? error.message : String(error);
    reportBackgroundLoadError(new Error(message), backgroundGeneration);
    return;
  }
  stopCurrentGame();
  if (!shouldStartDirectly) showCityPlanetMenu();
  newGameMenu?.show();
  const message = error instanceof Error ? error.message : String(error);
  console.error(error);
  applicationRoot.dataset.worldStatus = "error";
  overlay.root.style.display = "";
  overlay.setError(`${uiStrings.gameStartFailed}: ${message}`);
}

const shouldStartDirectly =
  isTestMode ||
  waterPreview ||
  parameters.has("map") ||
  parameters.has("preset") ||
  parameters.has("seed") ||
  parameters.has("sea") ||
  parameters.has("trees");

let applyGraphics: ((settings: GraphicsSettings) => void) | undefined;

installUiSounds(document);

if (isTestMode || waterPreview) {
  finishStartupLoading();
  void startGame().catch(reportStartError);
} else {
  canvas.hidden = true;
  const openMenu = (cities: readonly SavedCitySlot[]) => {
    savedCities = [...cities];
    citySelection.update(savedCities, lastEnteredCityId);
    const selected = citySelection.snapshot.selected;
    const hasContinue =
      selected !== undefined &&
      isAutosaveGeneratorCompatible(selected.metadata);
    if (
      (!hasContinue && savedCities.length > 0) ||
      savedCities.some(
        (city) =>
          city.id === lastEnteredCityId &&
          !isAutosaveGeneratorCompatible(city.metadata),
      )
    ) {
      overlay.showNotice(uiStrings.autosaveMismatch);
    }
    if (!shouldStartDirectly) {
      const planet = showCityPlanetMenu();
      void planet.ready.then(finishStartupLoading, failStartupLoading);
    }
    newGameMenu = createNewGameMenu(
      applicationRoot,
      (options) => {
        if (!options.trafficBench) {
          beginNewCityLoad(options);
          return;
        }
        currentCityId = createCityId();
        currentCityName =
          options.cityName?.trim() || uiStrings.newGameDefaultCityName;
        savedSlot = undefined;
        stopCurrentGame();
        newGameMenu?.hide();
        void startGame(options).catch(reportStartError);
      },
      runSelectedCityAction,
      hasContinue,
    );
    renderCitySelection();
    const settings =
      newGameMenu.root.querySelector<HTMLElement>("#settings-menu");
    if (!settings) throw new Error("Settings menu was not found.");
    settingsSection = settings;
    newGameMenu.setDeveloperTools(graphicsSettings.developerTools);
    graphicsPanel = createGraphicsPanel(settings, graphicsSettings, (next) => {
      saveGraphicsSettings(localStorage, next);
      Object.assign(graphicsSettings, next);
      newGameMenu?.setDeveloperTools(next.developerTools);
      applyGraphics?.(next);
    });
    if (pwaPanel) graphicsPanel.actions.append(pwaPanel);
    newGameMenu.setLocked(toolsLocked);
    graphicsPanel.root.inert = toolsLocked;
    if (shouldStartDirectly) {
      finishStartupLoading();
      currentCityId = createCityId();
      currentCityName = uiStrings.newGameDefaultCityName;
      newGameMenu.hide();
      void startGame().catch(reportStartError);
    } else {
      newGameMenu.show();
    }
  };
  void Promise.all([loadCitySlots(reportDamagedCity), loadCurrentCityId()])
    .then(async ([cities, currentId]) => {
      lastEnteredCityId = currentId;
      openMenu(await restoreCityLocations(cities));
    })
    .catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : "Unable to read city saves.";
      console.error("Unable to read city saves.", error);
      overlay.showNotice(`${uiStrings.errorNotice}: ${message}`);
      openMenu([]);
    })
    .catch(failStartupLoading);
}
