import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  ROAD_MAX_LEVEL,
  ROAD_PROFILES,
  type RoadPreviewReasonCode,
  type RoadProfileId,
  type RoadRulersResultMessage,
  type SimWorkerCommand,
  type WorldBounds,
} from "@vgdev/shared";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";
import type { ToolSubmenuRow } from "./tools/submenu";

type TileCoordinate = readonly [x: number, z: number];
type RulerCommand = Extract<SimWorkerCommand, { t: "road.rulers" }>;
type RoadBuildCommand = Extract<SimWorkerCommand, { t: "road.build" }>;
type RoadToolStrings = (typeof UI_STRINGS)["en"] | (typeof UI_STRINGS)["ru"];

interface RulerTile {
  tile: TileCoordinate;
  class: "flat" | "changed" | "blocked";
  reason?: RoadPreviewReasonCode;
}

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

function tileKey([x, z]: TileCoordinate): string {
  return `${x},${z}`;
}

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

function roadReason(
  strings: RoadToolStrings,
  reason: RoadPreviewReasonCode | undefined,
): string {
  return reason ? strings.roadReasons[reason] : strings.roadUnavailable;
}

export function createRoadTools(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: ChunkMeshSet,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  requestRulers: (command: RulerCommand) => Promise<RoadRulersResultMessage>,
  buildRoad: (command: RoadBuildCommand) => Promise<void>,
  onError: (error: Error) => void,
  onNotice: (message: string) => void,
  onLevelChange: (level: number) => void,
  onSubmenuChange: (rows: readonly ToolSubmenuRow[]) => void,
): {
  isActive(): boolean;
  isLocked(): boolean;
  allowSinglePointerPan(): boolean;
  activate(profile: RoadProfileId): void;
  deactivate(): void;
  clearPreview(): void;
  setLocked(locked: boolean): void;
  getSubmenuRows(): ToolSubmenuRow[];
  dispose(): void;
} {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const ruler = document.createElement("div");
  ruler.className = "road-ruler";
  ruler.setAttribute("aria-hidden", "true");
  container.append(ruler);

  let selectedProfile: RoadProfileId = "street";
  let startTile: TileCoordinate | undefined;
  let startLevel = 0;
  let endLevel = 0;
  let join = true;
  let constantHeight = false;
  let active = false;
  let locked = false;
  let pending = false;
  let rulerRequestId = 0;
  let rulerRevision = 0;
  let rulerTiles = new Map<string, RulerTile>();
  let lineMeshes: LinesMesh[] = [];
  let pointerId: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;
  let longPressTimer: number | undefined;
  let longPressHandled = false;

  const emitSubmenu = () => {
    if (active) onSubmenuChange(getSubmenuRows());
  };
  const clearRulerMeshes = () => {
    for (const mesh of lineMeshes) mesh.dispose();
    lineMeshes = [];
  };
  const clearRuler = () => {
    clearRulerMeshes();
    ruler.replaceChildren();
    rulerTiles = new Map();
  };
  const clearPreview = () => {
    startTile = undefined;
    rulerRevision++;
    pending = false;
    clearRuler();
    emitSubmenu();
  };
  const makeRulerCommand = (
    tile: TileCoordinate,
    level: number,
  ): RulerCommand => ({
    t: "road.rulers",
    requestId: rulerRequestId++,
    start: tile,
    profile: selectedProfile,
    startLevel: level,
    endLevel: constantHeight ? level : endLevel,
    constantHeight,
    join,
  });
  const lineColor = {
    flat: Color3.FromHexString("#57d9f4"),
    changed: Color3.FromHexString("#f2a23a"),
    blocked: Color3.FromHexString("#ef4b4b"),
  } as const;
  const createTileOutline = (tile: TileCoordinate): Vector3[] => {
    const [x, z] = tile;
    const points = meshes.tileOutline(x, z);
    const height =
      points === undefined
        ? startAnchorHeight(tile)
        : points.slice(0, -1).reduce((sum, point) => sum + point.y, 0) /
          (points.length - 1);
    const levelHeight = GAME_CONSTANTS.terrain.bridgeLevelMeters * startLevel;
    if (points) {
      return points.map(
        (point) => new Vector3(point.x, height + levelHeight, point.z),
      );
    }
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const [originX, originZ] = origin();
    const left = x * meters - originX;
    const near = z * meters - originZ;
    return [
      new Vector3(left, height + levelHeight, near),
      new Vector3(left + meters, height + levelHeight, near),
      new Vector3(left + meters, height + levelHeight, near + meters),
      new Vector3(left, height + levelHeight, near + meters),
      new Vector3(left, height + levelHeight, near),
    ];
  };
  const renderRulers = (result: RoadRulersResultMessage) => {
    clearRuler();
    for (const direction of result.directions) {
      for (const entry of direction.tiles) {
        const tile = entry.tile as TileCoordinate;
        rulerTiles.set(tileKey(tile), {
          tile,
          class: entry.class,
          reason: entry.reason,
        });
      }
    }
    for (const className of ["flat", "changed", "blocked"] as const) {
      const lines = [...rulerTiles.values()]
        .filter((entry) => entry.class === className)
        .map((entry) => createTileOutline(entry.tile));
      if (lines.length === 0) continue;
      const mesh = MeshBuilder.CreateLineSystem(
        `road-ruler-${className}`,
        { lines },
        scene,
      );
      mesh.color = lineColor[className];
      mesh.isPickable = false;
      lineMeshes.push(mesh);
    }
  };
  const refreshRulers = async () => {
    if (!active || locked || !startTile || pending) return;
    const revision = ++rulerRevision;
    try {
      const result = await requestRulers(
        makeRulerCommand(startTile, startLevel),
      );
      if (revision !== rulerRevision || !startTile) return;
      if (!result.startOk) {
        clearRuler();
        onNotice(roadReason(strings, result.reason));
        clearPreview();
        return;
      }
      renderRulers(result);
    } catch (error) {
      if (revision !== rulerRevision) return;
      clearRuler();
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  const findRoadLevel = async (tile: TileCoordinate, revision: number) => {
    for (let level = 0; level <= ROAD_MAX_LEVEL; level++) {
      if (level === startLevel) continue;
      const result = await requestRulers(makeRulerCommand(tile, level));
      if (revision !== rulerRevision) return;
      if (result.startOk) {
        onNotice(
          strings.roadStartLevelMismatch.replace("{level}", String(level)),
        );
        return;
      }
      if (result.reason !== "start_level_mismatch") {
        onNotice(roadReason(strings, result.reason));
        return;
      }
    }
    if (revision === rulerRevision)
      onNotice(roadReason(strings, "start_level_mismatch"));
  };
  const startAt = async (tile: TileCoordinate) => {
    if (pending) return;
    pending = true;
    const revision = ++rulerRevision;
    try {
      const command = makeRulerCommand(tile, startLevel);
      const result = await requestRulers(command);
      if (revision !== rulerRevision || !active) return;
      if (!result.startOk) {
        pending = false;
        if (result.reason === "start_level_mismatch") {
          await findRoadLevel(tile, revision);
        } else {
          onNotice(roadReason(strings, result.reason));
        }
        return;
      }
      startTile = tile;
      endLevel = startLevel;
      pending = false;
      renderRulers(result);
      emitSubmenu();
    } catch (error) {
      if (revision === rulerRevision) {
        pending = false;
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    }
  };
  const buildAt = async (tile: TileCoordinate) => {
    if (pending) return;
    if (!startTile) {
      await startAt(tile);
      return;
    }
    const candidate = rulerTiles.get(tileKey(tile));
    if (!candidate) {
      await startAt(tile);
      return;
    }
    if (candidate.class === "blocked") {
      onNotice(roadReason(strings, candidate.reason));
      return;
    }
    const path = roadPathFromTiles(startTile, tile, bounds);
    if (!path) {
      onNotice(strings.roadUnavailable);
      return;
    }
    const builtFrom = startTile;
    const nextLevel = constantHeight ? startLevel : endLevel;
    pending = true;
    try {
      await buildRoad({
        t: "road.build",
        path,
        profile: selectedProfile,
        startLevel,
        endLevel: nextLevel,
        constantHeight,
        join,
      });
      startTile = tile;
      startLevel = nextLevel;
      endLevel = nextLevel;
      pending = false;
      onLevelChange(startLevel);
      emitSubmenu();
      await refreshRulers();
    } catch (error) {
      pending = false;
      onError(error instanceof Error ? error : new Error(String(error)));
      if (startTile === builtFrom) await refreshRulers();
    }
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
    return isWithinBounds(tile, bounds) ? tile : undefined;
  };
  const startAnchorHeight = (tile: TileCoordinate): number => {
    const outline = meshes.tileOutline(tile[0], tile[1]);
    if (outline) {
      return (
        outline.slice(0, -1).reduce((sum, point) => sum + point.y, 0) /
        (outline.length - 1)
      );
    }
    return GAME_CONSTANTS.water.surfaceOffsetMeters;
  };
  const blockedEdit = () => onNotice(strings.roadEditLevelUnavailable);
  const openContextMenu = (tile: TileCoordinate) => {
    ruler.replaceChildren();
    const menu = document.createElement("div");
    menu.className = "road-context-menu";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", strings.roadContextMenu);
    for (const [label, icon] of [
      [strings.roadDelete, "close"],
      [strings.roadDirectionForward, "plus"],
      [strings.roadDirectionReverse, "minus"],
    ] as const) {
      const button = createButton(
        label,
        blockedEdit,
        "road-context-menu__button",
      );
      button.setAttribute("aria-disabled", "true");
      button.title = strings.roadEditLevelUnavailable;
      button.prepend(createIcon(icon));
      menu.append(button);
    }
    menu.dataset.tile = tileKey(tile);
    ruler.append(menu);
  };
  const cancelLongPress = () => {
    if (longPressTimer !== undefined) window.clearTimeout(longPressTimer);
    longPressTimer = undefined;
  };
  const down = (event: PointerEvent) => {
    if (!active || locked || pending || event.button > 0) return;
    pointerId = event.pointerId;
    pointerStart = { x: event.clientX, y: event.clientY };
    longPressHandled = false;
    cancelLongPress();
    longPressTimer = window.setTimeout(() => {
      if (pointerId !== event.pointerId || !pointerStart) return;
      const tile = pickTile(event.clientX, event.clientY);
      if (tile) {
        longPressHandled = true;
        openContextMenu(tile);
      }
    }, GAME_CONSTANTS.camera.touchTapMaxDurationMs);
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId || !pointerStart) return;
    if (
      Math.hypot(
        event.clientX - pointerStart.x,
        event.clientY - pointerStart.y,
      ) > GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      cancelLongPress();
      pointerId = undefined;
      pointerStart = undefined;
    }
  };
  const finish = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cancelLongPress();
    const start = pointerStart;
    pointerId = undefined;
    pointerStart = undefined;
    if (canvas.hasPointerCapture(event.pointerId))
      canvas.releasePointerCapture(event.pointerId);
    if (
      event.type === "pointercancel" ||
      locked ||
      !active ||
      !start ||
      longPressHandled ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    )
      return;
    const tile = pickTile(event.clientX, event.clientY);
    if (tile) void buildAt(tile);
    else onNotice(strings.roadUnavailable);
  };
  const contextMenu = (event: MouseEvent) => {
    if (!active || locked) return;
    const tile = pickTile(event.clientX, event.clientY);
    if (!tile) return;
    event.preventDefault();
    cancelLongPress();
    pointerId = undefined;
    pointerStart = undefined;
    openContextMenu(tile);
  };

  const getSubmenuRows = (): ToolSubmenuRow[] => {
    if (!active) return [];
    if (startTile) {
      const stepEndLevel = (direction: -1 | 1) => {
        const next = endLevel + direction;
        if (next < 0 || next > ROAD_MAX_LEVEL) return;
        endLevel = next;
        emitSubmenu();
        void refreshRulers();
      };
      return [
        {
          id: "road-end-level",
          label: strings.roadEndLevel,
          value: endLevel,
          buttons: [
            {
              id: "road-end-level-decrease",
              label: strings.roadLevelDecrease,
              icon: "minus",
              unavailableReason: constantHeight
                ? strings.roadConstantHeightReason
                : endLevel <= 0
                  ? strings.roadLevelMinimum
                  : undefined,
              onPress: () => stepEndLevel(-1),
            },
            {
              id: "road-end-level-increase",
              label: strings.roadLevelIncrease,
              icon: "plus",
              unavailableReason: constantHeight
                ? strings.roadConstantHeightReason
                : endLevel >= ROAD_MAX_LEVEL
                  ? strings.roadLevelMaximum
                  : undefined,
              onPress: () => stepEndLevel(1),
            },
          ],
        },
        {
          id: "road-cancel-segment",
          label: strings.roadCancelSegment,
          buttons: [
            {
              id: "road-cancel-segment-button",
              label: strings.roadCancelSegment,
              icon: "close",
              onPress: clearPreview,
            },
          ],
        },
      ];
    }

    const stepStartLevel = (direction: -1 | 1) => {
      if (direction < 0 && startLevel === 0) {
        onNotice(strings.roadTunnelsLater);
        return;
      }
      const next = startLevel + direction;
      if (next < 0 || next > ROAD_MAX_LEVEL) return;
      startLevel = next;
      endLevel = next;
      onLevelChange(startLevel);
      emitSubmenu();
    };
    return [
      {
        id: "road-join",
        label: strings.roadJoin,
        buttons: [
          {
            id: "road-join-toggle",
            label: join ? strings.roadJoinDisable : strings.roadJoinEnable,
            icon: join ? "close" : "plus",
            active: join,
            onPress: () => {
              join = !join;
              emitSubmenu();
            },
          },
        ],
      },
      {
        id: "road-constant-height",
        label: strings.roadConstantHeight,
        buttons: [
          {
            id: "road-constant-height-toggle",
            label: constantHeight
              ? strings.roadConstantHeightDisable
              : strings.roadConstantHeightEnable,
            icon: constantHeight ? "close" : "plus",
            active: constantHeight,
            onPress: () => {
              constantHeight = !constantHeight;
              if (constantHeight) endLevel = startLevel;
              emitSubmenu();
            },
          },
        ],
      },
      {
        id: "road-start-level",
        label: strings.roadLevel,
        value: startLevel,
        buttons: [
          {
            id: "road-start-level-decrease",
            label: strings.roadLevelDecrease,
            icon: "minus",
            onPress: () => stepStartLevel(-1),
          },
          {
            id: "road-start-level-increase",
            label: strings.roadLevelIncrease,
            icon: "plus",
            unavailableReason:
              startLevel >= ROAD_MAX_LEVEL
                ? strings.roadLevelMaximum
                : undefined,
            onPress: () => stepStartLevel(1),
          },
        ],
      },
    ];
  };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("contextmenu", contextMenu);

  return {
    isActive: () => active,
    isLocked: () => locked,
    allowSinglePointerPan: () => true,
    activate(profile) {
      if (!Object.hasOwn(ROAD_PROFILES, profile))
        throw new Error(`Unknown road profile: ${profile}`);
      selectedProfile = profile;
      active = true;
      clearPreview();
      emitSubmenu();
    },
    deactivate() {
      active = false;
      cancelLongPress();
      pointerId = undefined;
      pointerStart = undefined;
      clearPreview();
      rulerRevision++;
    },
    clearPreview,
    setLocked(value) {
      locked = value;
      if (locked) clearPreview();
    },
    getSubmenuRows,
    dispose() {
      cancelLongPress();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finish);
      canvas.removeEventListener("pointercancel", finish);
      canvas.removeEventListener("contextmenu", contextMenu);
      clearPreview();
      ruler.remove();
    },
  };
}
