import "./style.css";
import { SimulationClient } from "./bridge/simulation-client";
import { attachCameraControls, createCamera } from "./camera/camera-controller";
import { createRenderer } from "./render/engine";
import { createGameScene } from "./render/scene";
import { createDebugOverlay } from "./ui/debug-overlay";
import { UI_STRINGS } from "./ui/strings";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { ChunkMeshSet } from "./streaming/chunk-meshes";
import { shiftedOrigin } from "./streaming/chunk-plan";
import { ChunkStreamer } from "./streaming/chunk-streamer";
import { TerrainMeshQueue } from "./streaming/terrain-mesh-queue";
import { startPwaUi } from "./pwa/pwa-ui";
import { GraphicsController } from "./render/graphics";
import {
  DEFAULT_GRAPHICS_SETTINGS,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type GraphicsSettings,
} from "./render/graphics-settings";
import { createGraphicsPanel, type GraphicsPanel } from "./ui/graphics-panel";
import { loadTerrainArt } from "./render/terrain-material";
import type { WaterFixture } from "./streaming/water-fixture";
import { createTerrainTools } from "./ui/terrain-tools";
import { TerrainShadows } from "./render/terrain-shadows";
import { createMiniMap, type MiniMap } from "./ui/mini-map";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) {
  throw new Error("Application root element was not found.");
}
const applicationRoot = app;

const canvas = document.createElement("canvas");
canvas.className = "game-canvas";
canvas.setAttribute("aria-label", UI_STRINGS.en.canvasLabel);
app.append(canvas);

const overlay = createDebugOverlay(app);
const parameters = new URLSearchParams(location.search);
const isTestMode = parameters.has("test");
const mapPresets = [
  "plain",
  "coast",
  "islands",
  "river-valley",
  "mountains",
] as const;

function generatedWorldParameters(): {
  seed: string;
  preset: (typeof mapPresets)[number];
  mapTiles: number;
  seaLevelSteps: number;
  treeDensityPercent: number;
} {
  const seed = parameters.get("seed") ?? "0";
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
    parameters.get("preset") ??
    (isTestMode || waterPreview ? "plain" : "coast");
  if (!mapPresets.includes(preset as (typeof mapPresets)[number])) {
    throw new Error(`Invalid preset: ${preset}`);
  }

  const mapParameter = parameters.get("map");
  const mapTiles =
    mapParameter === null
      ? isTestMode || waterPreview
        ? GAME_CONSTANTS.streaming.defaultMapTilesPerEdge
        : GAME_CONSTANTS.streaming.stressMapTilesPerEdge
      : Number(mapParameter);
  if (
    mapTiles !== GAME_CONSTANTS.streaming.defaultMapTilesPerEdge &&
    mapTiles !== GAME_CONSTANTS.streaming.stressMapTilesPerEdge
  ) {
    throw new Error(`Invalid map size: ${mapParameter}`);
  }

  const seaLevelParameter = parameters.get("sea");
  const seaLevelSteps =
    seaLevelParameter === null
      ? GAME_CONSTANTS.terrain.seaLevelSteps
      : Number(seaLevelParameter);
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
    preset: preset as (typeof mapPresets)[number],
    mapTiles,
    seaLevelSteps,
    treeDensityPercent,
  };
}
const waterScenes: readonly WaterFixture[] = [
  "water_river_3drops",
  "water_depths",
  "water_slope_seam",
];
const previewParameter = parameters.get("preview");
const previewScene = isTestMode
  ? undefined
  : previewParameter === "water"
    ? "water_river_3drops"
    : waterScenes.find((scene) => scene === previewParameter);
const waterPreview = previewScene !== undefined;
let tools: ReturnType<typeof createTerrainTools> | undefined;
let toolsLocked = false;
if (__PWA_ENABLED__ && !isTestMode && !waterPreview) {
  startPwaUi(app, canvas, overlay.compassButton, (locked) => {
    toolsLocked = locked;
    if (tools) {
      tools.root.inert = locked;
      if (locked) tools.cancel();
    }
  });
}
// Test scenes ignore stored settings to stay deterministic.
const graphicsSettings: GraphicsSettings = isTestMode
  ? {
      ...DEFAULT_GRAPHICS_SETTINGS,
      shadows: parameters.get("shadows") === "on",
      shadowMapSize: GAME_CONSTANTS.graphics.testShadowMapSize,
    }
  : loadGraphicsSettings(localStorage);
const graphicsPanel: GraphicsPanel | undefined =
  isTestMode || waterPreview
    ? undefined
    : createGraphicsPanel(app, graphicsSettings, (settings) =>
        saveGraphicsSettings(localStorage, settings),
      );
overlay.rendererValue.textContent = UI_STRINGS.en.rendererStarting;
let simulationClient: SimulationClient | undefined;
let disposeStreaming: (() => void) | undefined;

async function startGame(): Promise<void> {
  const testScene = parameters.get("test");
  const waterScene =
    previewScene ?? waterScenes.find((scene) => scene === testScene);
  if (
    testScene !== null &&
    testScene !== "grid_basic" &&
    testScene !== "chunk_seams" &&
    testScene !== "chunk_streaming" &&
    testScene !== "cliff_corners" &&
    waterScene === undefined
  ) {
    throw new Error(`Unknown test scene: ${testScene}`);
  }
  const worldParameters = generatedWorldParameters();
  const { seed, preset, mapTiles, seaLevelSteps, treeDensityPercent } =
    worldParameters;
  graphicsSettings.decorationDensityPercent = treeDensityPercent;
  graphicsPanel?.setDecorationDensityPercent(treeDensityPercent);

  simulationClient = new SimulationClient();
  await simulationClient.waitUntilReady();
  const ping = await simulationClient.ping();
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
  applicationRoot.dataset.worldStatus = "generating";
  overlay.setStatus(`Generating ${preset} map: seed ${seed}`);
  await simulationClient.initializeWorld({
    bounds: worldBounds,
    source: {
      kind: "generated",
      seed,
      preset,
      seaLevelSteps,
    },
  });
  applicationRoot.dataset.worldStatus = "ready";
  overlay.setStatus("Generated world ready");

  const terrainArt = await loadTerrainArt();
  const isFixture =
    testScene === "chunk_seams" ||
    testScene === "cliff_corners" ||
    waterScene !== undefined;
  const isStreaming =
    !isFixture && (testScene === null || testScene === "chunk_streaming");
  const renderer = await createRenderer(canvas, graphicsSettings);
  const { scene, ground, gridTexture } = createGameScene(
    renderer.engine,
    isStreaming
      ? GAME_CONSTANTS.grid.tilesPerChunkEdge
      : GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge,
  );
  if (testScene !== null || waterPreview) {
    if (testScene !== null) scene.animationsEnabled = false;
    scene.metadata = { seed, preset, seaLevelSteps };
    overlay.root.style.display = "none";
  }
  const camera = createCamera("city-camera", scene, canvas);
  scene.activeCamera = camera;

  let originX = 0;
  let originZ = 0;
  const client = simulationClient;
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
        )
      : undefined;
  let unsubscribeChunkData: (() => void) | undefined;
  let miniMap: MiniMap | undefined;
  const reportMeshError = (error: Error) => {
    console.error(error);
    unsubscribeChunkData?.();
    miniMap?.dispose();
    miniMap = undefined;
    renderer.engine.stopRenderLoop();
    overlay.root.style.display = "";
    overlay.setError(error.message);
  };
  const meshQueue = meshes
    ? new TerrainMeshQueue(
        meshes,
        reportMeshError,
        isFixture
          ? {
              minX: -GAME_CONSTANTS.grid.tilesPerChunkEdge,
              minZ: -GAME_CONSTANTS.grid.tilesPerChunkEdge,
              maxX: GAME_CONSTANTS.grid.tilesPerChunkEdge - 1,
              maxZ: GAME_CONSTANTS.grid.tilesPerChunkEdge - 1,
            }
          : worldBounds,
      )
    : undefined;
  client.onError(reportMeshError);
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
              if (client.isReady())
                client.sendCommand({ t: "chunks.release", list });
            },
          },
          meshQueue,
        )
      : undefined;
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
          reportMeshError,
        )
      : undefined;
  miniMap?.startScan();
  disposeStreaming = () => {
    tools?.dispose();
    miniMap?.dispose();
    if (streamer) streamer.dispose();
    else meshQueue?.dispose();
    shadows.dispose();
  };
  if (isFixture && meshQueue) {
    const chunks = waterScene
      ? await (
          await import("./streaming/water-fixture")
        ).waterFixture(waterScene)
      : testScene === "cliff_corners"
        ? await (await import("./streaming/wall-fixture")).wallFixture()
        : await (
            await import("./streaming/chunk-seams-fixture")
          ).chunkSeamsFixture();
    for (const { cx, cz, buffer } of chunks) {
      meshQueue.setChunk(cx, cz, buffer);
    }
    meshes?.setBordersVisible(false);
  }
  if (streamer) {
    unsubscribeChunkData = client.onChunkData((message) => {
      try {
        const encoded = message.buffers[0];
        if (miniMap && encoded instanceof ArrayBuffer) {
          miniMap.receiveChunk(message, encoded.slice(0));
        }
        streamer.receive(message);
      } catch (error) {
        meshQueue?.dispose();
        reportMeshError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    });
  }

  const graphics = new GraphicsController(
    {
      engine: renderer.engine,
      camera,
      textures: [gridTexture],
      setShadows: (enabled, mapSize) => {
        if (!enabled) shadows.setEnabled(false);
        shadows.setMapSize(mapSize);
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
  const showPixelRatio = () =>
    graphicsPanel?.setRenderPixelRatio(graphics.getRenderPixelRatio());
  let activeTreeDensity = treeDensityPercent;
  graphicsPanel?.onChange((settings) => {
    graphics.apply(settings);
    if (settings.decorationDensityPercent !== activeTreeDensity) {
      meshes?.setTreeDensityPercent(settings.decorationDensityPercent);
      activeTreeDensity = settings.decorationDensityPercent;
    }
    showPixelRatio();
  });
  window.addEventListener("resize", () => {
    graphics.refreshScaling();
    showPixelRatio();
  });
  showPixelRatio();

  tools =
    meshes &&
    isStreaming &&
    (testScene === null || testScene === "chunk_streaming")
      ? createTerrainTools(
          applicationRoot,
          canvas,
          scene,
          meshes,
          worldBounds,
          () => [originX, originZ],
          (command) => client.sendCommand(command),
          reportMeshError,
        )
      : undefined;
  if (tools) tools.root.inert = toolsLocked;

  attachCameraControls(
    camera,
    canvas,
    (mesh) => (meshes ? meshes.isGround(mesh) : mesh === ground),
    scene,
    overlay.compassButton,
    (rotating) => {
      graphics.setRotating(rotating);
      showPixelRatio();
    },
    () => tools?.isNavigating() ?? true,
  );
  overlay.setRenderer(renderer);

  if (testScene === "grid_basic") {
    scene.executeWhenReady(() => {
      scene.render();
      applicationRoot.dataset.testReady = "true";
    });
  }

  let lastOverlayUpdate = 0;
  const animationStart = performance.now();
  renderer.engine.runRenderLoop(() => {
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
      const globalX = camera.target.x + originX;
      const globalZ = camera.target.z + originZ;
      const nextOrigin = shiftedOrigin(globalX, globalZ, originX, originZ);
      if (nextOrigin) {
        tools?.clearPreview();
        camera.target.x -= nextOrigin[0] - originX;
        camera.target.z -= nextOrigin[1] - originZ;
        [originX, originZ] = nextOrigin;
        meshes.setOrigin(originX, originZ);
        const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
        client.sendCommand({
          t: "origin.set",
          chunk: [originX / size, originZ / size],
        });
      }
      if (
        camera.orthoLeft === null ||
        camera.orthoRight === null ||
        camera.orthoTop === null ||
        camera.orthoBottom === null
      ) {
        throw new Error("Orthographic camera bounds are unavailable.");
      }
      streamer.update({
        x: globalX,
        z: globalZ,
        alpha: camera.alpha,
        width: camera.orthoRight - camera.orthoLeft,
        height: camera.orthoTop - camera.orthoBottom,
      });
      miniMap?.updateCamera(globalX, globalZ);
      if (
        testScene === "chunk_streaming" &&
        streamer.isReady() &&
        scene.isReady()
      ) {
        applicationRoot.dataset.testReady = "true";
      }
    }
    shadows.update(camera.target, camera.radius);
    scene.render();
    const now = performance.now();
    if (
      now - lastOverlayUpdate <
      GAME_CONSTANTS.debug.overlayRefreshIntervalMs
    ) {
      return;
    }
    lastOverlayUpdate = now;
    overlay.update(renderer.engine.getFps(), renderer.engine.getDeltaTime());
  });
}

window.addEventListener(
  "pagehide",
  () => {
    disposeStreaming?.();
    simulationClient?.dispose();
  },
  {
    once: true,
  },
);

void startGame().catch((error: unknown) => {
  simulationClient?.dispose();
  const message = error instanceof Error ? error.message : String(error);
  console.error(error);
  applicationRoot.dataset.worldStatus = "error";
  overlay.root.style.display = "";
  overlay.setError(message);
});
