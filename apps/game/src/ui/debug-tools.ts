import {
  GAME_CONSTANTS,
  type EdgeOverrideWallType,
  type SimWorkerCommand,
  type WorldBounds,
} from "@vgdev/shared";
import {
  buildingAssetId,
  type ActiveToolId,
  type BuildingToolId,
} from "./tools/registry";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import { buildingCatalogEntry } from "../render/building-catalog";
import { createTrafficBenchPlan } from "../test-scenes/traffic-bench";

type BuildingRotation = Extract<
  SimWorkerCommand,
  { t: "building.place" }
>["rotation"];

type DebugTool =
  | Extract<
      ActiveToolId,
      | "home"
      | "work"
      | "shop"
      | "warehouse"
      | "remove-marker"
      | "wall"
      | "traffic-bench"
    >
  | BuildingToolId;

const wallTypes: readonly EdgeOverrideWallType[] = [
  "auto",
  "retaining_wall",
  "cliff",
  "quay",
];

export function nearestWallEdge(
  worldX: number,
  worldZ: number,
  tile: readonly [number, number],
): "north" | "east" | "south" | "west" {
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const x = worldX / meters - tile[0];
  const z = worldZ / meters - tile[1];
  const edgeDistances = [
    { edge: "west" as const, distance: x },
    { edge: "east" as const, distance: 1 - x },
    { edge: "north" as const, distance: z },
    { edge: "south" as const, distance: 1 - z },
  ];
  return edgeDistances.reduce((nearest, current) =>
    current.distance < nearest.distance ? current : nearest,
  ).edge;
}

/** Origin tile that centres a footprint of `size` (at rotation 0) on `tile`. */
export function centredBuildingOrigin(
  tile: readonly [number, number],
  size: readonly [number, number],
  rotation: number,
): [number, number] {
  const [width, depth] = rotation % 2 === 0 ? size : [size[1], size[0]];
  return [tile[0] - Math.floor(width / 2), tile[1] - Math.floor(depth / 2)];
}

export function createDebugTools(
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: ChunkMeshSet,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  send: (command: SimWorkerCommand) => void,
  onError: (error: Error) => void,
  onUnavailable: () => void,
): {
  setTool(tool: ActiveToolId | null): void;
  getMarkerSize(): number;
  setMarkerSize(size: number): void;
  getWallType(): EdgeOverrideWallType;
  setWallType(type: EdgeOverrideWallType): void;
  getBuildingRotation(): number;
  setBuildingRotation(rotation: number): void;
  getTrafficBenchSize(): number;
  setTrafficBenchSize(size: number): void;
  getTrafficBenchVehicles(): number;
  setTrafficBenchVehicles(vehicles: number): void;
  getTrafficBenchSeed(): number;
  setTrafficBenchSeed(seed: number): void;
  dispose(): void;
} {
  let tool: DebugTool | undefined;
  let markerSize: number = GAME_CONSTANTS.worldFormat.minTripMarkerSize;
  let wallType: EdgeOverrideWallType = "retaining_wall";
  let buildingRotation: BuildingRotation = 0;
  let trafficBenchSize = 128;
  let trafficBenchVehicles = 10000;
  let trafficBenchSeed = 42;
  let trafficBenchStart: readonly [number, number] | undefined;
  let activePointer: number | undefined;
  let start: readonly [number, number] | undefined;

  const run = (command: SimWorkerCommand) => {
    try {
      send(command);
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  const tileAt = (
    event: PointerEvent,
  ):
    | {
        tile: readonly [number, number];
        point: readonly [number, number];
      }
    | undefined => {
    const rect = canvas.getBoundingClientRect();
    const pick = scene.pick(
      event.clientX - rect.left,
      event.clientY - rect.top,
      (mesh) => meshes.isGround(mesh),
    );
    if (!pick?.hit || !pick.pickedPoint) return undefined;
    const [originX, originZ] = origin();
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const x = Math.floor((pick.pickedPoint.x + originX) / meters);
    const z = Math.floor((pick.pickedPoint.z + originZ) / meters);
    if (
      x < bounds.minX ||
      x > bounds.maxX ||
      z < bounds.minZ ||
      z > bounds.maxZ
    )
      return undefined;
    return {
      tile: [x, z],
      point: [pick.pickedPoint.x + originX, pick.pickedPoint.z + originZ],
    };
  };
  const down = (event: PointerEvent) => {
    if (
      !tool ||
      canvas.inert ||
      activePointer !== undefined ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return;
    activePointer = event.pointerId;
    start = [event.clientX, event.clientY];
    canvas.setPointerCapture(event.pointerId);
  };
  const finish = (event: PointerEvent) => {
    if (event.pointerId !== activePointer) return;
    activePointer = undefined;
    const pointerStart = start;
    start = undefined;
    if (canvas.hasPointerCapture(event.pointerId))
      canvas.releasePointerCapture(event.pointerId);
    if (
      event.type === "pointercancel" ||
      canvas.inert ||
      !pointerStart ||
      Math.hypot(
        event.clientX - pointerStart[0],
        event.clientY - pointerStart[1],
      ) > GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    )
      return;
    const selected = tileAt(event);
    if (!selected) {
      onUnavailable();
      return;
    }
    if (tool === "traffic-bench") {
      if (!trafficBenchStart) {
        trafficBenchStart = selected.tile;
        onUnavailable();
        return;
      }
      const first = trafficBenchStart;
      trafficBenchStart = undefined;
      const min: readonly [number, number] = [
        Math.min(first[0], selected.tile[0]),
        Math.min(first[1], selected.tile[1]),
      ];
      const max: readonly [number, number] = [
        Math.max(first[0], selected.tile[0]),
        Math.max(first[1], selected.tile[1]),
      ];
      const width = max[0] - min[0] + 1;
      const height = max[1] - min[1] + 1;
      if (width < 64 || height < 64) {
        onUnavailable();
        return;
      }
      const size = [...GAME_CONSTANTS.traffic.bench.sizeOptions]
        .reverse()
        .find((option) => option <= Math.max(width, height));
      if (!size) {
        onUnavailable();
        return;
      }
      const plan = createTrafficBenchPlan(
        size,
        trafficBenchVehicles,
        trafficBenchSeed,
        true,
      );
      for (const command of plan.commands) run(command);
    } else if (buildingAssetId(tool) !== undefined) {
      const entry = buildingCatalogEntry(buildingAssetId(tool)!);
      if (!entry) return;
      const origin = centredBuildingOrigin(
        selected.tile,
        entry.size,
        buildingRotation,
      );
      const [occupiedX, occupiedZ] =
        buildingRotation % 2 === 0
          ? entry.size
          : [entry.size[1], entry.size[0]];
      // Buildings support only terrace "none", so the debug tool levels the lot first.
      run({
        t: "terrain.edit",
        op: "flatten",
        area: {
          kind: "area",
          min: origin,
          max: [origin[0] + occupiedX - 1, origin[1] + occupiedZ - 1],
        },
        amount: GAME_CONSTANTS.terrain.maxCornerHeightDifferenceSteps,
        sharp: false,
      });
      run({
        t: "building.place",
        assetId: entry.assetId,
        size: [entry.size[0], entry.size[1]],
        origin,
        rotation: buildingRotation,
        terrace: "none",
      });
    } else if (tool === "remove-marker") {
      run({ t: "debug.marker.remove", tile: selected.tile });
    } else if (tool === "wall") {
      run({
        t: "edge.override",
        tile: selected.tile,
        edge: nearestWallEdge(
          selected.point[0],
          selected.point[1],
          selected.tile,
        ),
        wallType,
      });
    } else {
      if (!tool || buildingAssetId(tool) !== undefined) return;
      const kind =
        tool === "warehouse" ? "depot" : (tool as "home" | "work" | "shop");
      run({
        t: "debug.marker.place",
        tile: selected.tile,
        kind,
        size: markerSize,
      });
    }
  };
  const cancel = () => {
    activePointer = undefined;
    start = undefined;
    trafficBenchStart = undefined;
  };
  const setTool = (nextTool: ActiveToolId | null) => {
    tool = isDebugTool(nextTool) ? nextTool : undefined;
    cancel();
  };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);

  return {
    setTool,
    getMarkerSize: () => markerSize,
    setMarkerSize(size) {
      if (
        !Number.isSafeInteger(size) ||
        size < GAME_CONSTANTS.worldFormat.minTripMarkerSize ||
        size > GAME_CONSTANTS.worldFormat.maxTripMarkerSize
      )
        throw new RangeError(`Unsupported trip marker size: ${size}`);
      markerSize = size;
    },
    getWallType: () => wallType,
    setWallType(type) {
      if (!wallTypes.includes(type))
        throw new RangeError(`Unsupported wall type: ${type}`);
      wallType = type;
    },
    getBuildingRotation: () => buildingRotation,
    setBuildingRotation(rotation) {
      if (!Number.isInteger(rotation))
        throw new RangeError(`Unsupported building rotation: ${rotation}`);
      buildingRotation = (((rotation % 4) + 4) % 4) as BuildingRotation;
    },
    getTrafficBenchSize: () => trafficBenchSize,
    setTrafficBenchSize(size) {
      if (
        !(GAME_CONSTANTS.traffic.bench.sizeOptions as readonly number[]).includes(size)
      ) {
        throw new RangeError(`Unsupported traffic bench size: ${size}`);
      }
      trafficBenchSize = size;
    },
    getTrafficBenchVehicles: () => trafficBenchVehicles,
    setTrafficBenchVehicles(vehicles) {
      if (!Number.isSafeInteger(vehicles) || vehicles < 1)
        throw new RangeError(`Unsupported traffic bench vehicle target: ${vehicles}`);
      trafficBenchVehicles = vehicles;
    },
    getTrafficBenchSeed: () => trafficBenchSeed,
    setTrafficBenchSeed(seed) {
      if (!Number.isSafeInteger(seed) || seed < 0)
        throw new RangeError(`Unsupported traffic bench seed: ${seed}`);
      trafficBenchSeed = seed;
    },
    dispose() {
      cancel();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointerup", finish);
      canvas.removeEventListener("pointercancel", finish);
    },
  };
}

function isDebugTool(tool: ActiveToolId | null): tool is DebugTool {
  return (
    tool === "home" ||
    tool === "work" ||
    tool === "shop" ||
    tool === "warehouse" ||
    tool === "remove-marker" ||
    tool === "wall" ||
    tool === "traffic-bench" ||
    buildingAssetId(tool) !== undefined
  );
}

export function nextWallType(
  current: EdgeOverrideWallType,
  direction: -1 | 1,
): EdgeOverrideWallType {
  const index = wallTypes.indexOf(current);
  return wallTypes[(index + direction + wallTypes.length) % wallTypes.length]!;
}
