/** Scene `building_construction`: two houses and a tower at a fixed construction moment. */
// spec: 16#стройка
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { PlacedBuildingInstance } from "../streaming/chunk-buildings";
import { BuildingLayer } from "./building-layer";
import { createSurfaceGrainTexture } from "./surface-grain";
import { TerrainShadows } from "./terrain-shadows";

const house = (originX: number): PlacedBuildingInstance => ({
  assetId: "core:building/01_quince",
  originX,
  originZ: 2,
  width: 1,
  depth: 1,
  rotation: 0,
  baseHeight: 0,
});

const tower: PlacedBuildingInstance = {
  assetId: "core:building/residential_12_r10_1x1",
  originX: 6,
  originZ: 2,
  width: 1,
  depth: 1,
  rotation: 0,
  baseHeight: 0,
};

/** The second house starts this share of the duration after the other two. */
const secondStart = 0.3;

/**
 * `time` counts construction durations from the first start: 0.5 is halfway for
 * the first house and the tower, 2 is long after every lot is landscaped.
 */
export function createBuildingConstructionPreview(
  scene: Scene,
  time: number,
  onError: (error: Error) => void,
) {
  const tile = GAME_CONSTANTS.grid.metersPerTile;
  const shadows = new TerrainShadows(
    scene,
    GAME_CONSTANTS.graphics.shadowMapSize,
  );
  shadows.setEnabled(true);
  const sky = new HemisphericLight("construction-sky", Vector3.Up(), scene);
  sky.intensity = 0.6;
  sky.excludeWithLayerMask = 0x10000000;
  const ground = CreateGround(
    "construction-ground",
    { width: 24 * tile, height: 16 * tile },
    scene,
  );
  ground.position.set(5 * tile, 0, 3 * tile);
  const material = new StandardMaterial("construction-ground-material", scene);
  const grain = createSurfaceGrainTexture(scene, "grass");
  grain.uScale = 24;
  grain.vScale = 16;
  material.diffuseTexture = grain;
  material.diffuseColor = Color3.FromHexString("#7d9266");
  material.specularColor.setAll(0);
  ground.material = material;
  ground.receiveShadows = true;
  const layer = new BuildingLayer(
    scene,
    1,
    onError,
    () => {},
    undefined,
    shadows,
  );
  const { durationMs } = GAME_CONSTANTS.buildingConstruction;
  let now = 0;
  layer.setConstructionClock(() => now);
  layer.construct([house(1), tower]);
  now = secondStart * durationMs;
  layer.construct([house(3)]);
  now = time * durationMs;
  layer.setChunk(0, 0, [house(1), house(3), tower]);
  return {
    layer,
    shadows,
    target: new Vector3(4 * tile, 1.4 * tile, 2.5 * tile),
    viewHeightMeters: 70,
  };
}
