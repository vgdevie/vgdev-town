import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { propCatalogEntry } from "../../../../assets/props/catalog.mts";
import { createPropModel } from "./prop-model";
import { NatureBillboardAtlas } from "./nature-billboards";
import { createTreeFoliageTexture } from "./tree-foliage";

/** Shared catalog templates for procedural nature instances. */
export class NaturePropTemplates {
  private readonly models = new Map<string, readonly [Mesh, Mesh]>();
  private readonly materials = new Map<"flat" | "foliage", StandardMaterial>();
  private atlas: NatureBillboardAtlas | undefined;

  constructor(
    private readonly scene: Scene,
    private readonly props: readonly string[],
  ) {}

  get(prop: string): readonly [Mesh, Mesh] {
    let models = this.models.get(prop);
    if (!models) {
      const definition = propCatalogEntry(prop);
      if (!definition) throw new Error(`Unknown nature prop: ${prop}`);
      const detailed = createPropModel(this.scene, definition, 0);
      const simplified = createPropModel(this.scene, definition, 1);
      detailed.material = this.material(
        definition.category === "tree" ? "foliage" : "flat",
      );
      simplified.material = this.material("flat");
      models = [detailed, simplified];
      this.models.set(prop, models);
    }
    return models;
  }

  /** Far silhouettes of every nature prop, baked from the simplified models. */
  billboards(): NatureBillboardAtlas {
    this.atlas ??= new NatureBillboardAtlas(
      this.scene,
      this.props.map((prop) => [prop, this.get(prop)[1]] as const),
    );
    return this.atlas;
  }

  dispose(): void {
    for (const [detailed, simplified] of this.models.values()) {
      detailed.dispose();
      simplified.dispose();
    }
    this.models.clear();
    this.atlas?.dispose();
    this.atlas = undefined;
    for (const material of this.materials.values())
      material.dispose(false, true);
    this.materials.clear();
  }

  private material(kind: "flat" | "foliage"): StandardMaterial {
    let material = this.materials.get(kind);
    if (!material) {
      material = new StandardMaterial(`nature-props-${kind}`, this.scene);
      material.diffuseColor = Color3.White();
      material.specularColor = Color3.Black();
      material.linkEmissiveWithDiffuse = true;
      material.emissiveColor = Color3.White().scale(
        GAME_CONSTANTS.vegetation.natureAmbientFraction,
      );
      if (kind === "foliage")
        material.diffuseTexture = createTreeFoliageTexture(this.scene);
      this.materials.set(kind, material);
    }
    return material;
  }
}
