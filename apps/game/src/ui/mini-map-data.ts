/** Mini-map data: decodes binary chunks, including roads, and maps map positions to world. */
import { GAME_CONSTANTS, type WorldBounds } from "@vgdev/shared";

export function miniMapPositionToWorld(
  bounds: WorldBounds,
  x: number,
  y: number,
): [number, number] {
  const width = bounds.maxX - bounds.minX + 1;
  const height = bounds.maxZ - bounds.minZ + 1;
  const column = Math.min(width - 1, Math.max(0, Math.floor(x * width)));
  const row = Math.min(height - 1, Math.max(0, Math.floor(y * height)));
  const size = GAME_CONSTANTS.grid.metersPerTile;
  return [
    (bounds.minX + column + 0.5) * size,
    (bounds.maxZ - row + 0.5) * size,
  ];
}

export interface MiniMapChunkData {
  heights: Int16Array;
  surfaces: Uint8Array;
  waterMask: Uint8Array;
  /** Road footprint tiles relative to the chunk origin (may leave the chunk). */
  roadTiles: Array<[x: number, z: number]>;
}

// Two-tile road shapes; every other catalog piece covers its anchor tile only.
const twoTileRoadShape = /^(diag_t_|diag_x_)|^side_join_.*_main_/;
const roadPieceBytes = 12;

function decodeRoadTiles(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  length: number,
): Array<[number, number]> {
  if (length === 0) return [];
  const end = start + length;
  let offset = start;
  const need = (count: number) => {
    if (offset + count > end) {
      throw new Error("Truncated road section in mini-map data.");
    }
  };
  need(1);
  if (bytes[offset] !== GAME_CONSTANTS.worldFormat.roadsSectionVersion) {
    throw new Error("Unsupported road section in mini-map data.");
  }
  offset += 1;
  need(Uint16Array.BYTES_PER_ELEMENT);
  const idCount = view.getUint16(offset, true);
  offset += Uint16Array.BYTES_PER_ELEMENT;
  const twoTile: boolean[] = [];
  for (let index = 0; index < idCount; index++) {
    need(1);
    const idLength = bytes[offset];
    offset += 1;
    need(idLength);
    const id = String.fromCharCode(
      ...bytes.subarray(offset, offset + idLength),
    );
    offset += idLength;
    const name = id.slice(id.indexOf("/") + 1);
    twoTile.push(twoTileRoadShape.test(name));
  }
  need(Uint16Array.BYTES_PER_ELEMENT);
  const pieceCount = view.getUint16(offset, true);
  offset += Uint16Array.BYTES_PER_ELEMENT;
  need(pieceCount * roadPieceBytes);
  const tiles: Array<[number, number]> = [];
  for (let index = 0; index < pieceCount; index++) {
    const piece = offset + index * roadPieceBytes;
    const idIndex = view.getUint16(piece, true);
    const x = bytes[piece + 2];
    const z = bytes[piece + 3];
    const rotation = bytes[piece + 4] & 3;
    tiles.push([x, z]);
    if (twoTile[idIndex]) {
      tiles.push(rotation % 2 === 0 ? [x + 1, z] : [x, z - 1]);
    }
  }
  return tiles;
}

const chunkMagic = "VGCH";
const chunkHeaderBytes =
  chunkMagic.length +
  Uint16Array.BYTES_PER_ELEMENT +
  Uint32Array.BYTES_PER_ELEMENT;
const sectionHeaderBytes =
  Uint8Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT;
const tilesPerChunk =
  GAME_CONSTANTS.grid.tilesPerChunkEdge * GAME_CONSTANTS.grid.tilesPerChunkEdge;
const heightCount = tilesPerChunk * GAME_CONSTANTS.terrain.cornersPerTile;
const waterMaskBytes = Math.ceil(
  tilesPerChunk / (Uint8Array.BYTES_PER_ELEMENT * 8),
);

export async function decodeMiniMapChunk(
  encoded: ArrayBuffer,
): Promise<MiniMapChunkData> {
  if (
    encoded.byteLength < chunkHeaderBytes ||
    encoded.byteLength > GAME_CONSTANTS.worldFormat.maxEncodedChunkBytes
  ) {
    throw new Error("Invalid encoded chunk size for the mini-map.");
  }
  const header = new DataView(encoded);
  const magic = String.fromCharCode(
    ...new Uint8Array(encoded, 0, chunkMagic.length),
  );
  const version = header.getUint16(chunkMagic.length, true);
  if (
    magic !== chunkMagic ||
    (version !== GAME_CONSTANTS.worldFormat.chunkVersion &&
      version !== GAME_CONSTANTS.worldFormat.vegetationChunkVersion &&
      version !== GAME_CONSTANTS.worldFormat.edgeOverridesChunkVersion &&
      version !== GAME_CONSTANTS.worldFormat.manualPropsChunkVersion &&
      version !== GAME_CONSTANTS.worldFormat.legacyChunkVersion)
  ) {
    throw new Error("Unsupported encoded chunk format for the mini-map.");
  }
  const expectedLength = header.getUint32(
    chunkMagic.length + Uint16Array.BYTES_PER_ELEMENT,
    true,
  );
  if (
    expectedLength === 0 ||
    expectedLength > GAME_CONSTANTS.worldFormat.maxChunkDataBytes
  ) {
    throw new Error("Invalid decompressed chunk size for the mini-map.");
  }

  const compressed = encoded.slice(chunkHeaderBytes);
  const payload = await new Response(
    new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream("deflate")),
  ).arrayBuffer();
  if (payload.byteLength !== expectedLength) {
    throw new Error("Decompressed chunk length does not match its header.");
  }

  const bytes = new Uint8Array(payload);
  const view = new DataView(payload);
  let heights: Int16Array | undefined;
  let surfaces: Uint8Array | undefined;
  let waterMask: Uint8Array | undefined;
  let roadTiles: Array<[number, number]> = [];
  const requiredSections: number[] = [
    GAME_CONSTANTS.worldFormat.sectionHeights,
    GAME_CONSTANTS.worldFormat.sectionSurface,
    GAME_CONSTANTS.worldFormat.sectionEdges,
    GAME_CONSTANTS.worldFormat.sectionWater,
    GAME_CONSTANTS.worldFormat.sectionRoads,
    GAME_CONSTANTS.worldFormat.sectionBuildings,
    GAME_CONSTANTS.worldFormat.sectionProps,
  ];
  if (version >= GAME_CONSTANTS.worldFormat.edgeOverridesChunkVersion) {
    requiredSections.push(GAME_CONSTANTS.worldFormat.sectionEdgeOverrides);
  }
  if (version >= GAME_CONSTANTS.worldFormat.vegetationChunkVersion) {
    requiredSections.push(
      GAME_CONSTANTS.worldFormat.sectionVegetationSuppression,
    );
  }
  if (version >= GAME_CONSTANTS.worldFormat.manualPropsChunkVersion) {
    requiredSections.push(GAME_CONSTANTS.worldFormat.sectionManualProps);
  }
  if (version >= GAME_CONSTANTS.worldFormat.zonesChunkVersion) {
    requiredSections.push(GAME_CONSTANTS.worldFormat.sectionZones);
  }
  const seenSections = new Set<number>();
  let offset = 0;
  while (offset < bytes.length) {
    if (bytes.length - offset < sectionHeaderBytes) {
      throw new Error("Truncated chunk section header in mini-map data.");
    }
    const section = bytes[offset];
    const length = view.getUint32(offset + Uint8Array.BYTES_PER_ELEMENT, true);
    offset += sectionHeaderBytes;
    if (length > bytes.length - offset) {
      throw new Error("Truncated chunk section in mini-map data.");
    }
    if (!requiredSections.includes(section) || seenSections.has(section)) {
      throw new Error("Invalid chunk section in mini-map data.");
    }
    seenSections.add(section);
    if (section === GAME_CONSTANTS.worldFormat.sectionHeights) {
      if (heights || length !== heightCount * Int16Array.BYTES_PER_ELEMENT) {
        throw new Error("Invalid terrain heights in mini-map chunk.");
      }
      heights = new Int16Array(heightCount);
      for (let index = 0; index < heightCount; index++) {
        heights[index] = view.getInt16(
          offset + index * Int16Array.BYTES_PER_ELEMENT,
          true,
        );
      }
    } else if (
      section === GAME_CONSTANTS.worldFormat.sectionVegetationSuppression &&
      length !== waterMaskBytes
    ) {
      throw new Error("Invalid vegetation suppression in mini-map chunk.");
    } else if (section === GAME_CONSTANTS.worldFormat.sectionSurface) {
      if (length !== tilesPerChunk)
        throw new Error("Invalid mini-map surfaces.");
      surfaces = bytes.slice(offset, offset + length);
    } else if (section === GAME_CONSTANTS.worldFormat.sectionWater) {
      if (waterMask || length < waterMaskBytes) {
        throw new Error("Invalid water mask in mini-map chunk.");
      }
      waterMask = bytes.slice(offset, offset + waterMaskBytes);
    } else if (section === GAME_CONSTANTS.worldFormat.sectionRoads) {
      roadTiles = decodeRoadTiles(bytes, view, offset, length);
    }
    offset += length;
  }
  if (
    !heights ||
    !surfaces ||
    !waterMask ||
    requiredSections.some((section) => !seenSections.has(section))
  ) {
    throw new Error("Mini-map chunk is missing required data.");
  }
  return { heights, surfaces, waterMask, roadTiles };
}
