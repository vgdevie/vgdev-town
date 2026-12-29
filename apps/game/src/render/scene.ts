/** createGameScene: base scene with fog clear color and a tile grid ground plane. */
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

export interface GameScene {
  scene: Scene;
  ground: Mesh;
  gridTexture: Texture;
}

export function createGameScene(
  engine: AbstractEngine,
  tileCount: number = GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge,
): GameScene {
  const scene = new Scene(engine);
  scene.clearColor = Color4.FromColor3(
    Color3.FromInts(...GAME_CONSTANTS.graphics.fogColorRgb),
  );

  const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const gridTexture = new DynamicTexture(
    "tile-grid",
    { width: tilePixels, height: tilePixels },
    scene,
    true,
    Texture.NEAREST_LINEAR_MIPLINEAR,
  );
  const context = gridTexture.getContext();
  context.fillStyle = "#82938e";
  context.fillRect(0, 0, tilePixels, tilePixels);
  context.fillStyle = "#4e625e";
  const lineWidth = GAME_CONSTANTS.debug.testTileGridLineWidthPixels;
  context.fillRect(0, 0, tilePixels, lineWidth);
  context.fillRect(0, 0, lineWidth, tilePixels);
  context.fillRect(0, tilePixels - lineWidth, tilePixels, lineWidth);
  context.fillRect(tilePixels - lineWidth, 0, lineWidth, tilePixels);
  gridTexture.update(false);
  gridTexture.wrapU = Texture.WRAP_ADDRESSMODE;
  gridTexture.wrapV = Texture.WRAP_ADDRESSMODE;
  gridTexture.uScale = tileCount;
  gridTexture.vScale = tileCount;

  const material = new StandardMaterial("tile-grid-material", scene);
  material.emissiveTexture = gridTexture;
  material.disableLighting = true;

  const ground = MeshBuilder.CreateGround(
    "tile-grid-plane",
    {
      width: GAME_CONSTANTS.grid.metersPerTile * tileCount,
      height: GAME_CONSTANTS.grid.metersPerTile * tileCount,
      subdivisions: tileCount,
    },
    scene,
  );
  ground.material = material;
  ground.isPickable = true;

  return { scene, ground, gridTexture };
}
