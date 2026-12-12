export { buildBuildingGeometry } from "./building.ts";
export { buildFacadeAtlas } from "./facades.ts";
export { encodeGlb, glbMeshSummary } from "./glb.ts";
export { buildMassShell } from "./mass.ts";
export { buildRoofMesh, maximumRoofRise, roofRise } from "./roof.ts";
export type {
  BuildingAwning,
  BuildingDescription,
  BuildingDetail,
  BuildingMass,
  BuildingSign,
  BuildingSocket,
  Facade,
  Pitch,
  Roof,
} from "./description.ts";
export type {
  FacadeAtlas,
  FacadeEvidence,
  FacadeModule,
  FacadeRegion,
} from "./facades.ts";
export type { BuildingGeometry, BuildingLod } from "./building.ts";
export type { MeshData } from "./mesh.ts";
