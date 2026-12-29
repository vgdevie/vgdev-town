/** Material plugin and blend factor for dithered cross-fading between building LODs. */
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

export class BuildingLodDither extends MaterialPluginBase {
  constructor(
    material: StandardMaterial,
    private readonly blend: { fraction: number },
    private readonly far: boolean,
  ) {
    super(
      material,
      "building-lod-dither",
      GAME_CONSTANTS.graphics.shadowPluginPriority + 2,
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
      ubo: [{ name: "buildingLodBlend", size: 1, type: "float" }],
      fragment: "uniform float buildingLodBlend;",
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    buffer.updateFloat("buildingLodBlend", this.blend.fraction);
  }

  override getCustomCode(type: string, language: ShaderLanguage) {
    if (type !== "fragment") return null;
    const bayer = GAME_CONSTANTS.terrain.bayer4x4;
    const values = bayer.map((value) => value.toFixed(1)).join(", ");
    const side = Math.sqrt(bayer.length).toFixed(1);
    const levels = bayer.length.toFixed(1);
    const compare = this.far ? ">=" : "<";
    return {
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR:
        language === ShaderLanguage.WGSL
          ? `let lodCell = floor(fragmentInputs.position.xy) % ${side};
var lodPattern = array<f32, ${bayer.length}>(${values});
if (lodPattern[u32(lodCell.y * ${side} + lodCell.x)] ${compare} uniforms.buildingLodBlend * ${levels}) { discard; }\n`
          : `vec2 lodCell = mod(floor(gl_FragCoord.xy), ${side});
const float lodPattern[${bayer.length}] = float[${bayer.length}](${values});
if (lodPattern[int(lodCell.y * ${side} + lodCell.x)] ${compare} buildingLodBlend * ${levels}) { discard; }\n`,
    };
  }
}

export function buildingLodBlend(height: number, threshold: number): number {
  const start = threshold * (1 - GAME_CONSTANTS.building.lodHysteresisFraction);
  return Math.max(0, Math.min(1, (height - start) / (threshold - start)));
}
