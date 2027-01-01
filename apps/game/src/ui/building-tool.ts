/** createBuildingTool: pointer placement of catalog buildings with a validity-checked ghost. */
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, type SimWorkerCommand } from "@vgdev/shared";
import type { SimulationClient } from "../bridge/simulation-client";
import {
  buildingCatalogEntry,
  type BuildingCatalogEntry,
} from "../render/building-catalog";
import type { BuildingGhost, BuildingLayer } from "../render/building-layer";
import type { PlacedBuildingInstance } from "../streaming/chunk-buildings";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import { createPlacementInfo } from "./placement-info";
import { centredBuildingOrigin } from "./debug-tools";

type Rotation = Extract<SimWorkerCommand, { t: "building.place" }>["rotation"];

export function createBuildingTool(
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: ChunkMeshSet,
  layer: BuildingLayer,
  client: SimulationClient,
  origin: () => readonly [number, number],
  onChange: () => void,
  onFinished: () => void,
  onError: (error: Error) => void,
) {
  const info = createPlacementInfo(canvas, client, layer, onError);
  let entry: BuildingCatalogEntry | undefined;
  let rotation: Rotation = 0;
  let repeat = false;
  let tile: readonly [number, number] = [0, 0];
  let baseHeight = 0;
  let cameraTile: readonly [number, number] = [0, 0];
  let cameraHeight = 0;
  let ghost: BuildingGhost | undefined;
  let valid: boolean | undefined;
  let reason: string | undefined;
  let busy = false;
  let generation = 0;
  let requestVersion = 0;
  let refreshFrame: number | undefined;
  let pointer:
    | {
        id: number;
        x: number;
        y: number;
        tile: readonly [number, number];
        start: readonly [number, number];
      }
    | undefined;

  const instance = (): PlacedBuildingInstance => {
    if (!entry) throw new Error("No building is selected.");
    const [originX, originZ] = centredBuildingOrigin(
      tile,
      entry.size,
      rotation,
    );
    return {
      assetId: entry.assetId,
      width: entry.size[0],
      depth: entry.size[1],
      originX,
      originZ,
      rotation,
      baseHeight,
    };
  };
  const command = (action: "building.preview" | "building.commit") => {
    const current = instance();
    return {
      t: action,
      assetId: current.assetId,
      size: [current.width, current.depth] as const,
      origin: [current.originX, current.originZ] as const,
      rotation,
      terrace: "none" as const,
    };
  };
  const position = () => {
    if (entry && ghost) ghost.setPosition(instance());
  };
  const refresh = () => {
    if (!entry || busy) return;
    info.schedule();
    const version = ++requestVersion;
    const currentGeneration = generation;
    valid = undefined;
    reason = undefined;
    ghost?.setValid(undefined);
    onChange();
    void client
      .requestBuilding(command("building.preview"))
      .then((message) => {
        if (currentGeneration !== generation || version !== requestVersion)
          return;
        if (message.action !== "preview")
          throw new Error("Unexpected building preview response.");
        valid = message.result.valid;
        reason = message.result.valid ? undefined : message.result.reason.code;
        if (message.result.valid) {
          baseHeight = message.result.baseHeight;
          const { assetId, origin, rotation } = command("building.preview");
          info.schedule({ assetId, origin, rotation });
        } else info.reject(message.result.reason.code);
        position();
        ghost?.setValid(valid);
        onChange();
      })
      .catch((error: unknown) => {
        if (currentGeneration !== generation || version !== requestVersion)
          return;
        onError(error instanceof Error ? error : new Error(String(error)));
      });
  };
  const scheduleRefresh = () => {
    if (refreshFrame !== undefined) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = undefined;
      refresh();
    });
  };
  const groundAt = (
    x: number,
    y: number,
  ): { tile: readonly [number, number]; height: number } | undefined => {
    const pick = scene.pick(x, y, (mesh) => meshes.isGround(mesh));
    if (!pick?.hit || !pick.pickedPoint) return undefined;
    const [offsetX, offsetZ] = origin();
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    return {
      tile: [
        Math.floor((pick.pickedPoint.x + offsetX) / meters),
        Math.floor((pick.pickedPoint.z + offsetZ) / meters),
      ],
      height: Math.round(
        pick.pickedPoint.y / GAME_CONSTANTS.terrain.heightStepMeters,
      ),
    };
  };
  const centre = (): { tile: readonly [number, number]; height: number } => {
    const rect = canvas.getBoundingClientRect();
    const ground = groundAt(rect.width / 2, rect.height / 2);
    if (ground) return ground;
    const camera = scene.activeCamera;
    if (!(camera instanceof TargetCamera))
      throw new Error("Building placement requires a target camera.");
    const target = camera.getTarget();
    const [offsetX, offsetZ] = origin();
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    return {
      tile: [
        Math.floor((target.x + offsetX) / meters),
        Math.floor((target.z + offsetZ) / meters),
      ],
      height: Math.round(target.y / GAME_CONSTANTS.terrain.heightStepMeters),
    };
  };
  const followCamera = () => {
    if (!entry || !ghost || pointer || busy) return;
    const next = centre();
    if (
      next.tile[0] === cameraTile[0] &&
      next.tile[1] === cameraTile[1] &&
      next.height === cameraHeight
    )
      return;
    cameraTile = next.tile;
    cameraHeight = next.height;
    tile = next.tile;
    baseHeight = next.height;
    position();
    refresh();
  };
  const confirm = () => {
    if (!entry || !ghost || valid !== true || busy || canvas.inert) return;
    const currentGeneration = generation;
    ++requestVersion;
    info.schedule();
    busy = true;
    onChange();
    void client
      .requestBuilding(command("building.commit"))
      .then((message) => {
        if (currentGeneration !== generation) return;
        if (message.action !== "commit")
          throw new Error("Unexpected building commit response.");
        busy = false;
        if (!message.result.valid) {
          valid = false;
          reason = message.result.reason.code;
          info.reject(message.result.reason.code);
          ghost?.setValid(false);
          onChange();
        } else if (repeat) {
          const next = centre();
          tile = next.tile;
          baseHeight = next.height;
          position();
          refresh();
        } else {
          onFinished();
        }
      })
      .catch((error: unknown) => {
        if (currentGeneration !== generation) return;
        busy = false;
        valid = undefined;
        ghost?.setValid(undefined);
        onChange();
        onError(error instanceof Error ? error : new Error(String(error)));
      });
  };
  const down = (event: PointerEvent) => {
    if (
      !entry ||
      !ghost ||
      canvas.inert ||
      busy ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return;
    if (pointer) {
      event.stopImmediatePropagation();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (!scene.pick(x, y, (mesh) => ghost?.meshes.has(mesh) ?? false)?.hit)
      return;
    const ground = groundAt(x, y);
    if (!ground) return;
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      tile: ground.tile,
      start: tile,
    };
    event.preventDefault();
    event.stopImmediatePropagation();
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (!pointer || event.pointerId !== pointer.id) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const rect = canvas.getBoundingClientRect();
    const ground = groundAt(
      event.clientX - rect.left,
      event.clientY - rect.top,
    );
    if (!ground) return;
    const next = [
      pointer.start[0] + ground.tile[0] - pointer.tile[0],
      pointer.start[1] + ground.tile[1] - pointer.tile[1],
    ] as const;
    if (next[0] === tile[0] && next[1] === tile[1]) return;
    tile = next;
    baseHeight = ground.height;
    position();
    refresh();
  };
  const finish = (event: PointerEvent) => {
    if (!pointer || event.pointerId !== pointer.id) return;
    const previous = pointer;
    pointer = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (canvas.hasPointerCapture(event.pointerId))
      canvas.releasePointerCapture(event.pointerId);
    if (
      event.type === "pointerup" &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <=
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    )
      confirm();
  };
  const setTool = (assetId: string | undefined) => {
    ++generation;
    ++requestVersion;
    if (pointer && canvas.hasPointerCapture(pointer.id))
      canvas.releasePointerCapture(pointer.id);
    pointer = undefined;
    ghost?.dispose();
    ghost = undefined;
    entry = assetId === undefined ? undefined : buildingCatalogEntry(assetId);
    valid = undefined;
    reason = undefined;
    busy = false;
    if (assetId !== undefined && !entry)
      throw new Error(`Unknown building: ${assetId}`);
    info.select(entry);
    if (!entry) return;
    const initial = centre();
    tile = initial.tile;
    baseHeight = initial.height;
    cameraTile = initial.tile;
    cameraHeight = initial.height;
    const currentGeneration = generation;
    const placement = instance();
    void layer
      .createGhost(placement)
      .then((created) => {
        if (currentGeneration !== generation) {
          created.dispose();
          return;
        }
        ghost = created;
        position();
        ghost.setValid(valid);
        onChange();
      })
      .catch((error: unknown) => {
        if (currentGeneration === generation)
          onError(error instanceof Error ? error : new Error(String(error)));
      });
    refresh();
  };
  const beforeRender = scene.onBeforeRenderObservable.add(() => {
    followCamera();
    position();
  });
  const unsubscribeDelta = client.onWorldDelta(scheduleRefresh);
  const unsubscribeChunk = client.onChunkData(() => {
    if (reason === "chunk_not_loaded") scheduleRefresh();
  });
  canvas.addEventListener("pointerdown", down, true);
  canvas.addEventListener("pointermove", move, true);
  canvas.addEventListener("pointerup", finish, true);
  canvas.addEventListener("pointercancel", finish, true);
  return {
    setTool,
    confirm,
    getRotation: () => rotation,
    setRotation(value: number) {
      if (!Number.isInteger(value))
        throw new RangeError("Invalid building rotation.");
      rotation = (((value % 4) + 4) % 4) as Rotation;
      position();
      refresh();
    },
    getRepeat: () => repeat,
    setRepeat(value: boolean) {
      repeat = value;
      onChange();
    },
    isOccupied: () => reason === "footprint_occupied",
    canBuild: () => !!ghost && valid === true && !busy,
    dispose() {
      setTool(undefined);
      info.dispose();
      if (refreshFrame !== undefined) cancelAnimationFrame(refreshFrame);
      unsubscribeDelta();
      unsubscribeChunk();
      scene.onBeforeRenderObservable.remove(beforeRender);
      canvas.removeEventListener("pointerdown", down, true);
      canvas.removeEventListener("pointermove", move, true);
      canvas.removeEventListener("pointerup", finish, true);
      canvas.removeEventListener("pointercancel", finish, true);
    },
  };
}
