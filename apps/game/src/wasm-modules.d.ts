declare module "*sim_core.js" {
  export default function initialize(): Promise<unknown>;
  export function coreVersion(): string;
  export function echoBuffer(buffer: Uint8Array): Uint8Array;
  export function decodeTerrainHeights(buffer: Uint8Array): Int16Array;
  export function editChunk(
    encoded: Uint8Array,
    operation: number,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    amount: number,
    sharp: boolean,
    target: number,
  ): Uint8Array;
  export class FlatWorld {
    constructor(minX: number, minZ: number, maxX: number, maxZ: number);
    getChunk(cx: number, cz: number): Uint8Array;
    putChunk(cx: number, cz: number, data: Uint8Array): void;
    releaseChunk(cx: number, cz: number): void;
    free(): void;
  }
}
