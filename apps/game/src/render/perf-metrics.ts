/** Categorizes active meshes and counts drawn entries and instances for diagnostics. */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

export const MESH_CATEGORIES = [
  "terrain",
  "borders",
  "roads",
  "walls",
  "water",
  "nature",
  "nature_far",
  "buildings",
  "buildings_lod2",
  "lot_props",
  "lot_vehicles",
  "vehicles",
  "other",
] as const;

export type MeshCategory = (typeof MESH_CATEGORIES)[number];

const NAME_RULES: readonly (readonly [RegExp, MeshCategory])[] = [
  [/^vehicles-/, "vehicles"],
  [/^nature-billboards-/, "nature_far"],
  [/^nature-/, "nature"],
  [/^chunk-border-/, "borders"],
  [/^chunk-/, "terrain"],
  [/^(roads|bridgeSurface)-/, "roads"],
  [/^(walls|roadBarriers|bridgeBarriers|bridgeStructure)-/, "walls"],
  [/^water-/, "water"],
  [/^building-lod2-/, "buildings_lod2"],
];

const MAX_PARENT_DEPTH = 8;

/** Groups a mesh by its naming convention so diagnostics can split costs. */
export function meshCategory(mesh: AbstractMesh): MeshCategory {
  for (const [pattern, category] of NAME_RULES) {
    if (pattern.test(mesh.name)) return category;
  }
  let node = mesh.parent;
  for (let depth = 0; node && depth < MAX_PARENT_DEPTH; depth++) {
    if (/-props-\d+$/.test(node.name)) return "lot_props";
    if (/-vehicles-\d+$/.test(node.name)) return "lot_vehicles";
    node = node.parent;
  }
  return mesh.name.startsWith("building-") ? "buildings" : "other";
}

/** Objects one active mesh entry draws: thin instances or merged billboards count individually. */
export function meshInstanceCount(
  mesh: AbstractMesh,
  category: MeshCategory,
): number {
  if (category === "nature_far") {
    let indices = 0;
    for (const subMesh of mesh.subMeshes ?? []) indices += subMesh.indexCount;
    return indices / 3;
  }
  const thin = (mesh as { thinInstanceCount?: number }).thinInstanceCount;
  return thin !== undefined && thin > 0 ? thin : 1;
}

export interface MeshCategoryStats {
  meshes: number;
  instances: number;
}

/** Active (drawn this frame) mesh entries and their instances per category. */
export function activeMeshStats(
  scene: Scene,
): Record<MeshCategory, MeshCategoryStats> {
  const stats = Object.fromEntries(
    MESH_CATEGORIES.map((category) => [category, { meshes: 0, instances: 0 }]),
  ) as Record<MeshCategory, MeshCategoryStats>;
  const active = scene.getActiveMeshes();
  for (let index = 0; index < active.length; index++) {
    const mesh = active.data[index];
    const category = meshCategory(mesh);
    stats[category].meshes++;
    stats[category].instances += meshInstanceCount(mesh, category);
  }
  return stats;
}
