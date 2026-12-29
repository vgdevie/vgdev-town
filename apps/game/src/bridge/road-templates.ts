/** Loads built-in road templates and expands them into rotated, positioned road pieces. */
import {
  GAME_CONSTANTS,
  type TileCoordinate,
} from "@vgdev/shared/worker-runtime";

export interface BuiltInRoadTemplatePiece {
  id: string;
  position: TileCoordinate;
  rotation: number;
  relativeHeightSteps: number;
  flags: number;
}

export interface BuiltInRoadTemplate {
  schemaVersion: number;
  id: "diamond" | "cloverleaf";
  name: string;
  anchor: TileCoordinate;
  requiredTerrain: { kind: "flat_dry" };
  attachmentPoints: readonly {
    position: TileCoordinate;
    side: "north" | "east" | "south" | "west";
  }[];
  pieces: readonly BuiltInRoadTemplatePiece[];
}

export interface PlacedRoadTemplatePiece {
  id: string;
  x: number;
  z: number;
  rotMirror: number;
  baseHeight: number;
  flags: number;
  regionalId: number;
  overridesIndex: number;
}

const modules = import.meta.glob<BuiltInRoadTemplate>(
  "../../../../assets/roads/templates/*.json",
  { eager: true, import: "default" },
);

export const BUILT_IN_ROAD_TEMPLATES: readonly BuiltInRoadTemplate[] =
  Object.values(modules).sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );

export function getBuiltInRoadTemplate(
  id: string,
): BuiltInRoadTemplate | undefined {
  return BUILT_IN_ROAD_TEMPLATES.find((template) => template.id === id);
}

export function expandRoadTemplate(
  template: BuiltInRoadTemplate,
  origin: TileCoordinate,
  rotation: 0 | 90 | 180 | 270,
): PlacedRoadTemplatePiece[] {
  const turns = rotation / 90;
  const [anchorX, anchorZ] = template.anchor;
  return template.pieces.map((piece) => {
    let x = piece.position[0] - anchorX;
    let z = piece.position[1] - anchorZ;
    for (let turn = 0; turn < turns; turn += 1) {
      [x, z] = [z, -x];
    }
    return {
      id: piece.id,
      x: origin[0] + x,
      z: origin[1] + z,
      rotMirror: (piece.rotation + turns) % 4,
      baseHeight: piece.relativeHeightSteps,
      flags: piece.flags,
      regionalId: 0,
      overridesIndex: GAME_CONSTANTS.worldFormat.noRoadOverridesIndex,
    };
  });
}
