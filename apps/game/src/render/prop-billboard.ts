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

/** Vertex attribute with a merged billboard corner offset from its pivot, in meters. */
export const BILLBOARD_CORNER_KIND = "propCorner";

class BillboardOrientation extends MaterialPluginBase {
  /**
   * `instance` orients a template triangle around each thin-instance pivot;
   * `merged` keeps pivots in positions and offsets corners from an attribute.
   */
  constructor(
    material: StandardMaterial,
    private readonly mode: "instance" | "merged",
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
    if (this.mode === "merged") attributes.push(BILLBOARD_CORNER_KIND);
  }

  override bindForSubMesh(buffer: UniformBuffer, scene: Scene): void {
    buffer.updateMatrix("propView", scene.getViewMatrix());
  }

  override getCustomCode(
    shaderType: string,
    language?: ShaderLanguage,
  ): Record<string, string> | null {
    if (shaderType !== "vertex") return null;
    const wgsl = language === ShaderLanguage.WGSL;
    const vec3 = wgsl ? "vec3f" : "vec3";
    const vec4 = wgsl ? "vec4f" : "vec4";
    const view = wgsl ? "uniforms.propView" : "propView";
    const axes = `
        ${wgsl ? "let right =" : "vec3 right ="} ${vec3}(${view}[0].x, ${view}[1].x, ${view}[2].x);
        ${wgsl ? "let up =" : "vec3 up ="} ${vec3}(${view}[0].y, ${view}[1].y, ${view}[2].y);`;
    if (this.mode === "merged") {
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
    return {
      CUSTOM_VERTEX_UPDATE_WORLDPOS: `${axes}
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
  mode: "instance" | "merged",
): StandardMaterial {
  const scene = texture.getScene();
  if (!scene) throw new Error(`Billboard texture has no scene: ${name}`);
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.hasAlpha = true;
  const material = new StandardMaterial(name, scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.transparencyMode = Material.MATERIAL_ALPHATEST;
  material.disableLighting = true;
  material.linkEmissiveWithDiffuse = true;
  material.emissiveColor = Color3.White();
  material.backFaceCulling = false;
  new BillboardOrientation(material, mode);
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
  return { pixels, left, base, width, height };
}

/** Bakes one alpha-tested triangle from the existing simplified geometry. */
export function createPropBillboard(source: Mesh): Mesh {
  const silhouette = bakePropSilhouette(source);
  const size = GAME_CONSTANTS.vegetation.billboardTexturePixels;
  const scene = source.getScene();
  const mesh = new Mesh(`${source.name}-billboard`, scene);
  const data = new VertexData();
  data.positions = silhouetteCorners(silhouette).flatMap(([x, y]) => [x, y, 0]);
  data.uvs = [0, 0, 2, 0, 0, 2];
  data.indices = [0, 2, 1];
  data.applyToMesh(mesh);
  const texture = RawTexture.CreateRGBATexture(
    silhouette.pixels,
    size,
    size,
    scene,
    false,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  mesh.material = createBillboardMaterial(mesh.name, texture, "instance");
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
