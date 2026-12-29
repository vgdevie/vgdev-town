/** Procedural tree foliage texture and world-density UVs for crown and trunk vertices. */
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

// Clusters of offset leaf highlights and gaps, not independent speckle per texel.
const rows = [
  "2221222332211222",
  "2101223443220122",
  "0012223432210122",
  "1122332322221233",
  "2223443221122334",
  "2234432210123343",
  "2334322100122332",
  "2433222111222122",
  "3322212222332101",
  "2222101223443210",
  "2211001234432211",
  "2311122334322232",
  "3442223322222343",
  "3432233222112344",
  "3322222221012233",
  "2221122220122222",
];
const tones = [152, 187, 220, 244, 255];
const neutral = tones[2];
const size = rows.length;
const tileMeters = size * GAME_CONSTANTS.grid.metersPerPixel;
const neutralUv = 0.5 / size;

/** Repeated luminance pattern, multiplied by the tree's existing vertex and instance colors. */
export function createTreeFoliageTexture(scene: Scene): RawTexture {
  const pixels = new Uint8Array(size * size * 4);
  for (const [y, row] of rows.entries()) {
    if (row.length !== size) throw new Error("Invalid foliage mask width.");
    for (let x = 0; x < size; x++) {
      const tone = tones[Number(row[x])];
      if (tone === undefined) throw new Error("Invalid foliage mask tone.");
      pixels.set([tone, tone, tone, 255], (y * size + x) * 4);
    }
  }
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    size,
    size,
    scene,
    true,
    false,
    Texture.NEAREST_NEAREST_MIPNEAREST,
  );
  texture.name = "tree-foliage";
  texture.wrapU = Texture.WRAP_ADDRESSMODE;
  texture.wrapV = Texture.WRAP_ADDRESSMODE;
  texture.level = 255 / neutral;
  return texture;
}

/** Non-foliage vertices sample a neutral texel so trunks can share the crown material. */
export function neutralFoliageUvs(vertexCount: number): Float32Array {
  return new Float32Array(vertexCount * 2).fill(neutralUv);
}

/** Project each flat face along its dominant axis at the world's pixel density. */
export function treeFoliageUvs(
  positions: ArrayLike<number>,
  normals: ArrayLike<number>,
  firstLeaf = 0,
  scale: Readonly<{ x: number; y: number; z: number }> = { x: 1, y: 1, z: 1 },
): Float32Array {
  const uvs = neutralFoliageUvs(positions.length / 3);
  for (let vertex = firstLeaf; vertex < positions.length / 3; vertex++) {
    const index = vertex * 3;
    const nx = Math.abs(normals[index] / scale.x);
    const ny = Math.abs(normals[index + 1] / scale.y);
    const nz = Math.abs(normals[index + 2] / scale.z);
    const x = positions[index] * scale.x;
    const y = positions[index + 1] * scale.y;
    const z = positions[index + 2] * scale.z;
    const up = ny > nx && ny > nz;
    uvs[vertex * 2] = (up || nz >= nx ? x : z) / tileMeters;
    uvs[vertex * 2 + 1] = (up ? z : y) / tileMeters;
  }
  return uvs;
}
