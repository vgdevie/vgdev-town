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
  waterMask: Uint8Array;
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
  let waterMask: Uint8Array | undefined;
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
  if (version === GAME_CONSTANTS.worldFormat.chunkVersion) {
    requiredSections.push(GAME_CONSTANTS.worldFormat.sectionManualProps);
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
    } else if (section === GAME_CONSTANTS.worldFormat.sectionWater) {
      if (waterMask || length < waterMaskBytes) {
        throw new Error("Invalid water mask in mini-map chunk.");
      }
      waterMask = bytes.slice(offset, offset + waterMaskBytes);
    }
    offset += length;
  }
  if (
    !heights ||
    !waterMask ||
    requiredSections.some((section) => !seenSections.has(section))
  ) {
    throw new Error("Mini-map chunk is missing required data.");
  }
  return { heights, waterMask };
}
