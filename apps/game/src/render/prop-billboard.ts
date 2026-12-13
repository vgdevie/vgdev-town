import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

export type DecorationLod = 0 | 1 | 2;
export const decorationLods = [0, 1, 2] as const;

export function decorationLod(
  viewHeight: number,
  current: DecorationLod,
  threshold: number,
): DecorationLod {
  const { lodHysteresisFraction, billboardLodMultiplier } =
    GAME_CONSTANTS.vegetation;
  const release = 1 - lodHysteresisFraction;
  if (
    viewHeight >=
    threshold * billboardLodMultiplier * (current === 2 ? release : 1)
  )
    return 2;
  return viewHeight >= threshold * (current >= 1 ? release : 1) ? 1 : 0;
}

class BillboardOrientation extends MaterialPluginBase {
  constructor(material: StandardMaterial) {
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

  override bindForSubMesh(buffer: UniformBuffer, scene: Scene): void {
    buffer.updateMatrix("propView", scene.getViewMatrix());
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage) {
    if (shaderType !== "vertex") return null;
    const wgsl = language === ShaderLanguage.WGSL;
    const vec3 = wgsl ? "vec3f" : "vec3";
    const vec4 = wgsl ? "vec4f" : "vec4";
    const view = wgsl ? "uniforms.propView" : "propView";
    return {
      CUSTOM_VERTEX_UPDATE_WORLDPOS: `
        ${wgsl ? "let right =" : "vec3 right ="} ${vec3}(${view}[0].x, ${view}[1].x, ${view}[2].x);
        ${wgsl ? "let up =" : "vec3 up ="} ${vec3}(${view}[0].y, ${view}[1].y, ${view}[2].y);
        worldPos = finalWorld[3] + ${vec4}(
          right * positionUpdated.x * length(finalWorld[0].xyz) +
          up * positionUpdated.y * length(finalWorld[1].xyz), 0.0);
      `,
    };
  }
}

type Point = readonly [number, number, number];

function edge(a: Point, b: Point, x: number, y: number): number {
  return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
}

/** Bakes one alpha-tested triangle from the existing simplified geometry. */
export function createPropBillboard(source: Mesh): Mesh {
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

  const scene = source.getScene();
  const mesh = new Mesh(`${source.name}-billboard`, scene);
  const data = new VertexData();
  // The triangle covers the unit UV square; the transparent border masks its overhang.
  data.positions = [
    left,
    base,
    0,
    left + 2 * width,
    base,
    0,
    left,
    base + 2 * height,
    0,
  ];
  data.uvs = [0, 0, 2, 0, 0, 2];
  data.indices = [0, 2, 1];
  data.applyToMesh(mesh);
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    size,
    size,
    scene,
    false,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.hasAlpha = true;
  const material = new StandardMaterial(mesh.name, scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.transparencyMode = Material.MATERIAL_ALPHATEST;
  material.disableLighting = true;
  material.linkEmissiveWithDiffuse = true;
  material.emissiveColor = Color3.White();
  material.backFaceCulling = false;
  new BillboardOrientation(material);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  setBillboardBounds(mesh, mesh);
  return mesh;
}

/** Bounds must enclose the visible rectangle in any camera orientation, not the source triangle. */
export function setBillboardBounds(
  mesh: Mesh,
  template: Mesh,
  matrices?: Float32Array,
): void {
  const triangle = template.getVerticesData(VertexBuffer.PositionKind);
  if (!triangle)
    throw new Error(`Missing billboard vertices: ${template.name}`);
  const radius = Math.hypot(
    triangle[0],
    Math.max(Math.abs(triangle[1]), Math.abs((triangle[1] + triangle[7]) / 2)),
  );
  const min = new Vector3(-radius, -radius, -radius);
  const max = new Vector3(radius, radius, radius);
  if (matrices) {
    min.setAll(Infinity);
    max.setAll(-Infinity);
    for (let i = 0; i < matrices.length; i += 16) {
      const extent =
        radius * Math.hypot(matrices[i], matrices[i + 1], matrices[i + 2]);
      const [x, y, z] = [matrices[i + 12], matrices[i + 13], matrices[i + 14]];
      min.set(
        Math.min(min.x, x - extent),
        Math.min(min.y, y - extent),
        Math.min(min.z, z - extent),
      );
      max.set(
        Math.max(max.x, x + extent),
        Math.max(max.y, y + extent),
        Math.max(max.z, z + extent),
      );
    }
  }
  mesh.setBoundingInfo(new BoundingInfo(min, max));
}
