import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { TerrainArt } from "./terrain-material";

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

const glslVertex = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 color;
uniform mat4 worldViewProjection;
uniform float waterTime;
varying vec2 vUV;
varying vec4 vColor;
void main(void) {
  vec3 p = position;
  if (color.x < -2.5) {
    float phase = fract(waterTime + color.y);
    p.y += phase * ${f(sprayRise)};
    p.xz += color.zw * phase * ${f(sprayDrift)};
  }
  gl_Position = worldViewProjection * vec4(p, 1.0);
  vUV = uv;
  vColor = color;
}`;

const glslFragment = `
precision highp float;
varying vec2 vUV;
varying vec4 vColor;
uniform float waterTime;
uniform sampler2D waterPalette;
const float bayer[${terrain.bayer4x4.length}] = float[${terrain.bayer4x4.length}](${bayer});
void main(void) {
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
    float depth = floor(vColor.x + 0.5);
    float nearest = ${f(water.transitionBandPixels)};
    float adjacent = depth;
    float packed = floor(vColor.w + 0.5);
    float overlayFlags = floor(packed / ${f(shoreFlagBase)});
    bool adjacentOverlay = false;
    for (int i = 0; i < 4; i++) {
      float neighbor = mod(packed, 4.0);
      packed = floor(packed / 4.0);
      bool overlay = mod(overlayFlags, ${f(depthBase)}) > 0.5;
      overlayFlags = floor(overlayFlags / ${f(depthBase)});
      float distance = i == 0 ? local.x : i == 1 ? ${f(grid.texturePixelsPerTile - 1)} - local.x : i == 2 ? local.y : ${f(grid.texturePixelsPerTile - 1)} - local.y;
      if (distance < nearest && neighbor != depth) {
        nearest = distance;
        adjacent = neighbor;
        adjacentOverlay = overlay;
      }
    }
    bool foam = adjacent == 0.0 && !adjacentOverlay && nearest < ${f(water.foamBandPixels)} &&
      dither < ${f(terrain.bayer4x4.length)} * (${f(water.foamBandPixels)} - nearest) / ${f(water.foamBandPixels)};
    if (adjacent > 0.0 && nearest < ${f(water.transitionBandPixels)} &&
        dither < ${f(terrain.bayer4x4.length / 2)} * (${f(water.transitionBandPixels)} - nearest) / ${f(water.transitionBandPixels)}) {
      depth = adjacent;
    }
    shade = depth < 1.5 ? ${f(water.depthPaletteShades[0])} : depth < 2.5 ? ${f(water.depthPaletteShades[1])} : ${f(water.depthPaletteShades[2])};
    shade += dither < ${f(terrain.bayer4x4.length / 2)} ? 1.0 : 0.0;
    if (abs(vColor.y) + abs(vColor.z) > 0.5) {
      float wave = mod(dot(pixel, vColor.yz) - floor(waterTime), ${f(water.wavePeriodPixels)});
      if (wave < ${f(water.waveWidthPixels)}) shade += 1.0;
    } else if (mod(pixel.x + 3.0 * pixel.y, ${f(water.wavePeriodPixels * 2)}) == 0.0) {
      shade += 1.0;
    }
    if (foam) shade = ${f(water.foamPaletteShade)};
  } else if (vColor.x > -2.5) {
    shade = vColor.x < -1.5 ? ${f(water.waterfallPaletteShade)} : ${f(water.rapidPaletteShade)};
    if (mod(floor(vUV.x) + floor(vUV.y) - floor(waterTime), ${f(water.wavePeriodPixels)}) < ${f(water.waveWidthPixels)}) shade += 2.0;
  }
  gl_FragColor = texture2D(waterPalette, vec2((shade + 0.5) / ${f(paletteWidth)}, 0.5));
}`;

const wgslVertex = `
attribute position: vec3f;
attribute uv: vec2f;
attribute color: vec4f;
uniform worldViewProjection: mat4x4f;
uniform waterTime: f32;
varying vUV: vec2f;
varying vColor: vec4f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  var p = vertexInputs.position;
  if (vertexInputs.color.x < -2.5) {
    let phase = fract(uniforms.waterTime + vertexInputs.color.y);
    p.y += phase * ${f(sprayRise)};
    p.x += vertexInputs.color.z * phase * ${f(sprayDrift)};
    p.z += vertexInputs.color.w * phase * ${f(sprayDrift)};
  }
  vertexOutputs.position = uniforms.worldViewProjection * vec4f(p, 1.0);
  vertexOutputs.vUV = vertexInputs.uv;
  vertexOutputs.vColor = vertexInputs.color;
}`;

const wgslFragment = `
varying vUV: vec2f;
varying vColor: vec4f;
uniform waterTime: f32;
var waterPaletteSampler: sampler;
var waterPalette: texture_2d<f32>;
fn modulo(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  var shade = ${f(water.foamPaletteShade)};
  if (input.vColor.x > -0.5 && input.vColor.x < 0.5) {
    let local = fract(input.vUV);
    let weight = abs(local - vec2f(0.5));
    let mask = floor(input.vColor.y + 0.5);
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
  } else if (input.vColor.x > 0.5) {
    let pixel = floor(input.vUV * ${f(grid.texturePixelsPerTile)});
    let local = floor(fract(input.vUV) * ${f(grid.texturePixelsPerTile)});
    let bx = modulo(pixel.x, ${f(bayerSide)});
    let bz = modulo(pixel.y, ${f(bayerSide)});
    var pattern = array<f32, ${terrain.bayer4x4.length}>(${bayer});
    let dither = pattern[u32(bz * ${f(bayerSide)} + bx)];
    var depth = floor(input.vColor.x + 0.5);
    var nearest = ${f(water.transitionBandPixels)};
    var adjacent = depth;
    var packed = floor(input.vColor.w + 0.5);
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
      if (distance < nearest && neighbor != depth) {
        nearest = distance;
        adjacent = neighbor;
        adjacentOverlay = overlay;
      }
    }
    let foam = adjacent == 0.0 && !adjacentOverlay && nearest < ${f(water.foamBandPixels)} &&
      dither < ${f(terrain.bayer4x4.length)} * (${f(water.foamBandPixels)} - nearest) / ${f(water.foamBandPixels)};
    if (adjacent > 0.0 && nearest < ${f(water.transitionBandPixels)} &&
        dither < ${f(terrain.bayer4x4.length / 2)} * (${f(water.transitionBandPixels)} - nearest) / ${f(water.transitionBandPixels)}) {
      depth = adjacent;
    }
    if (depth < 1.5) { shade = ${f(water.depthPaletteShades[0])}; }
    else if (depth < 2.5) { shade = ${f(water.depthPaletteShades[1])}; }
    else { shade = ${f(water.depthPaletteShades[2])}; }
    if (dither < ${f(terrain.bayer4x4.length / 2)}) { shade += 1.0; }
    if (abs(input.vColor.y) + abs(input.vColor.z) > 0.5) {
      let wave = modulo(dot(pixel, input.vColor.yz) - floor(uniforms.waterTime), ${f(water.wavePeriodPixels)});
      if (wave < ${f(water.waveWidthPixels)}) { shade += 1.0; }
    } else if (modulo(pixel.x + 3.0 * pixel.y, ${f(water.wavePeriodPixels * 2)}) == 0.0) {
      shade += 1.0;
    }
    if (foam) { shade = ${f(water.foamPaletteShade)}; }
  } else if (input.vColor.x > -2.5) {
    if (input.vColor.x < -1.5) { shade = ${f(water.waterfallPaletteShade)}; }
    else { shade = ${f(water.rapidPaletteShade)}; }
    if (modulo(floor(input.vUV.x) + floor(input.vUV.y) - floor(uniforms.waterTime), ${f(water.wavePeriodPixels)}) < ${f(water.waveWidthPixels)}) { shade += 2.0; }
  }
  fragmentOutputs.color = textureSample(waterPalette, waterPaletteSampler, vec2f((shade + 0.5) / ${f(paletteWidth)}, 0.5));
}`;

export function createWaterMaterial(
  scene: Scene,
  art: TerrainArt,
): { material: ShaderMaterial; texture: RawTexture } {
  const start = (palette.coreColorCount - paletteWidth) * 4;
  const colors = art.palette.slice(start);
  if (colors.length !== paletteWidth * 4) {
    throw new RangeError("Invalid water palette.");
  }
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
  const webGpu = scene.getEngine().isWebGPU;
  const material = new ShaderMaterial(
    "water-material",
    scene,
    {
      vertexSource: webGpu ? wgslVertex : glslVertex,
      fragmentSource: webGpu ? wgslFragment : glslFragment,
    },
    {
      attributes: ["position", "uv", "color"],
      uniforms: ["worldViewProjection", "waterTime"],
      samplers: ["waterPalette"],
      shaderLanguage: webGpu ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    },
  );
  material.backFaceCulling = false;
  material.setTexture("waterPalette", texture);
  material.setFloat("waterTime", 0);
  return { material, texture };
}
