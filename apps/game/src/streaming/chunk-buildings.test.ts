import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  decodeBuildingsSection,
  decodeChunkBuildings,
} from "./chunk-buildings";
import { BUILDING_CATALOG } from "../render/building-catalog";

function section(
  ids: readonly string[],
  instances: readonly {
    id: number;
    x: number;
    z: number;
    w: number;
    d: number;
    rotation: number;
    base: number;
  }[],
): Uint8Array {
  const encoder = new TextEncoder();
  const bytes: number[] = [GAME_CONSTANTS.building.sectionVersion];
  const u16 = (value: number) => bytes.push(value & 0xff, (value >> 8) & 0xff);
  u16(ids.length);
  for (const id of ids) {
    const encoded = encoder.encode(id);
    bytes.push(encoded.length, ...encoded);
  }
  u16(instances.length);
  for (const instance of instances) {
    u16(instance.id);
    bytes.push(instance.x, instance.z, instance.w, instance.d, instance.rotation);
    u16(instance.base & 0xffff);
    bytes.push(0);
  }
  return new Uint8Array(bytes);
}

it("decodes buildings v1 instances into global origin tiles", () => {
  const data = section(
    ["core:a", "core:b"],
    [
      { id: 1, x: 3, z: 15, w: 6, d: 7, rotation: 1, base: -2 },
      { id: 0, x: 0, z: 0, w: 1, d: 2, rotation: 0, base: 4 },
    ],
  );
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  expect(decodeBuildingsSection(data, -1, 2)).toEqual([
    {
      assetId: "core:b",
      originX: -side + 3,
      originZ: 2 * side + 15,
      width: 6,
      depth: 7,
      rotation: 1,
      baseHeight: -2,
    },
    {
      assetId: "core:a",
      originX: -side,
      originZ: 2 * side,
      width: 1,
      depth: 2,
      rotation: 0,
      baseHeight: 4,
    },
  ]);
  expect(decodeBuildingsSection(new Uint8Array(), 0, 0)).toEqual([]);
  expect(() => decodeBuildingsSection(data.subarray(0, 12), 0, 0)).toThrow(
    "Truncated",
  );
});

it("finds the buildings section inside an encoded chunk", async () => {
  const buildings = section(
    ["core:a"],
    [{ id: 0, x: 1, z: 2, w: 3, d: 4, rotation: 2, base: 0 }],
  );
  const other = new Uint8Array([1, 2, 3]);
  const payload = new Uint8Array(10 + other.length + buildings.length);
  const view = new DataView(payload.buffer);
  payload[0] = 1;
  view.setUint32(1, other.length, true);
  payload.set(other, 5);
  const next = 5 + other.length;
  payload[next] = GAME_CONSTANTS.worldFormat.sectionBuildings;
  view.setUint32(next + 1, buildings.length, true);
  payload.set(buildings, next + 5);
  const compressed = new Uint8Array(
    await new Response(
      new Blob([payload]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const encoded = new Uint8Array(10 + compressed.length);
  encoded.set(new TextEncoder().encode("VGCH"));
  const header = new DataView(encoded.buffer);
  header.setUint16(4, 1, true);
  header.setUint32(6, payload.length, true);
  encoded.set(compressed, 10);
  const [instance] = await decodeChunkBuildings(encoded.buffer, 0, 0);
  expect(instance).toMatchObject({ assetId: "core:a", originX: 1, rotation: 2 });
});

it("keeps catalog footprints equal to the building descriptions", () => {
  for (const entry of BUILDING_CATALOG) {
    const name = entry.directory.split("/").pop()!;
    const description = JSON.parse(
      readFileSync(
        new URL(
          `../../../../assets/buildings/${name}/description.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { id: string; footprint_tiles: [number, number] };
    expect(description.id).toBe(entry.assetId);
    expect([...entry.size]).toEqual(description.footprint_tiles);
  }
});
