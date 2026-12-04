import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  ROAD_PROFILES,
  type QuarterTurn,
  type RoadHeightMode,
  type RoadPreviewResult,
  type RoadProfileId,
  type SimWorkerCommand,
  type WorldBounds,
} from "@vgdev/shared";
import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import { BUILT_IN_ROAD_TEMPLATES } from "../bridge/road-templates";
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";

type Direction = readonly [x: number, z: number];
type TileCoordinate = readonly [x: number, z: number];

const directions: readonly Direction[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

const profileIcons: Record<RoadProfileId, string> = {
  dirt: "·",
  street: "↔",
  street_oneway: "→",
  regional: "━",
  transit: "▥",
  transit_oneway: "▶",
  highway: "⇉",
  ramp: "↗",
};

function isWithinBounds(tile: TileCoordinate, bounds: WorldBounds): boolean {
  return (
    tile[0] >= bounds.minX &&
    tile[0] <= bounds.maxX &&
    tile[1] >= bounds.minZ &&
    tile[1] <= bounds.maxZ
  );
}

export function roadPathFromTiles(
  start: TileCoordinate,
  target: TileCoordinate,
  bounds: WorldBounds,
): TileCoordinate[] | undefined {
  if (!isWithinBounds(start, bounds) || !isWithinBounds(target, bounds)) {
    return undefined;
  }
  const dx = target[0] - start[0];
  const dz = target[1] - start[1];
  if (dx === 0 && dz === 0) return undefined;

  const diagonal = Math.abs(dx) === Math.abs(dz);
  const stepX = diagonal || Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0;
  const stepZ = diagonal || Math.abs(dz) > Math.abs(dx) ? Math.sign(dz) : 0;
  const length = Math.max(Math.abs(dx), Math.abs(dz));
  const path = Array.from(
    { length: length + 1 },
    (_, index) => [start[0] + stepX * index, start[1] + stepZ * index] as const,
  );
  return path.every((tile) => isWithinBounds(tile, bounds)) ? path : undefined;
}

type RoadToolStrings = (typeof UI_STRINGS)["en"] | (typeof UI_STRINGS)["ru"];

function createButton(
  label: string,
  onClick: () => void,
  className?: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  if (className) button.className = className;
  button.addEventListener("click", onClick);
  return button;
}

function formatRoadReason(
  strings: RoadToolStrings,
  result: RoadPreviewResult,
): string {
  if (result.reasons.length > 0) {
    const labels = result.reasons.map(({ code }) => strings.roadReasons[code]);
    return [...new Set(labels)].join("; ");
  }
  if (result.status === "yellow") return strings.roadPreviewWarning;
  if (result.status === "red") return strings.roadPreviewInvalid;
  return strings.roadPreviewReady;
}

export function createRoadTools(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  scene: Scene,
  camera: ArcRotateCamera,
  meshes: ChunkMeshSet,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  send: (command: SimWorkerCommand) => void,
  requestPreview: (
    command: Extract<SimWorkerCommand, { t: "road.preview" }>,
  ) => Promise<RoadPreviewResult>,
  onError: (error: Error) => void,
): {
  root: HTMLElement;
  isActive(): boolean;
  allowSinglePointerPan(): boolean;
  clearPreview(): void;
  dispose(): void;
} {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "road-tools";
  root.setAttribute("aria-label", strings.roadsTitle);
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.className = "road-tools__summary";
  summary.append(
    createIcon("map"),
    document.createTextNode(strings.roadsTitle),
  );
  summary.setAttribute("aria-label", strings.roadsTitle);
  const palette = document.createElement("div");
  palette.className = "road-tools__palette";
  const options = document.createElement("div");
  options.className = "road-tools__options";
  const hint = document.createElement("p");
  hint.textContent = strings.roadToolHint;
  const status = document.createElement("p");
  status.className = "road-tools__status";
  status.setAttribute("role", "status");
  const menu = document.createElement("div");
  menu.className = "road-tools__context";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", strings.roadContextMenu);
  menu.hidden = true;
  details.append(summary, palette, options, hint, status, menu);
  root.append(details);
  container.append(root);

  const heightLabel = document.createElement("label");
  heightLabel.textContent = `${strings.roadHeight} `;
  const heightMode = document.createElement("select");
  const heightOptions: readonly [RoadHeightMode, string][] = [
    ["follow", strings.roadHeightFollow],
    ["hold", strings.roadHeightHold],
    ["fixed", strings.roadHeightFixed],
  ];
  for (const [value, label] of heightOptions) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    heightMode.append(option);
  }
  heightLabel.append(heightMode);
  const levelLabel = document.createElement("label");
  levelLabel.textContent = `${strings.roadLevel} `;
  const level = document.createElement("select");
  const levelStep =
    GAME_CONSTANTS.terrain.bridgeLevelSteps /
    GAME_CONSTANTS.roads.maxBridgeLevels;
  for (
    let value = levelStep;
    value <= GAME_CONSTANTS.roads.maxBridgeLevels;
    value += levelStep
  ) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = `+${value}`;
    level.append(option);
  }
  levelLabel.append(level);
  heightMode.addEventListener("change", () => {
    levelLabel.hidden = heightMode.value !== "fixed";
    refreshCandidate();
  });
  levelLabel.hidden = true;
  const underBridgeLabel = document.createElement("label");
  const underBridge = document.createElement("input");
  underBridge.type = "checkbox";
  underBridgeLabel.append(underBridge, ` ${strings.roadUnderBridge}`);
  const templateLabel = document.createElement("label");
  templateLabel.textContent = `${strings.roadTemplate} `;
  const templateSelect = document.createElement("select");
  for (const template of BUILT_IN_ROAD_TEMPLATES) {
    const option = document.createElement("option");
    option.value = template.id;
    option.textContent = strings.roadTemplates[template.id];
    templateSelect.append(option);
  }
  templateLabel.append(templateSelect);
  const templateRotationLabel = document.createElement("label");
  templateRotationLabel.textContent = `${strings.roadTemplateRotation} `;
  const templateRotationSelect = document.createElement("select");
  const templateRotations: readonly QuarterTurn[] = [0, 90, 180, 270];
  for (const rotation of templateRotations) {
    const option = document.createElement("option");
    option.value = String(rotation);
    option.textContent = `${rotation}°`;
    templateRotationSelect.append(option);
  }
  templateRotationLabel.append(templateRotationSelect);
  let selectedTemplateRotation: QuarterTurn = 0;
  templateRotationSelect.addEventListener("change", () => {
    const rotation = templateRotations.find(
      (value) => String(value) === templateRotationSelect.value,
    );
    if (rotation === undefined) {
      const error = new Error("Invalid road template rotation.");
      status.textContent = error.message;
      onError(error);
      return;
    }
    selectedTemplateRotation = rotation;
  });
  let placingTemplate = false;
  const placeTemplateButton = createButton(strings.roadTemplatePlace, () => {
    placingTemplate = !placingTemplate;
    placeTemplateButton.setAttribute("aria-pressed", String(placingTemplate));
    startTile = undefined;
    currentPath = undefined;
    clearRuler();
    clearPreviewMesh();
    status.textContent = placingTemplate
      ? strings.roadTemplateChooseOrigin
      : "";
  });
  placeTemplateButton.setAttribute("aria-pressed", "false");
  options.append(
    heightLabel,
    levelLabel,
    underBridgeLabel,
    templateLabel,
    templateRotationLabel,
    placeTemplateButton,
  );

  let selectedProfile: RoadProfileId = "street";
  let startTile: TileCoordinate | undefined;
  let currentPath: TileCoordinate[] | undefined;
  let lastPreviewKey = "";
  let contextTile: TileCoordinate | undefined;
  let previewMesh: LinesMesh | undefined;
  let previewRevision = 0;
  let previewRunning = false;
  let queuedPreview:
    | {
        command: Extract<SimWorkerCommand, { t: "road.preview" }>;
        revision: number;
      }
    | undefined;
  let anchorHeight = 0;
  let activePointer: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;
  const pointers = new Set<number>();
  let multiPointer = false;
  const ruler = document.createElement("div");
  ruler.className = "road-ruler";
  ruler.setAttribute("aria-hidden", "true");
  container.append(ruler);
  let rulerMarkers: { tile: TileCoordinate; element: HTMLSpanElement }[] = [];
  let lastRulerUpdate = 0;

  const clearPreviewMesh = () => {
    previewMesh?.dispose();
    previewMesh = undefined;
  };
  const clearRuler = () => {
    ruler.replaceChildren();
    rulerMarkers = [];
  };
  const clearPreview = () => {
    startTile = undefined;
    currentPath = undefined;
    lastPreviewKey = "";
    previewRevision++;
    queuedPreview = undefined;
    clearPreviewMesh();
    clearRuler();
    menu.hidden = true;
  };
  const drawPath = (path: readonly TileCoordinate[], color: Color3) => {
    clearPreviewMesh();
    const points = path.map(([x, z]) => {
      const outline = meshes.tileOutline(x, z);
      if (outline) {
        const center = outline
          .slice(0, -1)
          .reduce((sum, point) => sum.addInPlace(point), Vector3.Zero())
          .scaleInPlace(1 / (outline.length - 1));
        return center;
      }
      const meters = GAME_CONSTANTS.grid.metersPerTile;
      const [originX, originZ] = origin();
      return new Vector3(
        (x + 0.5) * meters - originX,
        anchorHeight,
        (z + 0.5) * meters - originZ,
      );
    });
    const lines: Vector3[][] = [];
    if (points.length > 1) lines.push(points);
    if (points.length > 1) {
      const end = points[points.length - 1];
      const previous = points[points.length - 2];
      const direction = end.subtract(previous).normalize();
      const side = new Vector3(-direction.z, 0, direction.x);
      const arrowLength =
        GAME_CONSTANTS.grid.metersPerTile /
        GAME_CONSTANTS.grid.propCellsPerTileEdge;
      lines.push([
        end.subtract(direction.scale(arrowLength)).add(side.scale(arrowLength)),
        end,
        end
          .subtract(direction.scale(arrowLength))
          .subtract(side.scale(arrowLength)),
      ]);
    }
    if (lines.length === 0) return;
    previewMesh = MeshBuilder.CreateLineSystem(
      "road-tool-preview",
      { lines },
      scene,
    );
    previewMesh.color = color;
    previewMesh.isPickable = false;
  };
  const previewColor = (result: RoadPreviewResult) =>
    result.status === "green"
      ? Color3.FromHexString("#46d17a")
      : result.status === "yellow"
        ? Color3.FromHexString("#f1c84b")
        : Color3.FromHexString("#ef5454");

  const run = (command: SimWorkerCommand) => {
    try {
      send(command);
      return true;
    } catch (error) {
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      status.textContent = normalized.message;
      status.dataset.state = "red";
      onError(normalized);
      return false;
    }
  };

  const processPreviewQueue = async () => {
    if (previewRunning || !queuedPreview) return;
    previewRunning = true;
    const next = queuedPreview;
    queuedPreview = undefined;
    try {
      const result = await requestPreview(next.command);
      if (next.revision === previewRevision && currentPath) {
        drawPath(currentPath, previewColor(result));
        status.dataset.state = result.status;
        status.textContent = formatRoadReason(strings, result);
      }
    } catch (error) {
      if (next.revision === previewRevision) {
        const normalized =
          error instanceof Error ? error : new Error(String(error));
        status.textContent = normalized.message;
        status.dataset.state = "red";
        lastPreviewKey = "";
        clearPreviewMesh();
        onError(normalized);
      }
    } finally {
      previewRunning = false;
      if (queuedPreview) void processPreviewQueue();
    }
  };

  const queuePathPreview = (path: TileCoordinate[]) => {
    const heightModeValue = heightMode.value as RoadHeightMode;
    const levelValue = heightModeValue === "fixed" ? Number(level.value) : 0;
    const key = JSON.stringify([
      path,
      selectedProfile,
      heightModeValue,
      levelValue,
    ]);
    if (key === lastPreviewKey) return;
    lastPreviewKey = key;
    currentPath = path;
    const revision = ++previewRevision;
    const command: Extract<SimWorkerCommand, { t: "road.preview" }> = {
      t: "road.preview",
      path,
      profile: selectedProfile,
      heightMode: heightModeValue,
      level: levelValue,
    };
    queuedPreview = { command, revision };
    drawPath(path, Color3.FromHexString("#d9c46c"));
    status.dataset.state = "pending";
    status.textContent = strings.roadPreviewChecking;
    void processPreviewQueue();
  };

  const pickTile = (clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    const pick = scene.pick(clientX - rect.left, clientY - rect.top, (mesh) =>
      meshes.isGround(mesh),
    );
    if (!pick?.hit || !pick.pickedPoint) return undefined;
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const [originX, originZ] = origin();
    const tile: TileCoordinate = [
      Math.floor((pick.pickedPoint.x + originX) / meters),
      Math.floor((pick.pickedPoint.z + originZ) / meters),
    ];
    if (!isWithinBounds(tile, bounds)) return undefined;
    return tile;
  };

  const buildAt = (tile: TileCoordinate) => {
    if (placingTemplate) {
      const sent = run({
        t: "template.place",
        id: templateSelect.value,
        origin: tile,
        rotation: selectedTemplateRotation,
      });
      if (!sent) return;
      placingTemplate = false;
      placeTemplateButton.setAttribute("aria-pressed", "false");
      status.textContent = strings.roadTemplatePlaced;
      return;
    }
    if (!startTile) {
      startTile = tile;
      currentPath = undefined;
      lastPreviewKey = "";
      clearPreviewMesh();
      const outline = meshes.tileOutline(tile[0], tile[1]);
      anchorHeight = outline
        ? outline.slice(0, -1).reduce((sum, point) => sum + point.y, 0) /
          (outline.length - 1)
        : GAME_CONSTANTS.water.surfaceOffsetMeters;
      makeRuler();
      status.dataset.state = "pending";
      status.textContent = strings.roadChooseEnd;
      return;
    }
    const path = roadPathFromTiles(startTile, tile, bounds);
    if (!path) {
      status.textContent =
        tile[0] === startTile[0] && tile[1] === startTile[1]
          ? strings.roadChooseFarther
          : strings.roadUnavailable;
      return;
    }
    queuePathPreview(path);
    const sent = run({
      t: "road.build",
      path,
      profile: selectedProfile,
      heightMode: heightMode.value as RoadHeightMode,
      level: heightMode.value === "fixed" ? Number(level.value) : 0,
    });
    if (!sent) {
      clearPreview();
      return;
    }
    startTile = undefined;
    clearRuler();
    status.textContent = strings.roadBuildSent;
  };

  const makeRuler = () => {
    clearRuler();
    if (!startTile) return;
    const viewWidth =
      (camera.orthoRight ?? GAME_CONSTANTS.grid.metersPerChunkEdge) -
      (camera.orthoLeft ?? -GAME_CONSTANTS.grid.metersPerChunkEdge);
    const viewHeight =
      (camera.orthoTop ?? GAME_CONSTANTS.grid.metersPerChunkEdge) -
      (camera.orthoBottom ?? -GAME_CONSTANTS.grid.metersPerChunkEdge);
    const maxSteps = Math.ceil(
      Math.max(viewWidth, viewHeight) /
        Math.sin((GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180) /
        GAME_CONSTANTS.grid.metersPerTile,
    );
    for (const [stepX, stepZ] of directions) {
      let step = 1;
      while (step <= maxSteps) {
        const tile: TileCoordinate = [
          startTile[0] + stepX * step,
          startTile[1] + stepZ * step,
        ];
        if (!isWithinBounds(tile, bounds)) break;
        const marker = document.createElement("span");
        marker.className = "road-ruler__mark";
        marker.textContent = String(step);
        ruler.append(marker);
        rulerMarkers.push({ tile, element: marker });
        step++;
      }
    }
  };

  const updateRuler = () => {
    if (rulerMarkers.length === 0) return;
    const now = performance.now();
    if (now - lastRulerUpdate < GAME_CONSTANTS.debug.overlayRefreshIntervalMs)
      return;
    lastRulerUpdate = now;
    const engine = scene.getEngine();
    const viewport = camera.viewport.toGlobal(
      engine.getRenderWidth(),
      engine.getRenderHeight(),
    );
    const transform = scene.getTransformMatrix();
    const renderWidth = engine.getRenderWidth();
    const renderHeight = engine.getRenderHeight();
    const rect = canvas.getBoundingClientRect();
    const parentRect = container.getBoundingClientRect();
    const scaleX = canvas.clientWidth / renderWidth;
    const scaleY = canvas.clientHeight / renderHeight;
    for (const { tile, element } of rulerMarkers) {
      const meters = GAME_CONSTANTS.grid.metersPerTile;
      const [originX, originZ] = origin();
      const projected = Vector3.Project(
        new Vector3(
          (tile[0] + 0.5) * meters - originX,
          anchorHeight,
          (tile[1] + 0.5) * meters - originZ,
        ),
        Matrix.Identity(),
        transform,
        viewport,
      );
      const x = projected.x * scaleX + rect.left - parentRect.left;
      const y = projected.y * scaleY + rect.top - parentRect.top;
      const visible =
        projected.z >= 0 &&
        projected.z <= 1 &&
        x >= rect.left - parentRect.left &&
        x <= rect.right - parentRect.left &&
        y >= rect.top - parentRect.top &&
        y <= rect.bottom - parentRect.top;
      element.hidden = !visible;
      if (visible) {
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;
      }
    }
  };
  const rulerObserver = scene.onAfterRenderObservable.add(updateRuler);

  const updateFromPointer = (event: PointerEvent) => {
    if (!details.open || !startTile || canvas.inert) return;
    const tile = pickTile(event.clientX, event.clientY);
    if (!tile) {
      status.textContent = strings.roadUnavailable;
      return;
    }
    const path = roadPathFromTiles(startTile, tile, bounds);
    if (path) queuePathPreview(path);
  };
  const refreshCandidate = () => {
    if (!startTile || !currentPath) return;
    queuePathPreview(currentPath);
  };

  for (const profile of Object.keys(ROAD_PROFILES) as RoadProfileId[]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "road-tools__profile";
    button.dataset.profile = profile;
    button.setAttribute("aria-pressed", String(profile === selectedProfile));
    button.setAttribute("aria-label", strings.roadProfiles[profile]);
    button.title = strings.roadProfiles[profile];
    const icon = document.createElement("span");
    icon.className = "road-tools__icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = profileIcons[profile];
    const label = document.createElement("span");
    label.textContent = strings.roadProfiles[profile];
    button.append(icon, label);
    button.addEventListener("click", () => {
      selectedProfile = profile;
      for (const element of palette.querySelectorAll("button")) {
        element.setAttribute(
          "aria-pressed",
          String(element.dataset.profile === selectedProfile),
        );
      }
      refreshCandidate();
    });
    palette.append(button);
  }

  const undo = createButton(strings.undo, () => run({ t: "undo" }));
  const redo = createButton(strings.redo, () => run({ t: "redo" }));
  options.append(undo, redo);
  heightMode.addEventListener("change", refreshCandidate);
  level.addEventListener("change", refreshCandidate);
  underBridge.addEventListener("change", refreshCandidate);

  const closeContextMenu = () => {
    menu.hidden = true;
    menu.replaceChildren();
  };
  const openContextMenu = (tile: TileCoordinate) => {
    contextTile = tile;
    closeContextMenu();
    menu.append(
      createButton(strings.roadDelete, () => {
        if (!contextTile) return;
        run({
          t: "road.remove",
          tiles: [contextTile],
          underBridge: underBridge.checked,
        });
        closeContextMenu();
      }),
    );
    const profile = ROAD_PROFILES[selectedProfile];
    if (profile.backwardLanes === 0) {
      menu.append(
        createButton(strings.roadDirectionForward, () => {
          if (!contextTile) return;
          run({
            t: "road.setOneway",
            tiles: [contextTile],
            reversed: false,
            underBridge: underBridge.checked,
          });
          closeContextMenu();
        }),
        createButton(strings.roadDirectionReverse, () => {
          if (!contextTile) return;
          run({
            t: "road.setOneway",
            tiles: [contextTile],
            reversed: true,
            underBridge: underBridge.checked,
          });
          closeContextMenu();
        }),
      );
    }
    menu.append(
      createButton(strings.roadChangeType, () => {
        if (!contextTile) return;
        startTile = contextTile;
        currentPath = undefined;
        lastPreviewKey = "";
        clearPreviewMesh();
        const outline = meshes.tileOutline(contextTile[0], contextTile[1]);
        anchorHeight = outline
          ? outline.reduce((sum, point) => sum + point.y, 0) / outline.length
          : GAME_CONSTANTS.water.surfaceOffsetMeters;
        makeRuler();
        status.textContent = strings.roadChooseEnd;
        closeContextMenu();
      }),
    );
    menu.hidden = false;
  };

  const down = (event: PointerEvent) => {
    pointers.add(event.pointerId);
    if (pointers.size > 1) {
      multiPointer = true;
      activePointer = undefined;
      pointerStart = undefined;
      return;
    }
    if (
      !details.open ||
      canvas.inert ||
      multiPointer ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return;
    activePointer = event.pointerId;
    pointerStart = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    updateFromPointer(event);
  };
  const move = (event: PointerEvent) => {
    if (
      event.pointerId === activePointer &&
      pointerStart &&
      Math.hypot(
        event.clientX - pointerStart.x,
        event.clientY - pointerStart.y,
      ) > GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      activePointer = undefined;
      pointerStart = undefined;
      return;
    }
    if (
      event.pointerId === activePointer ||
      (activePointer === undefined &&
        event.pointerType === "mouse" &&
        event.buttons === 0)
    )
      updateFromPointer(event);
  };
  const finish = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (pointers.size === 0) multiPointer = false;
    if (event.pointerId !== activePointer) return;
    activePointer = undefined;
    const start = pointerStart;
    pointerStart = undefined;
    if (canvas.hasPointerCapture(event.pointerId))
      canvas.releasePointerCapture(event.pointerId);
    if (
      event.type === "pointercancel" ||
      canvas.inert ||
      !details.open ||
      !start ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    )
      return;
    const tile = pickTile(event.clientX, event.clientY);
    if (tile) buildAt(tile);
    else status.textContent = strings.roadUnavailable;
  };
  const contextMenu = (event: MouseEvent) => {
    if (!details.open || canvas.inert) return;
    const tile = pickTile(event.clientX, event.clientY);
    if (!tile) return;
    event.preventDefault();
    activePointer = undefined;
    pointerStart = undefined;
    openContextMenu(tile);
  };
  details.addEventListener("toggle", () => {
    if (!details.open) {
      clearPreview();
      placingTemplate = false;
      placeTemplateButton.setAttribute("aria-pressed", "false");
      status.textContent = "";
    }
  });
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("contextmenu", contextMenu);

  return {
    root,
    isActive: () => details.open,
    allowSinglePointerPan: () => !details.open,
    clearPreview,
    dispose() {
      clearPreview();
      scene.onAfterRenderObservable.remove(rulerObserver);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finish);
      canvas.removeEventListener("pointercancel", finish);
      canvas.removeEventListener("contextmenu", contextMenu);
      root.remove();
      ruler.remove();
    },
  };
}
