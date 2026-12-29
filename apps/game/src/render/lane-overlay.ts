/** LaneOverlay: debug lines for the lane graph, colored by congestion. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

interface Point {
  x: number;
  y: number;
  z: number;
}

export interface CongestionSegment {
  id: string;
  speedRatio: number;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Lane graph contains an invalid object.");
  }
  return value as Record<string, unknown>;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value))
    throw new Error("Lane graph contains an invalid array.");
  return value;
}

function point(value: unknown): Point {
  const { x, y, z } = object(value);
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof z !== "number" ||
    !Number.isFinite(z)
  )
    throw new Error("Lane graph contains an invalid point.");
  return { x, y, z };
}

function congestionColor(speedRatio: number): string {
  if (speedRatio >= GAME_CONSTANTS.traffic.congestionSpeedRatioFast)
    return "#4daf4a";
  if (speedRatio >= GAME_CONSTANTS.traffic.congestionSpeedRatioModerate)
    return "#fee08b";
  return "#d73027";
}

export class LaneOverlay {
  private readonly meshes: LinesMesh[] = [];
  private originX = 0;
  private originZ = 0;
  private builtOriginX = 0;
  private builtOriginZ = 0;

  constructor(private readonly scene: Scene) {}

  setOrigin(x: number, z: number): void {
    this.originX = x;
    this.originZ = z;
    for (const mesh of this.meshes) {
      mesh.position.set(this.builtOriginX - x, 0, this.builtOriginZ - z);
    }
  }

  update(
    buffers: readonly ArrayBuffer[],
    congestion?: readonly CongestionSegment[],
    routeLaneIds: readonly string[] = [],
    showLanes = true,
  ): void {
    this.dispose();
    if (buffers.length === 0) return;
    if (buffers.length !== 1)
      throw new Error("Lane overlay expects one graph buffer.");
    const data: unknown = JSON.parse(new TextDecoder().decode(buffers[0]));
    const graph = object(data);
    const lanes = array(graph.lanes).map((value) => {
      const lane = object(value);
      if (
        typeof lane.id !== "string" ||
        (lane.laneType !== "drive" && lane.laneType !== "aux")
      )
        throw new Error("Lane graph contains an invalid lane.");
      const points = array(lane.points).map(point);
      if (points.length < 2)
        throw new Error("Lane graph contains an empty lane.");
      return { id: lane.id, type: lane.laneType, points };
    });
    const segmentByLane = new Map<string, string>();
    for (const value of graph.segments === undefined
      ? []
      : array(graph.segments)) {
      const segment = object(value);
      if (typeof segment.id !== "string")
        throw new Error("Lane graph contains an invalid segment.");
      for (const laneId of array(segment.laneIds)) {
        if (typeof laneId !== "string")
          throw new Error("Lane segment contains an invalid lane id.");
        segmentByLane.set(laneId, segment.id);
      }
    }
    const congestionBySegment = new Map<string, number>();
    for (const segment of congestion ?? []) {
      if (
        typeof segment.id !== "string" ||
        typeof segment.speedRatio !== "number" ||
        !Number.isFinite(segment.speedRatio) ||
        segment.speedRatio < 0 ||
        segment.speedRatio > 1
      )
        throw new Error("Congestion data contains an invalid segment.");
      congestionBySegment.set(segment.id, segment.speedRatio);
    }
    const route = new Set(routeLaneIds);
    const byId = new Map(lanes.map((lane) => [lane.id, lane]));
    const groups = new Map<string, Vector3[][]>();
    this.builtOriginX = this.originX;
    this.builtOriginZ = this.originZ;
    const vector = (point: Point) =>
      new Vector3(
        point.x - this.originX,
        point.y + GAME_CONSTANTS.debug.roadCatalogPreviewLaneHeightMeters,
        point.z - this.originZ,
      );
    const add = (color: string, points: Vector3[]) => {
      const lines = groups.get(color) ?? [];
      lines.push(points);
      groups.set(color, lines);
    };
    for (const lane of lanes) {
      const segmentId = segmentByLane.get(lane.id);
      const speedRatio =
        segmentId === undefined
          ? undefined
          : congestionBySegment.get(segmentId);
      if (!showLanes && speedRatio === undefined && !route.has(lane.id))
        continue;
      const color = route.has(lane.id)
        ? "#00d5ff"
        : speedRatio === undefined
          ? lane.type === "aux"
            ? "#f1a340"
            : "#fff2b0"
          : congestionColor(speedRatio);
      const points = lane.points.map(vector);
      add(color, points);
      if (!showLanes && speedRatio === undefined) continue;
      const end = points[points.length - 1];
      const previous = points[points.length - 2];
      const direction = end.subtract(previous);
      const length = Math.hypot(direction.x, direction.z);
      if (length === 0) continue;
      const dx = direction.x / length;
      const dz = direction.z / length;
      const arrowLength =
        GAME_CONSTANTS.debug.roadCatalogPreviewArrowLengthMeters;
      const halfWidth =
        GAME_CONSTANTS.debug.roadCatalogPreviewArrowWidthMeters / 2;
      add(color, [
        new Vector3(
          end.x - dx * arrowLength - dz * halfWidth,
          end.y,
          end.z - dz * arrowLength + dx * halfWidth,
        ),
        end,
        new Vector3(
          end.x - dx * arrowLength + dz * halfWidth,
          end.y,
          end.z - dz * arrowLength - dx * halfWidth,
        ),
      ]);
    }
    for (const value of showLanes ? array(graph.connections) : []) {
      const connection = object(value);
      if (
        typeof connection.fromLane !== "string" ||
        typeof connection.toLane !== "string"
      )
        throw new Error("Lane graph contains an invalid connection.");
      const from = byId.get(connection.fromLane);
      const to = byId.get(connection.toLane);
      if (!from || !to)
        throw new Error("Lane connection references a missing lane.");
      const change = connection.kind === "lane_change";
      const fromPoint = change
        ? from.points[Math.floor(from.points.length / 2)]
        : from.points[from.points.length - 1];
      const toPoint = change
        ? to.points[Math.floor(to.points.length / 2)]
        : to.points[0];
      add(change ? "#77b7c5" : "#a6d96a", [vector(fromPoint), vector(toPoint)]);
    }
    for (const value of showLanes ? array(graph.conflicts) : []) {
      const center = vector(point(object(value).point));
      const radius = GAME_CONSTANTS.debug.roadCatalogPreviewArrowWidthMeters;
      add("#f46d43", [
        center.add(new Vector3(-radius, 0, -radius)),
        center.add(new Vector3(radius, 0, radius)),
      ]);
      add("#f46d43", [
        center.add(new Vector3(-radius, 0, radius)),
        center.add(new Vector3(radius, 0, -radius)),
      ]);
    }
    for (const [color, lines] of groups) {
      const mesh = MeshBuilder.CreateLineSystem(
        `lane-overlay-${color}`,
        { lines },
        this.scene,
      );
      mesh.color = Color3.FromHexString(color);
      mesh.isPickable = false;
      this.meshes.push(mesh);
    }
  }

  dispose(): void {
    for (const mesh of this.meshes) mesh.dispose();
    this.meshes.length = 0;
  }
}
