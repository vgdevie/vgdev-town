export { buildBuildingGeometry } from "./building.ts";
export {
  buildLotMeshes,
  buildLotProps,
  fillParking,
  LOT_MARKING_MATERIAL,
  parkingSeed,
  parkingStallCells,
} from "./lot.ts";
export type {
  LotParkingOutput,
  LotProps,
  LotTreeOutput,
  ParkedVehicle,
  ParkingStall,
} from "./lot.ts";
export { buildFacadeAtlas, downsampleFacadeAtlas } from "./facades.ts";
export { encodeGlb, glbLodMetrics, glbMeshSummary } from "./glb.ts";
export { buildMassShell } from "./mass.ts";
export { buildRoofMesh, maximumRoofRise, roofRise } from "./roof.ts";
export type {
  BuildingAwning,
  BuildingDescription,
  BuildingDetail,
  BuildingLot,
  BuildingMass,
  BuildingSign,
  BuildingSocket,
  Facade,
  LotParking,
  LotSurface,
  LotTree,
  ParkingVehicleClass,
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
export type { GlbLodMetrics, LodTextureSizes } from "./glb.ts";
export type { MeshData } from "./mesh.ts";
