/** createInfoWhite: white world of information layers, a material plugin with a uniform mix. */
// spec: 38#белый-мир
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

/**
 * How a material turns into the white world. `overlay` keeps its own colors:
 * information drawn over the world must stay colored.
 */
export type InfoRole =
  "surface" | "road" | "water" | "silhouette" | "building" | "overlay";

const ROLE_CODES: Record<InfoRole, number> = {
  surface: 0,
  road: 1,
  water: 2,
  silhouette: 3,
  building: 4,
  overlay: 5,
};

export function setInfoRole(material: Material, role: InfoRole): void {
  material.metadata = { ...material.metadata, infoRole: role };
}

/** Gradient colors of the shadow, the midtone and the light, as `#rrggbb`. */
export type InfoColors = readonly [string, string, string];

const toHex = (rgb: readonly [number, number, number]) =>
  Color3.FromInts(...rgb).toHexString();

export const INFO_COLORS: InfoColors = [
  toHex(GAME_CONSTANTS.infoLayers.shadowColorRgb),
  toHex(GAME_CONSTANTS.infoLayers.midColorRgb),
  toHex(GAME_CONSTANTS.infoLayers.lightColorRgb),
];

interface State {
  mix: number;
  colors: [Color3, Color3, Color3];
  setup?: (material: StandardMaterial) => void;
}

const states = new WeakMap<Scene, State>();
const compiled = new WeakSet<Material>();
const PLUGIN_NAME = "info-white";

/** Current share (0…1) of the white world in the scene. */
export function infoWhiteMix(scene: Scene): number {
  return states.get(scene)?.mix ?? 0;
}

/**
 * Compiles the shader of a material that is first drawn only in the white world,
 * so switching it on does not hitch.
 */
export function prewarmForInfoWhite(
  material: StandardMaterial,
  mesh: AbstractMesh,
): void {
  const state = states.get(material.getScene());
  if (!state || compiled.has(material)) return;
  compiled.add(material);
  state.setup?.(material);
  // A mesh disposed while compiling only means the next one compiles on draw.
  void material
    .forceCompilationAsync(mesh)
    .catch(() => compiled.delete(material));
}

const f = (value: number) => value.toFixed(6);

function fragmentCode(language: ShaderLanguage): string {
  const {
    backFaceTone,
    flatTone,
    shadowTone,
    silhouetteTone,
    waterTone,
    roadToneStep,
    baseTone,
  } = GAME_CONSTANTS.infoLayers;
  const sun = Vector3.FromArray(GAME_CONSTANTS.terrain.lightDirection)
    .normalize()
    .asArray()
    .map(f)
    .join(", ");
  const darkness = GAME_CONSTANTS.graphics.shadowDarkness;
  const wgsl = language === ShaderLanguage.WGSL;
  const float = wgsl ? "let" : "float";
  const floatVar = wgsl ? "var" : "float";
  const vec3 = wgsl ? "let" : "vec3";
  const vec3Var = wgsl ? "var" : "vec3";
  const vec3Type = wgsl ? "vec3f" : "vec3";
  const u = wgsl ? "uniforms." : "";
  const vertexAlpha = wgsl ? "fragmentInputs.vColor.a" : "vColor.a";
  const batchAlpha = wgsl ? "fragmentInputs.infoAlpha" : "infoAlpha";
  // The alpha of a building batch holds `slot + fade / 2` (see BuildingLayer).
  const buildingFade = `clamp((${batchAlpha} - floor(${batchAlpha} + 0.25)) * 2., 0., 1.)`;
  const role = (name: InfoRole) =>
    `abs(infoRole - ${f(ROLE_CODES[name])}) < 0.5`;
  return `if (${u}infoParams.x > 0.) {
${float} infoRole = ${u}infoParams.y;
${vec3} infoSun = ${vec3Type}(${sun});
${float} infoNdl = dot(normalW, infoSun);
${floatVar} infoFace = mix(${f(backFaceTone)}, ${f(flatTone)}, clamp(infoNdl / infoSun.y, 0., 1.));
if (infoNdl > infoSun.y) { infoFace = mix(${f(flatTone)}, 1., clamp((infoNdl - infoSun.y) / (1. - infoSun.y), 0., 1.)); }
if (${role("silhouette")}) { infoFace = ${f(silhouetteTone)}; }
if (${role("water")}) { infoFace = ${f(waterTone)}; }
${floatVar} infoShade = 0.;
if (numLights > 0.) { infoShade = clamp((1. - aggShadow) * numLights / ${f(1 - darkness)}, 0., 1.); }
${floatVar} infoTone = min(infoFace, mix(1., ${f(shadowTone)}, infoShade));
if (${role("road")}) { infoTone -= ${f(roadToneStep)}; }
#ifdef VERTEXCOLOR
if (${role("building")}) { infoTone = min(infoTone, mix(${f(baseTone)}, 1., ${buildingFade})); }
if (${role("silhouette")} && ${vertexAlpha} < 0.75) { discard; }
#endif
${vec3Var} infoColor = mix(${u}infoShadowColor, ${u}infoMidColor, clamp(infoTone * 2., 0., 1.));
if (infoTone > 0.5) { infoColor = mix(${u}infoMidColor, ${u}infoLightColor, clamp(infoTone * 2. - 1., 0., 1.)); }
color = ${wgsl ? "vec4f" : "vec4"}(mix(color.rgb, infoColor, ${u}infoParams.x), color.a);
}\n`;
}

class InfoWhitePlugin extends MaterialPluginBase {
  constructor(
    material: Material,
    private readonly state: State,
  ) {
    // After the outer fog ring: the white world replaces its color too.
    super(
      material,
      PLUGIN_NAME,
      GAME_CONSTANTS.graphics.shadowPluginPriority + 3,
      {},
      true,
      true,
    );
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override getUniforms() {
    return {
      ubo: [
        { name: "infoParams", size: 4, type: "vec4" },
        { name: "infoShadowColor", size: 3, type: "vec3" },
        { name: "infoMidColor", size: 3, type: "vec3" },
        { name: "infoLightColor", size: 3, type: "vec3" },
      ],
      fragment: `uniform vec4 infoParams;
uniform vec3 infoShadowColor;
uniform vec3 infoMidColor;
uniform vec3 infoLightColor;`,
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    const role: InfoRole = this._material.metadata?.infoRole ?? "surface";
    buffer.updateFloat4(
      "infoParams",
      role === "overlay" ? 0 : this.state.mix,
      ROLE_CODES[role],
      0,
      0,
    );
    const [shadow, mid, light] = this.state.colors;
    buffer.updateColor3("infoShadowColor", shadow);
    buffer.updateColor3("infoMidColor", mid);
    buffer.updateColor3("infoLightColor", light);
  }

  override getCustomCode(
    type: string,
    language: ShaderLanguage,
  ): Record<string, string> | null {
    // Babylon keeps `vColor.a` at 1 for meshes without vertex transparency, so
    // the raw alpha of the vertex travels in its own varying.
    const wgsl = language === ShaderLanguage.WGSL;
    const declaration = `#ifdef VERTEXCOLOR
varying ${wgsl ? "infoAlpha: f32" : "float infoAlpha"};
#endif
`;
    if (type === "vertex")
      return {
        CUSTOM_VERTEX_DEFINITIONS: declaration,
        CUSTOM_VERTEX_MAIN_END: `#ifdef VERTEXCOLOR
${wgsl ? "vertexOutputs.infoAlpha = vertexInputs.color.a" : "infoAlpha = color.a"};
#endif
`,
      };
    if (type !== "fragment") return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: declaration,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: fragmentCode(language),
    };
  }
}

function createPlugin(material: Material): InfoWhitePlugin | null {
  if (!(material instanceof StandardMaterial)) return null;
  const state = states.get(material.getScene());
  return state ? new InfoWhitePlugin(material, state) : null;
}

export interface InfoWhiteController {
  /** Requested state; the colors reach it over the transition. */
  readonly enabled: boolean;
  readonly mix: number;
  setEnabled(enabled: boolean, now?: number): void;
  /** Advances the transition; call every rendered frame. */
  update(now?: number): void;
  setColors(colors: InfoColors): void;
  /**
   * Adds the plugins that otherwise join a material only before its first frame:
   * a shader compiled ahead without them cannot accept them later.
   */
  setPrewarmSetup(setup: (material: StandardMaterial) => void): void;
  /** Runs for changes of the requested state, to switch geometry. */
  onChange(listener: (enabled: boolean) => void): void;
}

export function prefersReducedMotion(): boolean {
  return (
    globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  );
}

/**
 * Prepares the white world of a scene. Call before the world materials are
 * created: their shaders then contain the plugin from the first compilation.
 */
export function createInfoWhite(
  scene: Scene,
  reducedMotion: () => boolean = prefersReducedMotion,
): InfoWhiteController {
  const hex = (colors: InfoColors) =>
    colors.map((color) => Color3.FromHexString(color)) as State["colors"];
  const state: State = { mix: 0, colors: hex(INFO_COLORS) };
  states.set(scene, state);
  // Babylon forgets registrations when an engine is disposed: register each time.
  RegisterMaterialPlugin(PLUGIN_NAME, createPlugin);
  for (const material of scene.materials) createPlugin(material);
  const listeners: ((enabled: boolean) => void)[] = [];
  let enabled = false;
  let last = 0;
  let background: Color4 | undefined;
  const paintBackground = () => {
    if (!background) return;
    if (state.mix === 0 && !enabled) {
      scene.clearColor = background;
      background = undefined;
      return;
    }
    const light = state.colors[2];
    scene.clearColor = Color4.Lerp(
      background,
      new Color4(light.r, light.g, light.b, background.a),
      state.mix,
    );
  };
  const setMix = (mix: number) => {
    state.mix = mix;
    paintBackground();
  };
  return {
    get enabled() {
      return enabled;
    },
    get mix() {
      return state.mix;
    },
    setEnabled(next, now = performance.now()) {
      if (next === enabled) return;
      enabled = next;
      last = now;
      background ??= scene.clearColor.clone();
      if (reducedMotion()) setMix(next ? 1 : 0);
      else paintBackground();
      for (const listener of listeners) listener(next);
    },
    update(now = performance.now()) {
      const target = enabled ? 1 : 0;
      if (state.mix === target) return;
      const step =
        Math.max(0, now - last) / GAME_CONSTANTS.infoLayers.transitionMs;
      last = now;
      setMix(
        enabled ? Math.min(1, state.mix + step) : Math.max(0, state.mix - step),
      );
    },
    setColors(colors) {
      state.colors = hex(colors);
      paintBackground();
    },
    setPrewarmSetup(setup) {
      state.setup = setup;
    },
    onChange(listener) {
      listeners.push(listener);
    },
  };
}
