/** attachFogRing: material plugin that dithers scenery into fog outside the playable bounds. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, type WorldBounds } from "@vgdev/shared";

class FogRingPlugin extends MaterialPluginBase {
  constructor(
    material: StandardMaterial,
    private readonly bounds: WorldBounds,
    private readonly origin: { x: number; z: number },
  ) {
    super(
      material,
      "fog-ring",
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
      ubo: [{ name: "fogPlayableBounds", size: 4, type: "vec4" }],
      fragment: "uniform vec4 fogPlayableBounds;",
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    buffer.updateFloat4(
      "fogPlayableBounds",
      this.bounds.minX * tile - this.origin.x,
      this.bounds.minZ * tile - this.origin.z,
      (this.bounds.maxX + 1) * tile - this.origin.x,
      (this.bounds.maxZ + 1) * tile - this.origin.z,
    );
  }

  override getCustomCode(type: string, language: ShaderLanguage) {
    if (type !== "fragment") return null;
    const color = Color3.FromInts(...GAME_CONSTANTS.graphics.fogColorRgb);
    const rgb = color
      .asArray()
      .map((n) => n.toFixed(8))
      .join(", ");
    const width = (
      GAME_CONSTANTS.mapGenerator.fogRingChunks *
      GAME_CONSTANTS.grid.metersPerChunkEdge
    ).toFixed(1);
    const bayer = GAME_CONSTANTS.terrain.bayer4x4;
    const pattern = bayer.map((n) => n.toFixed(1)).join(", ");
    const patternSide = Math.sqrt(bayer.length).toFixed(1);
    const levels = bayer.length.toFixed(1);
    const texel = GAME_CONSTANTS.grid.metersPerPixel.toFixed(4);
    return {
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR:
        language === ShaderLanguage.WGSL
          ? `let fogOutside = max(uniforms.fogPlayableBounds.xy - fragmentInputs.vPositionW.xz, fragmentInputs.vPositionW.xz - uniforms.fogPlayableBounds.zw);
let fogLevel = smoothstep(0., ${width}, max(fogOutside.x, fogOutside.y)) * ${levels};
let fogCell = floor(fract(floor((fragmentInputs.vPositionW.xz - uniforms.fogPlayableBounds.xy) / ${texel}) / ${patternSide}) * ${patternSide});
var fogPattern = array<f32, ${bayer.length}>(${pattern});
let fogAmount = (floor(fogLevel) + select(0., 1., fract(fogLevel) * ${levels} > fogPattern[u32(fogCell.y * ${patternSide} + fogCell.x)])) / ${levels};
color = vec4f(mix(color.rgb, vec3f(${rgb}), fogAmount), mix(color.a, 1., fogAmount));\n`
          : `vec2 fogOutside = max(fogPlayableBounds.xy - vPositionW.xz, vPositionW.xz - fogPlayableBounds.zw);
float fogLevel = smoothstep(0., ${width}, max(fogOutside.x, fogOutside.y)) * ${levels};
vec2 fogCell = floor(fract(floor((vPositionW.xz - fogPlayableBounds.xy) / ${texel}) / ${patternSide}) * ${patternSide});
const float fogPattern[${bayer.length}] = float[${bayer.length}](${pattern});
float fogAmount = (floor(fogLevel) + (fract(fogLevel) * ${levels} > fogPattern[int(fogCell.y * ${patternSide} + fogCell.x)] ? 1. : 0.)) / ${levels};
color = vec4(mix(color.rgb, vec3(${rgb}), fogAmount), mix(color.a, 1., fogAmount));\n`,
    };
  }
}

export function attachFogRing(scene: Scene, bounds: WorldBounds) {
  const origin = { x: 0, z: 0 };
  const attached = new WeakSet<StandardMaterial>();
  const attach = (material: Scene["materials"][number]) => {
    if (material instanceof StandardMaterial && !attached.has(material)) {
      attached.add(material);
      new FogRingPlugin(material, bounds, origin);
    }
  };
  scene.materials.forEach(attach);
  // Babylon defers addition notifications; existing materials can be reported again.
  const pending = new Set<Scene["materials"][number]>();
  const observer = scene.onNewMaterialAddedObservable.add((material) => {
    pending.add(material);
  });
  const beforeRender = scene.onBeforeRenderObservable.add(() => {
    for (const material of pending) attach(material);
    pending.clear();
  });
  scene.onDisposeObservable.addOnce(() => {
    scene.onNewMaterialAddedObservable.remove(observer);
    scene.onBeforeRenderObservable.remove(beforeRender);
    pending.clear();
  });
  return {
    attachMaterial: attach,
    setOrigin(x: number, z: number) {
      origin.x = x;
      origin.z = z;
    },
  };
}
