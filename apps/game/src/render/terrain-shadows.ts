import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

const hillShadePlugins = new Set<BakedTerrainShadowPlugin>();
let hillShadeEnabled = false;

function shaderFloat(value: number): string {
  return value.toFixed(6);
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

  override getCustomCode(
    type: string,
    language: ShaderLanguage,
  ): Record<string, string> | null {
    if (type !== "fragment") return null;
    // Keep palette-baked lighting unchanged and apply only the sun's shadow factor.
    return {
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
): void {
  material.disableLighting = false;
  new BakedTerrainShadowPlugin(material, hillShade);
}

export interface ShadowCasters {
  add(mesh: AbstractMesh): void;
  remove(mesh: AbstractMesh): void;
}

export class TerrainShadows implements ShadowCasters {
  private readonly sun: DirectionalLight;
  private readonly casters = new Set<AbstractMesh>();
  private generator: ShadowGenerator | undefined;

  constructor(
    scene: Scene,
    private mapSize: number,
  ) {
    const direction = Vector3.FromArray(GAME_CONSTANTS.terrain.lightDirection)
      .negate()
      .normalize();
    this.sun = new DirectionalLight("terrain-sun", direction, scene);
    this.sun.autoCalcShadowZBounds = true;
  }

  setMapSize(mapSize: number): void {
    if (this.mapSize === mapSize) return;
    this.mapSize = mapSize;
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
    generator.normalBias = GAME_CONSTANTS.graphics.shadowNormalBias;
    generator.setDarkness(GAME_CONSTANTS.graphics.shadowDarkness);
    const map = generator.getShadowMap();
    if (!map) throw new Error("Terrain shadow map was not created.");
    map.updateSamplingMode(Texture.NEAREST_SAMPLINGMODE);
    for (const mesh of this.casters) generator.addShadowCaster(mesh, false);
    this.generator = generator;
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

  update(target: Vector3, distance: number): void {
    this.sun.position.copyFrom(
      target.subtract(this.sun.direction.scale(distance)),
    );
  }

  dispose(): void {
    setHillShadeEnabled(false);
    this.generator?.dispose();
    this.sun.dispose();
    this.casters.clear();
  }
}
