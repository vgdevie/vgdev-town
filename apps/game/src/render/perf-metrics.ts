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
  /** Distinct geometry sources: an estimate of main-pass draws, not a GPU counter. */
  sources: number;
  triangles: number;
}

export interface ActiveMeshStats {
  categories: Record<MeshCategory, MeshCategoryStats>;
  activeMaterials: number;
  /** Active InstancedMesh entries. */
  hardwareInstances: number;
  thinInstances: number;
}

/** Active (drawn this frame) mesh entries, instances and sources per category. */
export function activeMeshStats(scene: Scene): ActiveMeshStats {
  const categories = Object.fromEntries(
    MESH_CATEGORIES.map((category) => [
      category,
      { meshes: 0, instances: 0, sources: 0, triangles: 0 },
    ]),
  ) as Record<MeshCategory, MeshCategoryStats>;
  const sources = new Map<MeshCategory, Set<object>>();
  const materials = new Set<object>();
  let hardwareInstances = 0;
  let thinInstances = 0;
  const active = scene.getActiveMeshes();
  for (let index = 0; index < active.length; index++) {
    const mesh = active.data[index];
    const category = meshCategory(mesh);
    const stats = categories[category];
    stats.meshes++;
    stats.instances += meshInstanceCount(mesh, category);

    const sourceMesh = (mesh as { sourceMesh?: AbstractMesh }).sourceMesh;
    if (sourceMesh) hardwareInstances++;
    let seen = sources.get(category);
    if (!seen) sources.set(category, (seen = new Set()));
    seen.add(sourceMesh ?? mesh);
    stats.sources = seen.size;

    const thin =
      (mesh as { thinInstanceCount?: number }).thinInstanceCount ?? 0;
    thinInstances += thin;
    stats.triangles += (mesh.getTotalIndices() / 3) * Math.max(1, thin);
    if (mesh.material) materials.add(mesh.material);
  }
  return {
    categories,
    activeMaterials: materials.size,
    hardwareInstances,
    thinInstances,
  };
}
