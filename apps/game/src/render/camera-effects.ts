import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Effect } from "@babylonjs/core/Materials/effect.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

const graphics = GAME_CONSTANTS.graphics;

function smooth(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export function cameraEffect(height: number, start: number) {
  const haze =
    graphics.hazeMaxOpacity *
    smooth((height - start) / graphics.hazeRiseMeters);
  const blur =
    graphics.tiltShiftRadiusRatio *
    smooth(
      (graphics.tiltShiftEndMeters - height) /
        (graphics.tiltShiftEndMeters - GAME_CONSTANTS.grid.metersPerTile),
    );
  return haze || blur ? { haze, blur } : undefined;
}

Effect.ShadersStore["cityAtmospherePixelShader"] = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform float haze;
uniform vec2 radius;
void main() {
  vec4 color = texture2D(textureSampler, vUV);
  float band = smoothstep(0.15, 0.5, abs(vUV.y - 0.5));
  // WebGPU requires uniform control flow around implicit-LOD texture reads.
  // In the focus band the radius is zero, so every tap samples the center.
  if (radius.y > 0.0) {
    vec2 d = radius * band;
    vec4 sum = color * 4.0;
    for (int i = 0; i < 8; ++i) {
      float angle = float(i) * 0.78539816;
      vec2 offset = vec2(cos(angle), sin(angle)) * d;
      sum += texture2D(textureSampler, vUV + offset * 0.5) * 2.0;
      sum += texture2D(textureSampler, vUV + offset);
    }
    color = sum / 28.0;
  }
  color.rgb = mix(color.rgb, vec3(0.82, 0.89, 0.96), haze * (0.65 + 0.35 * vUV.y));
  gl_FragColor = color;
}`;

export function createCameraPass(camera: Camera, msaa: boolean) {
  const pass = new PostProcess(
    "cityAtmosphere",
    "cityAtmosphere",
    ["haze", "radius"],
    null,
    1,
    camera,
    Texture.BILINEAR_SAMPLINGMODE,
  );
  pass.samples = msaa ? graphics.msaaSamples : 1;
  const state = { amount: { haze: 0, blur: 0 } };
  pass.onApply = (effect) => {
    const { haze, blur } = state.amount;
    effect.setFloat("haze", haze);
    effect.setFloat2("radius", (blur * pass.height) / pass.width, blur);
  };
  return state;
}
