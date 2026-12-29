/** Prop silhouette baking, billboard triangle geometry and the camera-facing billboard material. */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { setInfoRole } from "./info-white";

/** Vertex attribute with a merged billboard corner offset from its pivot, in meters. */
export const BILLBOARD_CORNER_KIND = "propCorner";

class BillboardMaterialPlugin extends MaterialPluginBase {
  constructor(
    material: StandardMaterial,
    private readonly blenderTexture: Texture,
  ) {
    super(material, "PropBillboard", 100, undefined, true, true);
  }

  override isCompatible(): boolean {
    return true;
  }

  override getUniforms() {
    return {
      ubo: [{ name: "propView", size: 16, type: "mat4" }],
      vertex: "uniform mat4 propView;",
    };
  }

  override getAttributes(attributes: string[]): void {
    attributes.push(BILLBOARD_CORNER_KIND);
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("blenderPropAtlas");
  }

  override bindForSubMesh(buffer: UniformBuffer, scene: Scene): void {
    buffer.updateMatrix("propView", scene.getViewMatrix());
    buffer.setTexture("blenderPropAtlas", this.blenderTexture);
  }

  override getCustomCode(
    shaderType: string,
    language?: ShaderLanguage,
  ): Record<string, string> | null {
    const wgsl = language === ShaderLanguage.WGSL;
    if (shaderType === "fragment") {
      // Negative U selects the second atlas before Babylon's alpha test.
      return wgsl
        ? {
            CUSTOM_FRAGMENT_DEFINITIONS: `
              var blenderPropAtlasSampler: sampler;
              var blenderPropAtlas: texture_2d<f32>;`,
            "!baseColor=textureSample\\(diffuseSampler,diffuseSamplerSampler,fragmentInputs\\.vDiffuseUV\\+uvOffset\\);": `
              let atlasUV = fragmentInputs.vDiffuseUV;
              baseColor = select(
                textureSample(diffuseSampler, diffuseSamplerSampler, atlasUV + uvOffset),
                textureSample(blenderPropAtlas, blenderPropAtlasSampler, vec2f(-1.0 - atlasUV.x, atlasUV.y)),
                atlasUV.x < 0.0
              );`,
          }
        : {
            CUSTOM_FRAGMENT_DEFINITIONS: "uniform sampler2D blenderPropAtlas;",
            "!baseColor=texture2D\\(diffuseSampler,vDiffuseUV\\+uvOffset\\);": `
              baseColor = vDiffuseUV.x < 0.0
                ? texture2D(blenderPropAtlas, vec2(-1.0 - vDiffuseUV.x, vDiffuseUV.y))
                : texture2D(diffuseSampler, vDiffuseUV + uvOffset);`,
          };
    }
    if (shaderType !== "vertex") return null;
    const vec3 = wgsl ? "vec3f" : "vec3";
    const vec4 = wgsl ? "vec4f" : "vec4";
    const view = wgsl ? "uniforms.propView" : "propView";
    const axes = `
        ${wgsl ? "let right =" : "vec3 right ="} ${vec3}(${view}[0].x, ${view}[1].x, ${view}[2].x);
        ${wgsl ? "let up =" : "vec3 up ="} ${vec3}(${view}[0].y, ${view}[1].y, ${view}[2].y);`;
    const corner = wgsl
      ? `vertexInputs.${BILLBOARD_CORNER_KIND}`
      : BILLBOARD_CORNER_KIND;
    return {
      CUSTOM_VERTEX_DEFINITIONS: wgsl
        ? `attribute ${BILLBOARD_CORNER_KIND}: vec2f;`
        : `attribute vec2 ${BILLBOARD_CORNER_KIND};`,
      CUSTOM_VERTEX_UPDATE_WORLDPOS: `${axes}
        worldPos = worldPos + ${vec4}(right * ${corner}.x + up * ${corner}.y, 0.0);
      `,
    };
  }
}

type Point = readonly [number, number, number];

function edge(a: Point, b: Point, x: number, y: number): number {
  return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
}

/** Silhouette pixels plus the billboard triangle frame in model meters. */
export interface PropSilhouette {
  pixels: Uint8Array;
  left: number;
  base: number;
  width: number;
  height: number;
}

/** Triangle corners; it covers twice the silhouette square and the transparent rest masks the overhang. */
export function silhouetteCorners({
  left,
  base,
  width,
  height,
}: PropSilhouette): readonly [number, number][] {
  return [
    [left, base],
    [left + 2 * width, base],
    [left, base + 2 * height],
  ];
}

/** Radius that encloses the visible rectangle in any camera orientation. */
export function silhouetteRadius({
  left,
  base,
  height,
}: PropSilhouette): number {
  return Math.hypot(left, Math.max(Math.abs(base), Math.abs(base + height)));
}

export function createBillboardMaterial(
  name: string,
  texture: Texture,
  blenderTexture: Texture,
): StandardMaterial {
  const scene = texture.getScene();
  if (!scene) throw new Error(`Billboard texture has no scene: ${name}`);
  for (const atlas of [texture, blenderTexture]) {
    atlas.wrapU = Texture.CLAMP_ADDRESSMODE;
    atlas.wrapV = Texture.CLAMP_ADDRESSMODE;
  }
  texture.hasAlpha = true;
  const material = new StandardMaterial(name, scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.transparencyMode = Material.MATERIAL_ALPHATEST;
  material.disableLighting = true;
  material.linkEmissiveWithDiffuse = true;
  material.emissiveColor = Color3.White();
  material.backFaceCulling = false;
  setInfoRole(material, "silhouette");
  new BillboardMaterialPlugin(material, blenderTexture);
  return material;
}

/** Rasterizes the simplified geometry, viewed diagonally, into a square silhouette. */
export function bakePropSilhouette(source: Mesh): PropSilhouette {
  const positions = source.getVerticesData(VertexBuffer.PositionKind);
  const colors = source.getVerticesData(VertexBuffer.ColorKind);
  const indices = source.getIndices();
  if (!positions?.length || !colors?.length || !indices?.length)
    throw new Error(`Missing billboard source geometry: ${source.name}`);

  const size = GAME_CONSTANTS.vegetation.billboardTexturePixels;
  let halfWidth = 0;
  let bottom = 0;
  let top = 0;
  const projected: Point[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
    const horizontal = (x - z) * Math.SQRT1_2;
    halfWidth = Math.max(halfWidth, Math.abs(horizontal));
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
    projected.push([horizontal, y, (x + z) * Math.SQRT1_2]);
  }
  if (halfWidth <= 0 || top <= bottom)
    throw new Error(`Empty billboard silhouette: ${source.name}`);
  const width = (2 * halfWidth * size) / (size - 2);
  const height = ((top - bottom) * size) / (size - 2);
  const left = -width / 2;
  const base = bottom - height / size;
  const vertices = projected.map(([x, y, z]): Point => [
    ((x - left) * size) / width,
    ((y - base) * size) / height,
    z,
  ]);
  const pixels = new Uint8Array(size * size * 4);
  const depth = new Float32Array(size * size).fill(Infinity);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [
      vertices[indices[i]],
      vertices[indices[i + 1]],
      vertices[indices[i + 2]],
    ];
    const area = edge(a, b, c[0], c[1]);
    if (area === 0) continue;
    const rgb = indices[i] * 4;
    const minX = Math.max(1, Math.floor(Math.min(a[0], b[0], c[0])));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const minY = Math.max(1, Math.floor(Math.min(a[1], b[1], c[1])));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = minY; y < maxY; y++) {
      for (let x = minX; x < maxX; x++) {
        const u = edge(b, c, x + 0.5, y + 0.5) / area;
        const v = edge(c, a, x + 0.5, y + 0.5) / area;
        const w = 1 - u - v;
        if (u < 0 || v < 0 || w < 0) continue;
        const index = y * size + x;
        const z = a[2] * u + b[2] * v + c[2] * w;
        if (z >= depth[index]) continue;
        depth[index] = z;
        pixels[index * 4] = Math.round(colors[rgb] * 255);
        pixels[index * 4 + 1] = Math.round(colors[rgb + 1] * 255);
        pixels[index * 4 + 2] = Math.round(colors[rgb + 2] * 255);
        pixels[index * 4 + 3] = 255;
      }
    }
  }
  if (!pixels.some((value, index) => index % 4 === 3 && value > 0))
    throw new Error(`Empty billboard silhouette: ${source.name}`);
  return { pixels, left, base, width, height };
}
