/** Preview scenes showing road catalog pieces and paths with lane lines and labels. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  ROAD_CATALOG,
  mirrorRoadPiece,
  rotateRoadPiece,
} from "@vgdev/shared";
import type { RoadPiece, RoadPoint } from "@vgdev/shared";
import type { RoadPathPreviewExample } from "../test-scenes/road-previews";

interface PreviewLayout {
  widthMeters: number;
  heightMeters: number;
}

interface PreviewRoad {
  id: string;
  x: number;
  z: number;
  rotMirror: number;
  flags: number;
}

function previewRoad(value: unknown): PreviewRoad {
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("x" in value) ||
    typeof value.x !== "number" ||
    !Number.isInteger(value.x) ||
    !("z" in value) ||
    typeof value.z !== "number" ||
    !Number.isInteger(value.z) ||
    !("rotMirror" in value) ||
    typeof value.rotMirror !== "number" ||
    !Number.isInteger(value.rotMirror) ||
    !("flags" in value) ||
    typeof value.flags !== "number" ||
    !Number.isInteger(value.flags)
  ) {
    throw new Error("Road preview contains an invalid piece.");
  }
  return {
    id: value.id,
    x: value.x,
    z: value.z,
    rotMirror: value.rotMirror,
    flags: value.flags,
  };
}

const catalogById = new Map(ROAD_CATALOG.map((piece) => [piece.id, piece]));

export function resolveRoadPreviewPiece(value: unknown) {
  const road = previewRoad(value);
  const original = catalogById.get(road.id);
  if (!original) throw new Error(`Unknown preview road piece: ${road.id}`);
  const mirrored = (road.rotMirror & (1 << 2)) !== 0;
  const piece = rotateRoadPiece(
    mirrored ? mirrorRoadPiece(original) : original,
    road.rotMirror & 3,
  );
  return { road, piece };
}

function sampleLane(lane: RoadPiece["lanes"][number]): RoadPoint[] {
  const first = lane.segments[0];
  if (!first) throw new Error("Road lane has no segments.");
  return [first.start, ...lane.segments.map((segment) => segment.end)];
}

function worldPoint(
  point: RoadPoint,
  originX: number,
  originZ: number,
): Vector3 {
  return new Vector3(
    originX + point.x * GAME_CONSTANTS.grid.metersPerPixel,
    GAME_CONSTANTS.debug.roadCatalogPreviewLaneHeightMeters,
    originZ - point.z * GAME_CONSTANTS.grid.metersPerPixel,
  );
}

function createLabel(
  scene: Scene,
  text: string,
  width: number,
  x: number,
  z: number,
  height: number = GAME_CONSTANTS.debug.roadCatalogPreviewLabelHeightMeters,
) {
  const texture = new DynamicTexture(
    `road-label-${text}`,
    { width: 512, height: 64 },
    scene,
    true,
  );
  texture.hasAlpha = true;
  const context = texture.getContext();
  context.clearRect(0, 0, 512, 64);
  context.fillStyle = "#182522";
  context.font = `bold ${GAME_CONSTANTS.debug.roadCatalogPreviewLabelFontPixels}px monospace`;
  context.fillText(text, 8, 42, 496);
  texture.update(false);

  const material = new StandardMaterial(`road-label-material-${text}`, scene);
  material.emissiveTexture = texture;
  material.opacityTexture = texture;
  material.disableLighting = true;
  material.backFaceCulling = false;
  const label = MeshBuilder.CreatePlane(
    `road-label-${text}-plane`,
    { width, height },
    scene,
  );
  label.position.set(
    x,
    GAME_CONSTANTS.debug.roadCatalogPreviewLabelOffsetMeters,
    z,
  );
  label.rotation.x = -Math.PI / 2;
  label.material = material;
  label.isPickable = false;
}

function laneColor(type: RoadPiece["lanes"][number]["type"]): Color3 {
  switch (type) {
    case "aux":
      return Color3.FromHexString("#f1a340");
    case "sidewalk":
      return Color3.FromHexString("#77b7c5");
    case "stop":
      return Color3.FromHexString("#a6d96a");
    case "drive":
      return Color3.FromHexString("#fff2b0");
  }
}

function addLane(
  scene: Scene,
  piece: RoadPiece,
  lane: RoadPiece["lanes"][number],
  originX: number,
  originZ: number,
  reversed = false,
): void {
  const points = sampleLane(lane);
  if (reversed) points.reverse();
  const worldPoints = points.map((point) =>
    worldPoint(point, originX, originZ),
  );
  const laneLine = MeshBuilder.CreateLines(
    `road-${piece.id}-${lane.id}`,
    { points: worldPoints },
    scene,
  );
  laneLine.color = laneColor(lane.type);
  const end = worldPoints.at(-1);
  const previous = worldPoints.at(-2);
  if (!end || !previous) return;
  const dx = end.x - previous.x;
  const dz = end.z - previous.z;
  const length = Math.hypot(dx, dz);
  if (length === 0) return;
  const unitX = dx / length;
  const unitZ = dz / length;
  const arrowLength = GAME_CONSTANTS.debug.roadCatalogPreviewArrowLengthMeters;
  const halfWidth = GAME_CONSTANTS.debug.roadCatalogPreviewArrowWidthMeters / 2;
  const baseX = end.x - unitX * arrowLength;
  const baseZ = end.z - unitZ * arrowLength;
  const sideX = -unitZ * halfWidth;
  const sideZ = unitX * halfWidth;
  const arrowLine = MeshBuilder.CreateLines(
    `road-${piece.id}-${lane.id}-arrow`,
    {
      points: [
        new Vector3(baseX + sideX, end.y, baseZ + sideZ),
        end,
        new Vector3(baseX - sideX, end.y, baseZ - sideZ),
      ],
    },
    scene,
  );
  arrowLine.color = laneColor(lane.type);
}

export function roadPreviewSurface(
  piece: RoadPiece,
  pieceX: number,
  pieceZ: number,
) {
  const tileMeters = GAME_CONSTANTS.grid.metersPerTile;
  const triangles =
    piece.footprint.triangles ??
    piece.footprint.mask.flatMap(([x, z]) =>
      (["n", "e", "s", "w"] as const).map((side) => [x, z, side] as const),
    );
  const positions: number[] = [];
  const indices: number[] = [];
  for (const [tileX, tileZ, side] of triangles) {
    const left = pieceX + tileX * tileMeters;
    const right = left + tileMeters;
    const north = pieceZ - tileZ * tileMeters;
    const south = north - tileMeters;
    const centerX = (left + right) / 2;
    const centerZ = (north + south) / 2;
    const corners = {
      nw: [left, north],
      ne: [right, north],
      se: [right, south],
      sw: [left, south],
      center: [centerX, centerZ],
    } as const;
    const vertices = {
      n: [corners.nw, corners.ne, corners.center],
      e: [corners.ne, corners.se, corners.center],
      s: [corners.se, corners.sw, corners.center],
      w: [corners.sw, corners.nw, corners.center],
    }[side];
    const firstIndex = positions.length / 3;
    for (const [x, z] of vertices) {
      positions.push(
        x,
        GAME_CONSTANTS.debug.roadCatalogPreviewSurfaceHeightMeters,
        z,
      );
    }
    indices.push(firstIndex, firstIndex + 1, firstIndex + 2);
  }
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  return { positions, indices, normals };
}

function addRoadPiece(
  scene: Scene,
  piece: RoadPiece,
  pieceX: number,
  pieceZ: number,
  roadMaterial: StandardMaterial,
  reversed = false,
): void {
  const { positions, indices, normals } = roadPreviewSurface(
    piece,
    pieceX,
    pieceZ,
  );
  const surface = new Mesh(`road-${piece.id}-surface`, scene);
  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.indices = indices;
  vertexData.normals = normals;
  vertexData.applyToMesh(surface);
  surface.material = roadMaterial;
  surface.isPickable = false;
  for (const lane of piece.lanes) {
    addLane(scene, piece, lane, pieceX, pieceZ, reversed);
  }
}

function createRoadMaterial(scene: Scene): StandardMaterial {
  const roadMaterial = new StandardMaterial("road-catalog-surface", scene);
  roadMaterial.diffuseColor = Color3.FromHexString("#394441");
  roadMaterial.emissiveColor = Color3.FromHexString("#394441");
  roadMaterial.disableLighting = true;
  roadMaterial.backFaceCulling = false;
  return roadMaterial;
}

export function createRoadCatalogPreview(scene: Scene): PreviewLayout {
  const tileMeters = GAME_CONSTANTS.grid.metersPerTile;
  const padding = GAME_CONSTANTS.debug.roadCatalogPaddingTiles;
  const columns = Math.ceil(Math.sqrt(ROAD_CATALOG.length));
  const rows = Math.ceil(ROAD_CATALOG.length / columns);
  const maxWidth = Math.max(
    ...ROAD_CATALOG.map((piece) => piece.footprint.widthTiles),
  );
  const maxHeight = Math.max(
    ...ROAD_CATALOG.map((piece) => piece.footprint.heightTiles),
  );
  const cellWidthTiles = maxWidth + padding;
  const cellHeightTiles = maxHeight + padding;
  const widthMeters = columns * cellWidthTiles * tileMeters;
  const heightMeters = rows * cellHeightTiles * tileMeters;
  const originX = -widthMeters / 2;
  const originZ = heightMeters / 2;

  const roadMaterial = createRoadMaterial(scene);

  ROAD_CATALOG.forEach((piece, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const cellX = originX + column * cellWidthTiles * tileMeters;
    const cellZ = originZ - row * cellHeightTiles * tileMeters;
    const pieceX = cellX + (padding * tileMeters) / 2;
    const pieceZ = cellZ - (padding * tileMeters) / 2;
    addRoadPiece(scene, piece, pieceX, pieceZ, roadMaterial);
    createLabel(
      scene,
      piece.id.replace("core:", ""),
      cellWidthTiles * tileMeters,
      cellX + (cellWidthTiles * tileMeters) / 2,
      cellZ - (padding * tileMeters) / 2,
    );
  });

  return { widthMeters, heightMeters };
}

export function createRoadPathPreview(
  scene: Scene,
  examples: readonly RoadPathPreviewExample[],
  columns: number,
): PreviewLayout {
  const tileMeters = GAME_CONSTANTS.grid.metersPerTile;
  const padding = GAME_CONSTANTS.debug.roadCatalogPaddingTiles;
  const prepared = examples.map(({ label, result }) => {
    if (result.status === "red" || result.pieces.length === 0) {
      throw new Error(
        `Road preview ${label} failed: ${JSON.stringify(result)}`,
      );
    }
    const roads = result.pieces.map(resolveRoadPreviewPiece);
    const tiles = roads.flatMap(({ road, piece }) =>
      piece.footprint.mask.map(([dx, dz]) => [road.x + dx, road.z - dz]),
    );
    const minX = Math.min(...tiles.map(([x]) => x));
    const maxX = Math.max(...tiles.map(([x]) => x));
    const minZ = Math.min(...tiles.map(([, z]) => z));
    const maxZ = Math.max(...tiles.map(([, z]) => z));
    return { label, roads, minX, maxX, minZ, maxZ };
  });
  const cellWidthTiles =
    Math.max(...prepared.map((entry) => entry.maxX - entry.minX + 1)) +
    2 * padding;
  const cellHeightTiles =
    Math.max(...prepared.map((entry) => entry.maxZ - entry.minZ + 1)) +
    4 * padding;
  const widthMeters = columns * cellWidthTiles * tileMeters;
  const heightMeters =
    Math.ceil(prepared.length / columns) * cellHeightTiles * tileMeters;
  const roadMaterial = createRoadMaterial(scene);
  prepared.forEach((entry, index) => {
    const cellX =
      -widthMeters / 2 + (index % columns) * cellWidthTiles * tileMeters;
    const cellZ =
      heightMeters / 2 -
      Math.floor(index / columns) * cellHeightTiles * tileMeters;
    for (const { road, piece } of entry.roads) {
      addRoadPiece(
        scene,
        piece,
        cellX + (padding + road.x - entry.minX) * tileMeters,
        cellZ - (3 * padding + entry.maxZ - road.z) * tileMeters,
        roadMaterial,
        (road.flags & (1 << 2)) !== 0,
      );
    }
    createLabel(
      scene,
      entry.label,
      cellWidthTiles * tileMeters,
      cellX + (cellWidthTiles * tileMeters) / 2,
      cellZ - padding * tileMeters,
      2 * padding * tileMeters,
    );
  });
  return { widthMeters, heightMeters };
}
