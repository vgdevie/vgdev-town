import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, ROAD_CATALOG } from "@vgdev/shared";
import type { RoadCurveSegment, RoadPiece, RoadPoint } from "@vgdev/shared";

interface PreviewLayout {
  widthMeters: number;
  heightMeters: number;
}

function segmentPoint(segment: RoadCurveSegment, t: number): RoadPoint {
  if (segment.type === "line") {
    return {
      x: segment.start.x + (segment.end.x - segment.start.x) * t,
      z: segment.start.z + (segment.end.z - segment.start.z) * t,
    };
  }
  if (segment.type === "arc") {
    const angle = segment.startAngleRadians! + segment.sweepRadians! * t;
    return {
      x: segment.center!.x + segment.radius! * Math.cos(angle),
      z: segment.center!.z + segment.radius! * Math.sin(angle),
    };
  }
  const u = 1 - t;
  return {
    x:
      u ** 3 * segment.start.x +
      3 * u ** 2 * t * segment.control1!.x +
      3 * u * t ** 2 * segment.control2!.x +
      t ** 3 * segment.end.x,
    z:
      u ** 3 * segment.start.z +
      3 * u ** 2 * t * segment.control1!.z +
      3 * u * t ** 2 * segment.control2!.z +
      t ** 3 * segment.end.z,
  };
}

function sampleLane(lane: RoadPiece["lanes"][number]): RoadPoint[] {
  const points: RoadPoint[] = [];
  for (const segment of lane.segments) {
    for (
      let step = points.length === 0 ? 0 : 1;
      step <= GAME_CONSTANTS.debug.roadCatalogPreviewCurveSegments;
      step += 1
    ) {
      points.push(
        segmentPoint(
          segment,
          step / GAME_CONSTANTS.debug.roadCatalogPreviewCurveSegments,
        ),
      );
    }
  }
  return points;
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
  material.disableLighting = true;
  material.backFaceCulling = false;
  const label = MeshBuilder.CreatePlane(
    `road-label-${text}-plane`,
    { width, height: GAME_CONSTANTS.debug.roadCatalogPreviewLabelHeightMeters },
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
): void {
  const points = sampleLane(lane);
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

  const roadMaterial = new StandardMaterial("road-catalog-surface", scene);
  roadMaterial.diffuseColor = Color3.FromHexString("#394441");
  roadMaterial.emissiveColor = Color3.FromHexString("#394441");
  roadMaterial.disableLighting = true;

  ROAD_CATALOG.forEach((piece, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const cellX = originX + column * cellWidthTiles * tileMeters;
    const cellZ = originZ - row * cellHeightTiles * tileMeters;
    const pieceX = cellX + (padding * tileMeters) / 2;
    const pieceZ = cellZ - (padding * tileMeters) / 2;
    for (const [tileX, tileZ] of piece.footprint.mask) {
      const tile = MeshBuilder.CreateGround(
        `road-${piece.id}-tile-${tileX}-${tileZ}`,
        { width: tileMeters, height: tileMeters },
        scene,
      );
      tile.position.set(
        pieceX + (tileX + 0.5) * tileMeters,
        GAME_CONSTANTS.debug.roadCatalogPreviewSurfaceHeightMeters,
        pieceZ - (tileZ + 0.5) * tileMeters,
      );
      tile.material = roadMaterial;
      tile.isPickable = false;
    }
    for (const lane of piece.lanes) {
      addLane(scene, piece, lane, pieceX, pieceZ);
    }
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
