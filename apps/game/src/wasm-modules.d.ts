/** Ambient TypeScript declarations for the sim_core WASM JavaScript module. */
declare module "*sim_core.js" {
  export default function initialize(): Promise<unknown>;
  export function coreVersion(): string;
  export function echoBuffer(buffer: Uint8Array): Uint8Array;
  export function decodeTerrainHeights(buffer: Uint8Array): Int16Array;
  export function decodeTerrainSurfaces(buffer: Uint8Array): Uint8Array;
  export class GeneratedWorld {
    setZone(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      zone: string,
      density: string,
    ): Int32Array;
    clearZone(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
    ): Int32Array;
    takeZoneChanges(): Int32Array;
    setGrowthCatalog(catalogJson: string, savedHash?: string): void;
    enablePopulation(saved?: Uint8Array): boolean;
    exportPopulation(): Uint8Array | undefined;
    advancePopulation(seconds: number): void;
    populationWork(): boolean;
    citySummary(): Float64Array;
    growthCatalogHash(): string;
    advanceGrowth(seconds: number): void;
    growthWork(): boolean;
    takeBuildingChanges(): Int32Array;
    refreshTripDemand(): boolean;
    unlinkedBuildings(): Float64Array;
    setTransitActiveRegions(regionsJson: string): void;
    transitVehicleIds(): BigUint64Array;
    transitCongestionData(): string;
    transitDebugCounters(): string;
    transitRouteMetrics(): string;
    transitFlowBalance(): string;
    transitMergeMetrics(): string;
    transitDebugRoute(vehicleId: string): string;
    transitDebugVehicle(vehicleId: string): string;
    transitTripMarkers(): string;
    transitGates(): string;
    transitExportState(): Uint8Array;
    transitExportTrafficState(): Uint8Array;
    transitImportState(bytes: Uint8Array): string;
    transitImportTrafficState(bytes: Uint8Array): string;
  }
  export class WasmTrafficSimulation {
    constructor(graphJson: string, seed: number);
    static withCapacity(
      graphJson: string,
      seed: number,
      capacity: number,
    ): WasmTrafficSimulation;
    setTimeScale(scale: number): void;
    setActiveRegions(regionsJson: string): void;
    spawnRandom(count: number): number;
    advance(
      elapsedSeconds: number,
      originX: number,
      originY: number,
      originZ: number,
    ): number;
    frame(interpolation: number): Float64Array;
    frameVehicleIds(interpolation: number): BigUint64Array;
    gameTimeSeconds(): number;
    activeCount(): number;
    exportTrafficState(): Uint8Array;
    exportState(): Uint8Array;
    importTrafficState(bytes: Uint8Array): string;
    importState(bytes: Uint8Array): string;
    flowBalance(): string;
    debugRoute(vehicleId: bigint): string;
    routeMetrics(): string;
    invalidateRouteCache(regionsJson: string): number;
    setLaneClosed(laneId: string, closed: boolean): boolean;
    free(): void;
  }
  export class WaterRenderWorld {
    constructor(minX: number, minZ: number, maxX: number, maxZ: number);
    storeChunk(
      cx: number,
      cz: number,
      data: Uint8Array,
      buildingMask: Uint8Array,
    ): void;
    removeChunk(cx: number, cz: number): void;
    getWaterChunk(cx: number, cz: number): Int32Array;
    free(): void;
  }
  export class FlatWorld {
    constructor(minX: number, minZ: number, maxX: number, maxZ: number);
    getChunk(cx: number, cz: number): Uint8Array;
    putChunk(cx: number, cz: number, data: Uint8Array): void;
    releaseChunk(cx: number, cz: number): void;
    /** Returns changed chunks as `[cx, cz, ...]`. */
    paintSurface(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      surface: number,
    ): Int32Array;
    editTerrain(
      operation: number,
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      amount: number,
      sharp: boolean,
    ): Int32Array;
    undo(): Int32Array;
    redo(): Int32Array;
    setZone(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      zone: string,
      density: string,
    ): Int32Array;
    clearZone(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
    ): Int32Array;
    takeZoneChanges(): Int32Array;
    free(): void;
  }
}
