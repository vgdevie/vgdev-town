declare module "*sim_core.js" {
  export default function initialize(): Promise<unknown>;
  export function coreVersion(): string;
  export function echoBuffer(buffer: Uint8Array): Uint8Array;
  export function decodeTerrainHeights(buffer: Uint8Array): Int16Array;
  export function decodeTerrainSurfaces(buffer: Uint8Array): Uint8Array;
  export class WaterRenderWorld {
    constructor(minX: number, minZ: number, maxX: number, maxZ: number);
    storeChunk(cx: number, cz: number, data: Uint8Array): void;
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
    free(): void;
  }
}
