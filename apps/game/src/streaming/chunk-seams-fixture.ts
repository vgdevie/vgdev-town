import { GAME_CONSTANTS } from "@vgdev/shared";

async function encodeFixture(cx: number, cz: number): Promise<ArrayBuffer> {
  const { grid, terrain, worldFormat } = GAME_CONSTANTS;
  const side = grid.tilesPerChunkEdge;
  const tileCount = side * side;
  const heightBytes =
    tileCount * terrain.cornersPerTile * Int16Array.BYTES_PER_ELEMENT;
  const sections: [number, Uint8Array][] = [
    [worldFormat.sectionHeights, new Uint8Array(heightBytes)],
    [worldFormat.sectionSurface, new Uint8Array(tileCount)],
    [worldFormat.sectionEdges, new Uint8Array(tileCount)],
    [worldFormat.sectionWater, new Uint8Array(Math.ceil(tileCount / 8))],
    [worldFormat.sectionRoads, new Uint8Array()],
    [worldFormat.sectionBuildings, new Uint8Array()],
    [worldFormat.sectionProps, new Uint8Array()],
  ];
  const heights = new DataView(sections[0][1].buffer);
  const heightAt = (x: number, z: number) =>
    Math.max(0, 4 - Math.max(Math.abs(x), Math.abs(z)));
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const gx = cx * side + x;
      const gz = cz * side + z;
      const tile = z * side + x;
      const values = [
        heightAt(gx, gz + 1),
        heightAt(gx + 1, gz + 1),
        heightAt(gx + 1, gz),
        heightAt(gx, gz),
      ];
      const start = (z * side + x) * terrain.cornersPerTile;
      values.forEach((value, corner) =>
        heights.setInt16(
          (start + corner) * Int16Array.BYTES_PER_ELEMENT,
          value,
          true,
        ),
      );
      if (gx >= -7 && gx <= -4 && gz >= -2 && gz <= 2) {
        sections[1][1][tile] = GAME_CONSTANTS.terrain.surfaceDirt;
      } else if (gx >= 4 && gx <= 7 && gz >= -2 && gz <= 2) {
        sections[1][1][tile] = GAME_CONSTANTS.terrain.surfaceRock;
      } else if (gz >= 4 && gz <= 7 && gx >= -2 && gx <= 2) {
        sections[1][1][tile] = GAME_CONSTANTS.terrain.surfaceSand;
      } else if (gz >= -7 && gz <= -4 && gx >= -2 && gx <= 2) {
        sections[1][1][tile] = GAME_CONSTANTS.terrain.surfacePavement;
      }
    }
  }
  const sectionHeaderBytes = 1 + Uint32Array.BYTES_PER_ELEMENT;
  const payload = new Uint8Array(
    sections.reduce(
      (size, [, data]) => size + sectionHeaderBytes + data.length,
      0,
    ),
  );
  const view = new DataView(payload.buffer);
  let offset = 0;
  for (const [id, data] of sections) {
    view.setUint8(offset, id);
    view.setUint32(offset + 1, data.length, true);
    payload.set(data, offset + sectionHeaderBytes);
    offset += sectionHeaderBytes + data.length;
  }
  const compressed = new Blob([payload])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  const data = new Uint8Array(await new Response(compressed).arrayBuffer());
  const magic = new TextEncoder().encode("VGCH");
  const headerBytes =
    magic.length +
    Uint16Array.BYTES_PER_ELEMENT +
    Uint32Array.BYTES_PER_ELEMENT;
  const result = new Uint8Array(headerBytes + data.length);
  result.set(magic);
  const header = new DataView(result.buffer);
  header.setUint16(magic.length, worldFormat.version, true);
  header.setUint32(
    magic.length + Uint16Array.BYTES_PER_ELEMENT,
    payload.length,
    true,
  );
  result.set(data, headerBytes);
  return result.buffer;
}

export async function chunkSeamsFixture(): Promise<
  { cx: number; cz: number; buffer: ArrayBuffer }[]
> {
  return Promise.all(
    [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0],
    ].map(async ([cx, cz]) => ({
      cx,
      cz,
      buffer: await encodeFixture(cx, cz),
    })),
  );
}
