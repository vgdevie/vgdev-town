/** TerrainShadows: camera-fitted sun shadow map, pixelated shadows and hill shading. */
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { infoWhiteMix } from "./info-white";

const hillShadePlugins = new Set<BakedTerrainShadowPlugin>();
let hillShadeEnabled = false;
let receiverOffset: number = GAME_CONSTANTS.graphics.shadowNormalBias;

function shaderFloat(value: number): string {
  return value.toFixed(6);
}

/**
 * White-world shadows: a 3×3 average around the unsnapped receiver point, within
 * its plane. A uniform turns it on, so no shader is compiled for the switch.
 */
function softShadowCode(language: ShaderLanguage): string {
  const wgsl = language === ShaderLanguage.WGSL;
  const float = wgsl ? "var" : "float";
  const vec3 = wgsl ? "let" : "vec3";
  const vec4 = wgsl ? "let" : "vec4";
  const referenceAxis = wgsl
    ? "select(vec3f(1., 0., 0.), vec3f(0., 1., 0.), abs(normalW.y) < 0.9)"
    : "(abs(normalW.y) < 0.9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))";
  const u = wgsl ? "uniforms." : "";
  const position = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  const softness = `${u}shadowSoftness`;
  const compare = wgsl
    ? "computeShadow(softPosition,softDepth,shadowTexture0,shadowTexture0Sampler,light0.shadowsInfo.x,light0.shadowsInfo.w)"
    : "computeShadow(softPosition,softDepth,shadowTexture0,light0.shadowsInfo.x,light0.shadowsInfo.w)";
  const taps = [-1, 0, 1]
    .flatMap((x) => [-1, 0, 1].map((y) => [x, y] as const))
    .map(
      ([x, y]) => `{
  ${vec4} softPosition = ${u}lightMatrix0 * ${wgsl ? "vec4f" : "vec4"}(softCenter + (softTangent * ${x}. + softBitangent * ${y}.) * ${softness}, 1.);
#ifdef USE_REVERSE_DEPTHBUFFER
  ${float} softDepth = (-softPosition.z + light0.depthValues.x) / light0.depthValues.y;
#else
  ${float} softDepth = (softPosition.z + light0.depthValues.x) / light0.depthValues.y;
#endif
  softShadow += softDepth >= 0. && softDepth <= 1. ? ${compare} : 1.;
}
`,
    );
  // WGSL has no ternary operator.
  const code = wgsl
    ? taps.map((tap) =>
        tap.replace(
          `softShadow += softDepth >= 0. && softDepth <= 1. ? ${compare} : 1.;`,
          `softShadow += select(1., ${compare}, softDepth >= 0. && softDepth <= 1.);`,
        ),
      )
    : taps;
  return `${float} softShadow = 1.;
if (${softness} > 0.) {
softShadow = 0.;
${vec3} softCenter = ${position} + normalW * (${u}shadowReceiverOffset + ${softness} * 0.25);
${vec3} softTangent = normalize(cross(normalW, ${referenceAxis}));
${vec3} softBitangent = cross(normalW, softTangent);
${code.join("")}softShadow /= 9.;
}
`;
}

/**
 * Looks the sun shadow up once per game texel: the world position is snapped to
 * the texel centre within the surface plane, then corrects the depth to the
 * shadow-map texel centre so sloped receivers do not shadow themselves.
 */
function pixelShadowCode(language: ShaderLanguage): string {
  const texel = shaderFloat(GAME_CONSTANTS.grid.metersPerPixel);
  return language === ShaderLanguage.WGSL
    ? `#ifdef SHADOW0
let pixelShadowCell = (floor(fragmentInputs.vPositionW / ${texel}) + 0.5) * ${texel};
let pixelShadowAxis = abs(normalW);
var pixelShadowWorld = pixelShadowCell;
if (pixelShadowAxis.x >= pixelShadowAxis.y && pixelShadowAxis.x >= pixelShadowAxis.z) {
  pixelShadowWorld.x = fragmentInputs.vPositionW.x - (normalW.y * (pixelShadowCell.y - fragmentInputs.vPositionW.y) + normalW.z * (pixelShadowCell.z - fragmentInputs.vPositionW.z)) / normalW.x;
} else if (pixelShadowAxis.y >= pixelShadowAxis.z) {
  pixelShadowWorld.y = fragmentInputs.vPositionW.y - (normalW.x * (pixelShadowCell.x - fragmentInputs.vPositionW.x) + normalW.z * (pixelShadowCell.z - fragmentInputs.vPositionW.z)) / normalW.y;
} else {
  pixelShadowWorld.z = fragmentInputs.vPositionW.z - (normalW.x * (pixelShadowCell.x - fragmentInputs.vPositionW.x) + normalW.y * (pixelShadowCell.y - fragmentInputs.vPositionW.y)) / normalW.z;
}
let pixelShadowNdl = dot(normalW, normalize(-light0.vLightData.xyz));
pixelShadowWorld += normalW * uniforms.shadowReceiverOffset * sqrt(max(0., 1. - pixelShadowNdl * pixelShadowNdl));
let pixelShadowPosition0 = uniforms.lightMatrix0 * vec4f(pixelShadowWorld, 1.);
#ifdef USE_REVERSE_DEPTHBUFFER
var pixelShadowDepth0 = (-pixelShadowPosition0.z + light0.depthValues.x) / light0.depthValues.y;
#else
var pixelShadowDepth0 = (pixelShadowPosition0.z + light0.depthValues.x) / light0.depthValues.y;
#endif
if (pixelShadowNdl > 0.) {
  let pixelShadowMapSize = vec2f(textureDimensions(shadowTexture0));
  let pixelShadowUv = 0.5 * pixelShadowPosition0.xy / pixelShadowPosition0.w + vec2f(0.5);
  let pixelShadowTexel = clamp(floor(pixelShadowUv * pixelShadowMapSize), vec2f(0.), pixelShadowMapSize - vec2f(1.));
  let pixelShadowDelta = 2. * ((pixelShadowTexel + vec2f(0.5)) / pixelShadowMapSize - pixelShadowUv);
  let pixelShadowRowX = vec3f(uniforms.lightMatrix0[0].x, uniforms.lightMatrix0[1].x, uniforms.lightMatrix0[2].x);
  let pixelShadowRowY = vec3f(uniforms.lightMatrix0[0].y, uniforms.lightMatrix0[1].y, uniforms.lightMatrix0[2].y);
  let pixelShadowRowZ = vec3f(uniforms.lightMatrix0[0].z, uniforms.lightMatrix0[1].z, uniforms.lightMatrix0[2].z);
  let pixelShadowPlaneDelta = -(dot(normalW, pixelShadowRowX) * pixelShadowDelta.x / dot(pixelShadowRowX, pixelShadowRowX) + dot(normalW, pixelShadowRowY) * pixelShadowDelta.y / dot(pixelShadowRowY, pixelShadowRowY)) * dot(pixelShadowRowZ, pixelShadowRowZ) / dot(normalW, pixelShadowRowZ);
#ifdef USE_REVERSE_DEPTHBUFFER
  pixelShadowDepth0 -= pixelShadowPlaneDelta / light0.depthValues.y;
#else
  pixelShadowDepth0 += pixelShadowPlaneDelta / light0.depthValues.y;
#endif
}
let pixelShadowInRange0 = pixelShadowDepth0 >= 0. && pixelShadowDepth0 <= 1.;
${softShadowCode(language)}#endif
`
    : `#ifdef SHADOW0
vec3 pixelShadowCell = (floor(vPositionW / ${texel}) + 0.5) * ${texel};
vec3 pixelShadowAxis = abs(normalW);
vec3 pixelShadowWorld = pixelShadowCell;
if (pixelShadowAxis.x >= pixelShadowAxis.y && pixelShadowAxis.x >= pixelShadowAxis.z) {
  pixelShadowWorld.x = vPositionW.x - (normalW.y * (pixelShadowCell.y - vPositionW.y) + normalW.z * (pixelShadowCell.z - vPositionW.z)) / normalW.x;
} else if (pixelShadowAxis.y >= pixelShadowAxis.z) {
  pixelShadowWorld.y = vPositionW.y - (normalW.x * (pixelShadowCell.x - vPositionW.x) + normalW.z * (pixelShadowCell.z - vPositionW.z)) / normalW.y;
} else {
  pixelShadowWorld.z = vPositionW.z - (normalW.x * (pixelShadowCell.x - vPositionW.x) + normalW.y * (pixelShadowCell.y - vPositionW.y)) / normalW.z;
}
float pixelShadowNdl = dot(normalW, normalize(-light0.vLightData.xyz));
pixelShadowWorld += normalW * shadowReceiverOffset * sqrt(max(0., 1. - pixelShadowNdl * pixelShadowNdl));
vec4 pixelShadowPosition0 = lightMatrix0 * vec4(pixelShadowWorld, 1.);
#ifdef USE_REVERSE_DEPTHBUFFER
float pixelShadowDepth0 = (-pixelShadowPosition0.z + light0.depthValues.x) / light0.depthValues.y;
#else
float pixelShadowDepth0 = (pixelShadowPosition0.z + light0.depthValues.x) / light0.depthValues.y;
#endif
if (pixelShadowNdl > 0.) {
  vec2 pixelShadowMapSize = vec2(textureSize(shadowTexture0, 0));
  vec2 pixelShadowUv = 0.5 * pixelShadowPosition0.xy / pixelShadowPosition0.w + vec2(0.5);
  vec2 pixelShadowTexel = clamp(floor(pixelShadowUv * pixelShadowMapSize), vec2(0.), pixelShadowMapSize - vec2(1.));
  vec2 pixelShadowDelta = 2. * ((pixelShadowTexel + vec2(0.5)) / pixelShadowMapSize - pixelShadowUv);
  vec3 pixelShadowRowX = vec3(lightMatrix0[0].x, lightMatrix0[1].x, lightMatrix0[2].x);
  vec3 pixelShadowRowY = vec3(lightMatrix0[0].y, lightMatrix0[1].y, lightMatrix0[2].y);
  vec3 pixelShadowRowZ = vec3(lightMatrix0[0].z, lightMatrix0[1].z, lightMatrix0[2].z);
  float pixelShadowPlaneDelta = -(dot(normalW, pixelShadowRowX) * pixelShadowDelta.x / dot(pixelShadowRowX, pixelShadowRowX) + dot(normalW, pixelShadowRowY) * pixelShadowDelta.y / dot(pixelShadowRowY, pixelShadowRowY)) * dot(pixelShadowRowZ, pixelShadowRowZ) / dot(normalW, pixelShadowRowZ);
#ifdef USE_REVERSE_DEPTHBUFFER
  pixelShadowDepth0 -= pixelShadowPlaneDelta / light0.depthValues.y;
#else
  pixelShadowDepth0 += pixelShadowPlaneDelta / light0.depthValues.y;
#endif
}
bool pixelShadowInRange0 = pixelShadowDepth0 >= 0. && pixelShadowDepth0 <= 1.;
${softShadowCode(language)}#endif
`;
}

function hillShadeCode(language: ShaderLanguage): string {
  const {
    hillShadeStrength: strength,
    hillShadeMin: min,
    hillShadeMax: max,
    hillShadeStep: step,
  } = GAME_CONSTANTS.graphics;
  const light = Vector3.FromArray(GAME_CONSTANTS.terrain.lightDirection)
    .normalize()
    .asArray()
    .map(shaderFloat)
    .join(", ");
  // Brighten sun-facing slopes and darken the far side in coarse steps; flat ground keeps factor 1.
  const factor = `floor(clamp(1. + ${shaderFloat(strength)} * (max(dot(normalW, hillLight), 0.) / hillLight.y - 1.), ${shaderFloat(min)}, ${shaderFloat(max)}) / ${shaderFloat(step)} + 0.5) * ${shaderFloat(step)}`;
  return language === ShaderLanguage.WGSL
    ? `#ifdef TERRAIN_HILLSHADE
{ let hillLight = vec3f(${light}); color = vec4f(color.rgb * ${factor}, color.a); }
#endif
`
    : `#ifdef TERRAIN_HILLSHADE
{ vec3 hillLight = vec3(${light}); color.rgb *= ${factor}; }
#endif
`;
}

class BakedTerrainShadowPlugin extends MaterialPluginBase {
  constructor(
    material: StandardMaterial,
    private readonly hillShade: boolean,
    private readonly twoSided: boolean,
  ) {
    super(
      material,
      "baked-terrain-shadows",
      GAME_CONSTANTS.graphics.shadowPluginPriority,
      { TERRAIN_HILLSHADE: false },
      true,
      true,
    );
    if (hillShade) hillShadePlugins.add(this);
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines["TERRAIN_HILLSHADE"] = this.hillShade && hillShadeEnabled;
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string }[];
    fragment: string;
  } {
    return {
      ubo: [
        { name: "shadowReceiverOffset", size: 1, type: "float" },
        { name: "shadowSoftness", size: 1, type: "float" },
      ],
      fragment:
        "uniform float shadowReceiverOffset;\nuniform float shadowSoftness;",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer, scene: Scene): void {
    uniformBuffer.updateFloat("shadowReceiverOffset", receiverOffset);
    uniformBuffer.updateFloat(
      "shadowSoftness",
      infoWhiteMix(scene) * GAME_CONSTANTS.infoLayers.shadowSoftnessMeters,
    );
  }

  override getCustomCode(
    type: string,
    language: ShaderLanguage,
  ): Record<string, string> | null {
    if (type !== "fragment") return null;
    const orientNormal = this.twoSided
      ? `#ifdef SHADOW0
if (dot(normalW, -light0.vLightData.xyz) < 0.) { normalW = -normalW; }
#endif
`
      : "";
    // Keep palette-baked lighting unchanged and apply only the sun's shadow factor.
    return {
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: orientNormal + pixelShadowCode(language),
      ...(language === ShaderLanguage.WGSL
        ? {
            "!computeShadow\\(fragmentInputs\\.vPositionFromLight0,fragmentInputs\\.vDepthMetric0,(shadowTexture0,shadowTexture0Sampler,light0\\.shadowsInfo\\.x,light0\\.shadowsInfo\\.w)\\);":
              this.twoSided
                ? "select(select(1.,computeShadow(pixelShadowPosition0,pixelShadowDepth0,$1),pixelShadowInRange0),softShadow,uniforms.shadowSoftness>0.);"
                : "select(select(select(1.,computeShadow(pixelShadowPosition0,pixelShadowDepth0,$1),pixelShadowInRange0),softShadow,uniforms.shadowSoftness>0.),light0.shadowsInfo.x,pixelShadowNdl<=0.);",
          }
        : {
            "!computeShadow\\(vPositionFromLight0,vDepthMetric0,(shadowTexture0,light0\\.shadowsInfo\\.x,light0\\.shadowsInfo\\.w)\\);":
              this.twoSided
                ? "(shadowSoftness>0.?softShadow:(pixelShadowInRange0?computeShadow(pixelShadowPosition0,pixelShadowDepth0,$1):1.));"
                : "(pixelShadowNdl<=0.?light0.shadowsInfo.x:(shadowSoftness>0.?softShadow:(pixelShadowInRange0?computeShadow(pixelShadowPosition0,pixelShadowDepth0,$1):1.)));",
          }),
      CUSTOM_FRAGMENT_BEFORE_FOG:
        (language === ShaderLanguage.WGSL
          ? "if (numLights > 0.) { color = vec4f(color.rgb * aggShadow, color.a); }\n"
          : "if (numLights > 0.) { color.rgb *= aggShadow; }\n") +
        hillShadeCode(language),
    };
  }

  override dispose(forceDisposeTextures?: boolean): void {
    hillShadePlugins.delete(this);
    super.dispose(forceDisposeTextures);
  }
}

function setHillShadeEnabled(enabled: boolean): void {
  if (enabled === hillShadeEnabled) return;
  hillShadeEnabled = enabled;
  for (const plugin of hillShadePlugins) plugin.markAllDefinesAsDirty();
}

export function receiveTerrainShadows(
  material: StandardMaterial,
  hillShade = false,
  twoSided = false,
): void {
  material.disableLighting = false;
  new BakedTerrainShadowPlugin(material, hillShade, twoSided);
}

export interface ShadowCasters {
  add(mesh: AbstractMesh): void;
  remove(mesh: AbstractMesh): void;
}

class CameraFittedDirectionalLight extends DirectionalLight {
  /** Camera target and view radius around it; radius 0 keeps Babylon's fit. */
  readonly target = Vector3.Zero();
  viewRadius = 0;
  viewHeightRadius = 0;
  casterHeight = 0;
  mapSize: number = GAME_CONSTANTS.graphics.shadowMapSize;
  private readonly point = Vector3.Zero();

  /** √2 steps keep the texel size fixed while rotating or panning. */
  private static quantize(size: number): number {
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    const halfSteps = Math.max(0, Math.ceil(2 * Math.log2(size / tile)));
    return tile * Math.SQRT2 ** halfSteps;
  }

  protected override _setDefaultShadowProjectionMatrix(
    matrix: Matrix,
    viewMatrix: Matrix,
    renderList: AbstractMesh[],
  ): void {
    if (this.viewRadius === 0) {
      super._setDefaultShadowProjectionMatrix(matrix, viewMatrix, renderList);
      return;
    }
    Vector3.TransformCoordinatesToRef(this.target, viewMatrix, this.point);
    const viewZ = this.point.z;
    // Bound the rotation-invariant view in each light-space axis separately.
    let centerX = this.point.x;
    let centerY = this.point.y;
    const viewSize = CameraFittedDirectionalLight.quantize(2 * this.viewRadius);
    const m = viewMatrix.m;
    let width = CameraFittedDirectionalLight.quantize(
      2 *
        (this.viewRadius * Math.hypot(m[0], m[8]) +
          this.viewHeightRadius * Math.abs(m[4])),
    );
    let height = CameraFittedDirectionalLight.quantize(
      2 *
        (this.viewRadius * Math.hypot(m[1], m[9]) +
          this.viewHeightRadius * Math.abs(m[5])),
    );
    // The full caster footprint can be smaller than the visible region.
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const mesh of renderList) {
      for (const corner of mesh.getBoundingInfo().boundingBox.vectorsWorld) {
        Vector3.TransformCoordinatesToRef(corner, viewMatrix, this.point);
        minX = Math.min(minX, this.point.x);
        maxX = Math.max(maxX, this.point.x);
        minY = Math.min(minY, this.point.y);
        maxY = Math.max(maxY, this.point.y);
      }
    }
    if (Number.isFinite(minX)) {
      const casterWidth = CameraFittedDirectionalLight.quantize(maxX - minX);
      const casterHeight = CameraFittedDirectionalLight.quantize(maxY - minY);
      if (casterWidth < width) {
        width = casterWidth;
        centerX = (minX + maxX) / 2;
      }
      if (casterHeight < height) {
        height = casterHeight;
        centerY = (minY + maxY) / 2;
      }
    }
    // Leave half a texel at each edge when snapping the center.
    width *= this.mapSize / (this.mapSize - 1);
    height *= this.mapSize / (this.mapSize - 1);
    const texelX = width / this.mapSize;
    const texelY = height / this.mapSize;
    const left = Math.round(centerX / texelX) * texelX - width / 2;
    const bottom = Math.round(centerY / texelY) * texelY - height / 2;
    // Occluders sit toward the sun from the receivers they shade.
    const near = viewZ - viewSize / 2 - this.casterHeight / -this.direction.y;
    const far = viewZ + viewSize / 2 + Math.max(texelX, texelY);
    const engine = this.getScene().getEngine();
    Matrix.OrthoOffCenterLHToRef(
      left,
      left + width,
      bottom,
      bottom + height,
      engine.useReverseDepthBuffer ? far : near,
      engine.useReverseDepthBuffer ? near : far,
      matrix,
      engine.isNDCHalfZRange,
    );
  }
}

export class TerrainShadows implements ShadowCasters {
  private readonly sun: CameraFittedDirectionalLight;
  private readonly casters = new Set<AbstractMesh>();
  private generator: ShadowGenerator | undefined;

  constructor(
    scene: Scene,
    private mapSize: number,
    normalBias: number = GAME_CONSTANTS.graphics.shadowNormalBias,
  ) {
    const direction = Vector3.FromArray(GAME_CONSTANTS.terrain.lightDirection)
      .negate()
      .normalize();
    this.sun = new CameraFittedDirectionalLight(
      "terrain-sun",
      direction,
      scene,
    );
    this.sun.autoCalcShadowZBounds = true;
    this.sun.mapSize = mapSize;
    receiverOffset = normalBias;
  }

  setMapSize(mapSize: number): void {
    if (this.mapSize === mapSize) return;
    this.mapSize = mapSize;
    this.sun.mapSize = mapSize;
    if (this.generator) {
      this.generator.dispose();
      this.generator = undefined;
      this.setEnabled(true);
    }
  }

  setEnabled(enabled: boolean): void {
    setHillShadeEnabled(enabled);
    if (enabled === (this.generator !== undefined)) return;
    if (!enabled) {
      this.generator?.dispose();
      this.generator = undefined;
      return;
    }
    const generator = new ShadowGenerator(this.mapSize, this.sun);
    generator.filter = ShadowGenerator.FILTER_NONE;
    generator.bias = GAME_CONSTANTS.graphics.shadowBias;
    // Caster-side normal bias shifts each flat wall quad on its own and leaves
    // notches at corners; the offset is applied on the receiver instead.
    generator.normalBias = 0;
    generator.setDarkness(GAME_CONSTANTS.graphics.shadowDarkness);
    const map = generator.getShadowMap();
    if (!map) throw new Error("Terrain shadow map was not created.");
    map.updateSamplingMode(Texture.NEAREST_SAMPLINGMODE);
    for (const mesh of this.casters) generator.addShadowCaster(mesh, false);
    this.generator = generator;
  }

  setNormalBias(normalBias: number): void {
    receiverOffset = normalBias;
  }

  add(mesh: AbstractMesh): void {
    this.casters.add(mesh);
    mesh.receiveShadows = true;
    this.generator?.addShadowCaster(mesh, false);
  }

  remove(mesh: AbstractMesh): void {
    this.casters.delete(mesh);
    this.generator?.removeShadowCaster(mesh, false);
  }

  /**
   * Fits the shadow map to the part of the caster height range the camera can
   * see, so its texels shrink with zoom instead of spanning every loaded caster.
   */
  update(camera: ArcRotateCamera): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const mesh of this.casters) {
      if (!mesh.isEnabled()) continue;
      const box = mesh.getBoundingInfo().boundingBox;
      minY = Math.min(minY, box.minimumWorld.y);
      maxY = Math.max(maxY, box.maximumWorld.y);
    }
    let radius = 0;
    if (minY <= maxY) {
      const target = camera.getTarget();
      minY = Math.min(minY, target.y);
      maxY = Math.max(maxY, target.y);
      const sinPitch = Math.cos(camera.beta);
      const cosPitch = Math.sin(camera.beta);
      for (const x of [camera.orthoLeft ?? 0, camera.orthoRight ?? 0]) {
        for (const y of [camera.orthoBottom ?? 0, camera.orthoTop ?? 0]) {
          for (const height of [minY, maxY]) {
            const heightOffset = height - target.y;
            radius = Math.max(
              radius,
              Math.hypot(
                x,
                (y - heightOffset * cosPitch) / sinPitch,
                heightOffset,
              ),
            );
          }
        }
      }
      this.sun.target.copyFrom(target);
      this.sun.viewHeightRadius = Math.max(
        Math.abs(minY - target.y),
        Math.abs(maxY - target.y),
      );
    }
    this.sun.viewRadius = radius;
    this.sun.casterHeight = minY <= maxY ? maxY - minY : 0;
    this.sun.forceProjectionMatrixCompute();
  }

  dispose(): void {
    setHillShadeEnabled(false);
    this.generator?.dispose();
    this.sun.dispose();
    this.casters.clear();
  }
}
