/** Reads placed building instances from an encoded world chunk (`buildings` section v1). */
// spec: 16#хранение — секция buildings v1
import { GAME_CONSTANTS } from "@vgdev/shared";

export interface PlacedBuildingInstance {
  assetId: string;
  /** Global tile with minimal X and Z of the occupied rectangle. */
  originX: number;
  originZ: number;
  /** Footprint at rotation 0: width along X, depth along Z. */
  width: number;
  depth: number;
  rotation: number;
  baseHeight: number;
}

const chunkMagic = "VGCH";
const chunkHeaderBytes =
  chunkMagic.length +
  Uint16Array.BYTES_PER_ELEMENT +
  Uint32Array.BYTES_PER_ELEMENT;
const sectionHeaderBytes =
  Uint8Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT;
const instanceBytes = 10;

async function inflateChunkPayload(encoded: ArrayBuffer): Promise<Uint8Array> {
  if (encoded.byteLength < chunkHeaderBytes) {
    throw new Error("Encoded chunk is too short.");
  }
  const magic = String.fromCharCode(
    ...new Uint8Array(encoded, 0, chunkMagic.length),
  );
  if (magic !== chunkMagic) throw new Error("Invalid chunk magic.");
  const expectedLength = new DataView(encoded).getUint32(
    chunkMagic.length + Uint16Array.BYTES_PER_ELEMENT,
    true,
  );
  if (expectedLength > GAME_CONSTANTS.worldFormat.maxChunkDataBytes) {
    throw new Error("Invalid decompressed chunk size.");
  }
  const payload = await new Response(
    new Blob([encoded.slice(chunkHeaderBytes)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate")),
  ).arrayBuffer();
  if (payload.byteLength !== expectedLength) {
    throw new Error("Decompressed chunk length does not match its header.");
  }
  return new Uint8Array(payload);
}

export function decodeBuildingsSection(
  section: Uint8Array,
  cx: number,
  cz: number,
): PlacedBuildingInstance[] {
  if (section.length === 0) return [];
  if (section[0] !== GAME_CONSTANTS.building.sectionVersion) {
    throw new Error("Unsupported buildings section version.");
  }
  const view = new DataView(
    section.buffer,
    section.byteOffset,
    section.byteLength,
  );
  let offset = 1;
  const need = (count: number) => {
    if (offset + count > section.length) {
      throw new Error("Truncated buildings section.");
    }
  };
  need(Uint16Array.BYTES_PER_ELEMENT);
  const idCount = view.getUint16(offset, true);
  offset += Uint16Array.BYTES_PER_ELEMENT;
  const ids: string[] = [];
  for (let index = 0; index < idCount; index++) {
    need(1);
    const length = section[offset];
    offset += 1;
    need(length);
    ids.push(new TextDecoder().decode(section.subarray(offset, offset + length)));
    offset += length;
  }
  need(Uint16Array.BYTES_PER_ELEMENT);
  const count = view.getUint16(offset, true);
  offset += Uint16Array.BYTES_PER_ELEMENT;
  need(count * instanceBytes);
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const instances: PlacedBuildingInstance[] = [];
  for (let index = 0; index < count; index++) {
    const start = offset + index * instanceBytes;
    const assetId = ids[view.getUint16(start, true)];
    if (assetId === undefined) {
      throw new Error("Building references an unknown asset id.");
    }
    instances.push({
      assetId,
      originX: cx * side + section[start + 2],
      originZ: cz * side + section[start + 3],
      width: section[start + 4],
      depth: section[start + 5],
      rotation: section[start + 6] & 3,
      baseHeight: view.getInt16(start + 7, true),
    });
  }
  return instances;
}

/** Decodes the buildings stored in an encoded chunk; buildings live in their origin chunk. */
export async function decodeChunkBuildings(
  encoded: ArrayBuffer,
  cx: number,
  cz: number,
): Promise<PlacedBuildingInstance[]> {
  const payload = await inflateChunkPayload(encoded);
  const view = new DataView(
    payload.buffer,
    payload.byteOffset,
    payload.byteLength,
  );
  let offset = 0;
  while (offset < payload.length) {
    if (payload.length - offset < sectionHeaderBytes) {
      throw new Error("Truncated chunk section header.");
    }
    const section = payload[offset];
    const length = view.getUint32(offset + 1, true);
    offset += sectionHeaderBytes;
    if (length > payload.length - offset) {
      throw new Error("Truncated chunk section.");
    }
    if (section === GAME_CONSTANTS.worldFormat.sectionBuildings) {
      return decodeBuildingsSection(
        payload.subarray(offset, offset + length),
        cx,
        cz,
      );
    }
    offset += length;
  }
  return [];
}
