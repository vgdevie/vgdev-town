import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { propCatalogEntry } from "../../../../assets/props/catalog.mts";
import { createPropModel } from "./prop-model";
import { createPropBillboard } from "./prop-billboard";
import { createTreeFoliageTexture } from "./tree-foliage";

/** Shared catalog templates for procedural nature instances. */
export class NaturePropTemplates {
  private readonly models = new Map<string, readonly [Mesh, Mesh, Mesh]>();
  private readonly materials = new Map<"flat" | "foliage", StandardMaterial>();

  constructor(private readonly scene: Scene) {}

  get(prop: string): readonly [Mesh, Mesh, Mesh] {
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
      models = [detailed, simplified, createPropBillboard(simplified)];
      this.models.set(prop, models);
    }
    return models;
  }

  dispose(): void {
    for (const [detailed, simplified, billboard] of this.models.values()) {
      detailed.dispose();
      simplified.dispose();
      billboard.dispose(false, true);
    }
    this.models.clear();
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
