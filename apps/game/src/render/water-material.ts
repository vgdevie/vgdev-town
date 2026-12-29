/** createWaterMaterial: palette-based water shader plugin and water palette colors. */
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { setInfoRole } from "./info-white";
import type { TerrainArt } from "./terrain-material";
import { receiveTerrainShadows } from "./terrain-shadows";

const { water, grid, terrain, palette } = GAME_CONSTANTS;
const paletteWidth = palette.coreColorCount / palette.coreRampCount;
const f = (value: number) =>
  Number.isInteger(value) ? `${value}.0` : `${value}`;
const bayer = terrain.bayer4x4.map(f).join(", ");
const bayerSide = Math.sqrt(terrain.bayer4x4.length);
const sprayRise = water.sprayRisePixels * grid.metersPerPixel;
const sprayDrift = water.spraySizePixels * grid.metersPerPixel;
const depthBase = water.depthPaletteShades.length + 1;
const shoreFlagBase = depthBase ** terrain.cornersPerTile;

const glslVertexDefinitions = `
#ifndef UV1
attribute vec2 uv;
#endif
#ifndef VERTEXCOLOR
attribute vec4 color;
#endif
varying vec2 vWaterUV;
varying vec4 vWaterColor;`;

const glslVertex = `
  vWaterUV = uv;
  vWaterColor = color;
  if (color.x < -2.5) {
    float phase = fract(waterTime + color.y);
    positionUpdated.y += phase * ${f(sprayRise)};
    positionUpdated.xz += color.zw * phase * ${f(sprayDrift)};
  }`;

const glslFragmentDefinitions = `
varying vec2 vWaterUV;
varying vec4 vWaterColor;
uniform sampler2D waterPalette;
const float bayer[${terrain.bayer4x4.length}] = float[${terrain.bayer4x4.length}](${bayer});`;

const glslFragment = `
  vec2 vUV = vWaterUV;
  vec4 vColor = vWaterColor;
  float shade = ${f(water.foamPaletteShade)};
  if (vColor.x > -0.5 && vColor.x < 0.5) {
    vec2 local = fract(vUV);
    vec2 weight = abs(local - 0.5);
    float mask = floor(vColor.y + 0.5);
    float horizontal = local.x < 0.5 ? 0.0 : 1.0;
    float vertical = local.y < 0.5 ? 2.0 : 3.0;
    float diagonal = 4.0 + horizontal + (vertical - 2.0) * 2.0;
    float h = mod(floor(mask / exp2(horizontal)), 2.0);
    float v = mod(floor(mask / exp2(vertical)), 2.0);
    float d = mod(floor(mask / exp2(diagonal)), 2.0);
    float coverage = h * weight.x * (1.0 - weight.y) +
      v * weight.y * (1.0 - weight.x) + d * weight.x * weight.y;
    if (coverage < ${f(water.shoreOverlayThreshold)}) discard;
    shade = coverage < ${f(water.shoreOverlayThreshold + water.shoreOverlayFoamWidth)}
      ? ${f(water.foamPaletteShade)} : ${f(water.depthPaletteShades[0])};
  } else if (vColor.x > 0.5) {
    vec2 pixel = floor(vUV * ${f(grid.texturePixelsPerTile)});
    vec2 local = floor(fract(vUV) * ${f(grid.texturePixelsPerTile)});
    vec2 bp = mod(pixel, ${f(bayerSide)});
    float dither = bayer[int(bp.y * ${f(bayerSide)} + bp.x)];
    float depth = vColor.x;
    float nearest = ${f(water.foamBandPixels)};
    float packed = floor(vColor.w + 0.5);
    float overlayFlags = floor(packed / ${f(shoreFlagBase)});
    bool adjacentOverlay = false;
    for (int i = 0; i < 4; i++) {
      float neighbor = mod(packed, 4.0);
      packed = floor(packed / 4.0);
      bool overlay = mod(overlayFlags, ${f(depthBase)}) > 0.5;
      overlayFlags = floor(overlayFlags / ${f(depthBase)});
      float distance = i == 0 ? local.x : i == 1 ? ${f(grid.texturePixelsPerTile - 1)} - local.x : i == 2 ? local.y : ${f(grid.texturePixelsPerTile - 1)} - local.y;
      if (distance < nearest && neighbor == 0.0) {
        nearest = distance;
        adjacentOverlay = overlay;
      }
    }
    bool foam = !adjacentOverlay && nearest < ${f(water.foamBandPixels)} &&
      dither < ${f(terrain.bayer4x4.length)} * (${f(water.foamBandPixels)} - nearest) / ${f(water.foamBandPixels)};
    shade = depth <= 2.0
      ? mix(${f(water.depthPaletteShades[0])}, ${f(water.depthPaletteShades[1])}, clamp(depth - 1.0, 0.0, 1.0))
      : mix(${f(water.depthPaletteShades[1])}, ${f(water.depthPaletteShades[2])}, clamp(depth - 2.0, 0.0, 1.0));
    shade += 0.5;
    if (abs(vColor.y) + abs(vColor.z) > 0.5) {
      float wave = mod(dot(pixel, vColor.yz) - floor(waterTime), ${f(water.wavePeriodPixels)});
      if (wave < ${f(water.waveWidthPixels)}) shade += 1.0;
    } else if (mod(pixel.x + 3.0 * pixel.y, ${f(water.wavePeriodPixels * 2)}) == 0.0) {
      shade += 1.0;
    }
    shade = floor(shade) + (dither < fract(shade) * ${f(terrain.bayer4x4.length)} ? 1.0 : 0.0);
    if (foam) shade = ${f(water.foamPaletteShade)};
  } else if (vColor.x > -2.5) {
    shade = vColor.x < -1.5 ? ${f(water.waterfallPaletteShade)} : ${f(water.rapidPaletteShade)};
    if (mod(floor(vUV.x) + floor(vUV.y) - floor(waterTime), ${f(water.wavePeriodPixels)}) < ${f(water.waveWidthPixels)}) shade += 2.0;
  }
  color = texture2D(waterPalette, vec2((shade + 0.5) / ${f(paletteWidth)}, 0.5));`;

const wgslVertexDefinitions = `
#ifndef UV1
attribute uv: vec2f;
#endif
#ifndef VERTEXCOLOR
attribute color: vec4f;
#endif
varying vWaterUV: vec2f;
varying vWaterColor: vec4f;`;

const wgslVertex = `
  vertexOutputs.vWaterUV = vertexInputs.uv;
  vertexOutputs.vWaterColor = vertexInputs.color;
  if (vertexInputs.color.x < -2.5) {
    let phase = fract(uniforms.waterTime + vertexInputs.color.y);
    positionUpdated.y += phase * ${f(sprayRise)};
    positionUpdated.x += vertexInputs.color.z * phase * ${f(sprayDrift)};
    positionUpdated.z += vertexInputs.color.w * phase * ${f(sprayDrift)};
  }`;

const wgslFragmentDefinitions = `
varying vWaterUV: vec2f;
varying vWaterColor: vec4f;
var waterPaletteSampler: sampler;
var waterPalette: texture_2d<f32>;
fn modulo(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }`;

const wgslFragment = `
  var shade = ${f(water.foamPaletteShade)};
  if (fragmentInputs.vWaterColor.x > -0.5 && fragmentInputs.vWaterColor.x < 0.5) {
    let local = fract(fragmentInputs.vWaterUV);
    let weight = abs(local - vec2f(0.5));
    let mask = floor(fragmentInputs.vWaterColor.y + 0.5);
    var horizontal = 1.0;
    var vertical = 3.0;
    if (local.x < 0.5) { horizontal = 0.0; }
    if (local.y < 0.5) { vertical = 2.0; }
    let diagonal = 4.0 + horizontal + (vertical - 2.0) * 2.0;
    let h = modulo(floor(mask / exp2(horizontal)), 2.0);
    let v = modulo(floor(mask / exp2(vertical)), 2.0);
    let d = modulo(floor(mask / exp2(diagonal)), 2.0);
    let coverage = h * weight.x * (1.0 - weight.y) +
      v * weight.y * (1.0 - weight.x) + d * weight.x * weight.y;
    if (coverage < ${f(water.shoreOverlayThreshold)}) { discard; }
    if (coverage < ${f(water.shoreOverlayThreshold + water.shoreOverlayFoamWidth)}) {
      shade = ${f(water.foamPaletteShade)};
    } else {
      shade = ${f(water.depthPaletteShades[0])};
    }
  } else if (fragmentInputs.vWaterColor.x > 0.5) {
    let pixel = floor(fragmentInputs.vWaterUV * ${f(grid.texturePixelsPerTile)});
    let local = floor(fract(fragmentInputs.vWaterUV) * ${f(grid.texturePixelsPerTile)});
    let bx = modulo(pixel.x, ${f(bayerSide)});
    let bz = modulo(pixel.y, ${f(bayerSide)});
    var pattern = array<f32, ${terrain.bayer4x4.length}>(${bayer});
    let dither = pattern[u32(bz * ${f(bayerSide)} + bx)];
    let depth = fragmentInputs.vWaterColor.x;
    var nearest = ${f(water.foamBandPixels)};
    var packed = floor(fragmentInputs.vWaterColor.w + 0.5);
    var overlayFlags = floor(packed / ${f(shoreFlagBase)});
    var adjacentOverlay = false;
    for (var i = 0; i < 4; i++) {
      let neighbor = modulo(packed, 4.0);
      packed = floor(packed / 4.0);
      let overlay = modulo(overlayFlags, ${f(depthBase)}) > 0.5;
      overlayFlags = floor(overlayFlags / ${f(depthBase)});
      var distance = local.x;
      if (i == 1) { distance = ${f(grid.texturePixelsPerTile - 1)} - local.x; }
      if (i == 2) { distance = local.y; }
      if (i == 3) { distance = ${f(grid.texturePixelsPerTile - 1)} - local.y; }
      if (distance < nearest && neighbor == 0.0) {
        nearest = distance;
        adjacentOverlay = overlay;
      }
    }
    let foam = !adjacentOverlay && nearest < ${f(water.foamBandPixels)} &&
      dither < ${f(terrain.bayer4x4.length)} * (${f(water.foamBandPixels)} - nearest) / ${f(water.foamBandPixels)};
    if (depth <= 2.0) {
      shade = mix(${f(water.depthPaletteShades[0])}, ${f(water.depthPaletteShades[1])}, clamp(depth - 1.0, 0.0, 1.0));
    } else {
      shade = mix(${f(water.depthPaletteShades[1])}, ${f(water.depthPaletteShades[2])}, clamp(depth - 2.0, 0.0, 1.0));
    }
    shade += 0.5;
    if (abs(fragmentInputs.vWaterColor.y) + abs(fragmentInputs.vWaterColor.z) > 0.5) {
      let wave = modulo(dot(pixel, fragmentInputs.vWaterColor.yz) - floor(uniforms.waterTime), ${f(water.wavePeriodPixels)});
      if (wave < ${f(water.waveWidthPixels)}) { shade += 1.0; }
    } else if (modulo(pixel.x + 3.0 * pixel.y, ${f(water.wavePeriodPixels * 2)}) == 0.0) {
      shade += 1.0;
    }
    shade = floor(shade) + select(0.0, 1.0, dither < fract(shade) * ${f(terrain.bayer4x4.length)});
    if (foam) { shade = ${f(water.foamPaletteShade)}; }
  } else if (fragmentInputs.vWaterColor.x > -2.5) {
    if (fragmentInputs.vWaterColor.x < -1.5) { shade = ${f(water.waterfallPaletteShade)}; }
    else { shade = ${f(water.rapidPaletteShade)}; }
    if (modulo(floor(fragmentInputs.vWaterUV.x) + floor(fragmentInputs.vWaterUV.y) - floor(uniforms.waterTime), ${f(water.wavePeriodPixels)}) < ${f(water.waveWidthPixels)}) { shade += 2.0; }
  }
  color = textureSample(waterPalette, waterPaletteSampler, vec2f((shade + 0.5) / ${f(paletteWidth)}, 0.5));`;

class WaterPalettePlugin extends MaterialPluginBase {
  time = 0;

  constructor(
    material: StandardMaterial,
    private readonly texture: RawTexture,
  ) {
    super(
      material,
      "water-palette",
      GAME_CONSTANTS.graphics.shadowPluginPriority - 1,
      {},
      true,
      true,
    );
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override getAttributes(attributes: string[]): void {
    for (const kind of [VertexBuffer.UVKind, VertexBuffer.ColorKind]) {
      if (!attributes.includes(kind)) attributes.push(kind);
    }
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("waterPalette");
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string }[];
    vertex: string;
    fragment: string;
  } {
    return {
      ubo: [{ name: "waterTime", size: 1, type: "float" }],
      vertex: "uniform float waterTime;",
      fragment: "uniform float waterTime;",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    uniformBuffer.updateFloat("waterTime", this.time);
    uniformBuffer.setTexture("waterPalette", this.texture);
  }

  override getCustomCode(
    type: string,
    language: ShaderLanguage,
  ): Record<string, string> | null {
    const webGpu = language === ShaderLanguage.WGSL;
    if (type === "vertex") {
      return {
        CUSTOM_VERTEX_DEFINITIONS: webGpu
          ? wgslVertexDefinitions
          : glslVertexDefinitions,
        CUSTOM_VERTEX_UPDATE_POSITION: webGpu ? wgslVertex : glslVertex,
      };
    }
    if (type === "fragment") {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: webGpu
          ? wgslFragmentDefinitions
          : glslFragmentDefinitions,
        CUSTOM_FRAGMENT_BEFORE_FOG: webGpu ? wgslFragment : glslFragment,
      };
    }
    return null;
  }
}

export function createWaterMaterial(
  scene: Scene,
  art: TerrainArt,
): {
  material: StandardMaterial;
  texture: RawTexture;
  setTime(time: number): void;
} {
  const colors = waterPaletteColors(art.palette);
  const texture = RawTexture.CreateRGBATexture(
    colors,
    paletteWidth,
    1,
    scene,
    false,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  const material = new StandardMaterial("water-material", scene);
  material.backFaceCulling = false;
  setInfoRole(material, "water");
  const water = new WaterPalettePlugin(material, texture);
  receiveTerrainShadows(material, false, true);
  return {
    material,
    texture,
    setTime: (time) => {
      water.time = time;
    },
  };
}

export function waterPaletteColors(paletteColors: Uint8Array): Uint8Array {
  if (paletteColors.length !== palette.coreColorCount * 4) {
    throw new RangeError("Invalid water palette.");
  }
  const start = palette.waterRampIndex * paletteWidth * 4;
  return paletteColors.slice(start, start + paletteWidth * 4);
}
