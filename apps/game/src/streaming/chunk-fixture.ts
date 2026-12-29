/** Encodes synthetic world chunks from a per-tile function for test scenes and tests. */
import { GAME_CONSTANTS } from "@vgdev/shared";

export interface FixtureTile {
  corners: readonly [number, number, number, number];
  surface: number;
  water: boolean;
  vegetationSuppressed?: boolean;
}

export async function encodeChunkFixture(
  cx: number,
  cz: number,
  tileAt: (x: number, z: number) => FixtureTile,
  version: number = GAME_CONSTANTS.worldFormat.chunkVersion,
  roadsSection: Uint8Array = new Uint8Array(),
): Promise<ArrayBuffer> {
  const { grid, terrain, worldFormat } = GAME_CONSTANTS;
  const side = grid.tilesPerChunkEdge;
  const tileCount = side * side;
  const sections: [number, Uint8Array][] = [
    [
      worldFormat.sectionHeights,
      new Uint8Array(
        tileCount * terrain.cornersPerTile * Int16Array.BYTES_PER_ELEMENT,
      ),
    ],
    [worldFormat.sectionSurface, new Uint8Array(tileCount)],
    [worldFormat.sectionEdges, new Uint8Array(tileCount)],
    [worldFormat.sectionWater, new Uint8Array(Math.ceil(tileCount / 8))],
    [worldFormat.sectionRoads, roadsSection],
    [worldFormat.sectionBuildings, new Uint8Array()],
    [worldFormat.sectionProps, new Uint8Array()],
  ];
  if (version >= worldFormat.edgeOverridesChunkVersion) {
    sections.push([worldFormat.sectionEdgeOverrides, new Uint8Array()]);
  }
  if (version >= worldFormat.vegetationChunkVersion) {
    sections.push([
      worldFormat.sectionVegetationSuppression,
      new Uint8Array(Math.ceil(tileCount / 8)),
    ]);
  }
  if (version >= worldFormat.manualPropsChunkVersion) {
    sections.push([worldFormat.sectionManualProps, new Uint8Array()]);
  }
  if (version >= worldFormat.zonesChunkVersion) {
    sections.push([worldFormat.sectionZones, new Uint8Array()]);
  }
  const heights = new DataView(sections[0][1].buffer);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const tile = z * side + x;
      const fixture = tileAt(cx * side + x, cz * side + z);
      fixture.corners.forEach((value, corner) =>
        heights.setInt16(
          (tile * terrain.cornersPerTile + corner) *
            Int16Array.BYTES_PER_ELEMENT,
          value,
          true,
        ),
      );
      sections[1][1][tile] = fixture.surface;
      const gx = cx * side + x;
      const gz = cz * side + z;
      const edges = [
        { dx: 0, dz: 1, own: [0, 1], other: [3, 2] },
        { dx: 1, dz: 0, own: [1, 2], other: [0, 3] },
        { dx: 0, dz: -1, own: [3, 2], other: [0, 1] },
        { dx: -1, dz: 0, own: [0, 3], other: [1, 2] },
      ];
      edges.forEach(({ dx, dz, own, other }, edge) => {
        const adjacent = tileAt(gx + dx, gz + dz);
        const difference = Math.max(
          Math.abs(fixture.corners[own[0]] - adjacent.corners[other[0]]),
          Math.abs(fixture.corners[own[1]] - adjacent.corners[other[1]]),
        );
        const flag =
          difference === 0
            ? terrain.edgeNone
            : difference >= terrain.naturalCliffMinSteps
              ? terrain.edgeCliff
              : terrain.edgeRetainingWall;
        sections[2][1][tile] |= flag << (edge * terrain.edgeBitsPerSide);
      });
      if (fixture.water)
        sections[3][1][Math.floor(tile / 8)] |= 1 << (tile % 8);
      if (
        fixture.vegetationSuppressed &&
        version >= worldFormat.vegetationChunkVersion
      )
        sections[8][1][Math.floor(tile / 8)] |= 1 << (tile % 8);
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
  header.setUint16(magic.length, version, true);
  header.setUint32(
    magic.length + Uint16Array.BYTES_PER_ELEMENT,
    payload.length,
    true,
  );
  result.set(data, headerBytes);
  return result.buffer;
}

export function fixtureChunks(
  tileAt: (x: number, z: number) => FixtureTile,
): Promise<{ cx: number; cz: number; buffer: ArrayBuffer }[]> {
  return Promise.all(
    [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0],
    ].map(async ([cx, cz]) => ({
      cx,
      cz,
      buffer: await encodeChunkFixture(cx, cz, tileAt),
    })),
  );
}
