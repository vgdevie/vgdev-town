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
import { startPwaUi } from "./pwa/pwa-ui";
import { GraphicsController } from "./render/graphics";
import {
  DEFAULT_GRAPHICS_SETTINGS,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type GraphicsSettings,
} from "./render/graphics-settings";
import { createGraphicsPanel, type GraphicsPanel } from "./ui/graphics-panel";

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
const isTestMode = new URLSearchParams(location.search).has("test");
if (__PWA_ENABLED__ && !isTestMode) {
  startPwaUi(app, canvas, overlay.compassButton);
}
// Test scenes ignore stored settings to stay deterministic.
const graphicsSettings: GraphicsSettings = isTestMode
  ? { ...DEFAULT_GRAPHICS_SETTINGS }
  : loadGraphicsSettings(localStorage);
const graphicsPanel: GraphicsPanel | undefined = isTestMode
  ? undefined
  : createGraphicsPanel(app, graphicsSettings, (settings) =>
      saveGraphicsSettings(localStorage, settings),
    );
overlay.rendererValue.textContent = UI_STRINGS.en.rendererStarting;
let simulationClient: SimulationClient | undefined;

async function startGame(): Promise<void> {
  const testScene = new URLSearchParams(location.search).get("test");
  if (testScene !== null && testScene !== "grid_basic") {
    throw new Error(`Unknown test scene: ${testScene}`);
  }
  const mapParameter = new URLSearchParams(location.search).get("map");
  const mapTiles =
    mapParameter === null
      ? GAME_CONSTANTS.streaming.defaultMapTilesPerEdge
      : Number(mapParameter);
  if (
    mapTiles !== GAME_CONSTANTS.streaming.defaultMapTilesPerEdge &&
    mapTiles !== GAME_CONSTANTS.streaming.stressMapTilesPerEdge
  ) {
    throw new Error(`Unsupported map size: ${mapParameter}`);
  }

  simulationClient = new SimulationClient();
  await simulationClient.waitUntilReady();
  const ping = await simulationClient.ping();
  console.info("Simulation core ready.", {
    version: ping.coreVersion,
    timestampMs: ping.timestampMs,
  });

  const renderer = await createRenderer(canvas, graphicsSettings);
  const { scene, ground, gridTexture } = createGameScene(
    renderer.engine,
    testScene === null
      ? GAME_CONSTANTS.grid.tilesPerChunkEdge
      : GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge,
  );
  if (testScene !== null) {
    scene.animationsEnabled = false;
    scene.metadata = { seed: GAME_CONSTANTS.debug.testSceneSeed };
    overlay.root.style.display = "none";
  }
  const camera = createCamera("city-camera", scene, canvas);
  scene.activeCamera = camera;

  let originX = 0;
  let originZ = 0;
  const client = simulationClient;
  const meshes =
    testScene === null ? new ChunkMeshSet(scene, ground) : undefined;
  const streamer = meshes
    ? new ChunkStreamer(
        mapTiles,
        {
          want: (list) => client.sendCommand({ t: "chunks.want", list }),
          release: (list) => client.sendCommand({ t: "chunks.release", list }),
        },
        meshes,
      )
    : undefined;
  if (streamer) {
    client.onChunkData((message) => streamer.receive(message));
    client.onReady(() => {
      const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
      client.sendCommand({
        t: "origin.set",
        chunk: [originX / size, originZ / size],
      });
      streamer.reconnect();
    });
  }

  const graphics = new GraphicsController(
    {
      engine: renderer.engine,
      camera,
      textures: [gridTexture],
      setChunkBordersVisible: meshes
        ? (visible) => meshes.setBordersVisible(visible)
        : undefined,
    },
    graphicsSettings,
    graphicsSettings.msaa,
  );
  const showPixelRatio = () =>
    graphicsPanel?.setRenderPixelRatio(graphics.getRenderPixelRatio());
  graphicsPanel?.onChange((settings) => {
    graphics.apply(settings);
    showPixelRatio();
  });
  window.addEventListener("resize", () => {
    graphics.refreshScaling();
    showPixelRatio();
  });
  showPixelRatio();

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
  );
  overlay.setRenderer(renderer);

  if (testScene !== null) {
    scene.executeWhenReady(() => {
      scene.render();
      applicationRoot.dataset.testReady = "true";
    });
  }

  let lastOverlayUpdate = 0;
  renderer.engine.runRenderLoop(() => {
    if (streamer && meshes && client.isReady()) {
      const globalX = camera.target.x + originX;
      const globalZ = camera.target.z + originZ;
      const nextOrigin = shiftedOrigin(globalX, globalZ, originX, originZ);
      if (nextOrigin) {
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
    }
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

window.addEventListener("pagehide", () => simulationClient?.dispose(), {
  once: true,
});

void startGame().catch((error: unknown) => {
  simulationClient?.dispose();
  const message = error instanceof Error ? error.message : String(error);
  console.error(error);
  overlay.root.style.display = "";
  overlay.setError(message);
});
