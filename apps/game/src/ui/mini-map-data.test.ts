import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { encodeChunkFixture } from "../streaming/chunk-fixture";
import { decodeMiniMapChunk, miniMapPositionToWorld } from "./mini-map-data";

describe("mini-map navigation", () => {
  it("maps screen corners and centre to tile centres, clamping outside clicks", () => {
    const bounds = { minX: -64, minZ: -64, maxX: 63, maxZ: 63 };
    expect(miniMapPositionToWorld(bounds, 0, 0)).toEqual([-635, 635]);
    expect(miniMapPositionToWorld(bounds, 1, 1)).toEqual([635, -635]);
    expect(miniMapPositionToWorld(bounds, 0.5, 0.5)).toEqual([5, -5]);
    expect(miniMapPositionToWorld(bounds, -1, 2)).toEqual([-635, -635]);
  });
});

describe("decodeMiniMapChunk", () => {
  it("decodes terrain heights and the water mask", async () => {
    const encoded = await encodeChunkFixture(0, 0, (x, z) => ({
      corners: [x, z, x + z, x - z],
      surface: 0,
      water: x === 0 && z === 0,
    }));

    const chunk = await decodeMiniMapChunk(encoded);

    expect([...chunk.heights.slice(0, 4)]).toEqual([0, 0, 0, 0]);
    expect([...chunk.heights.slice(4, 8)]).toEqual([1, 0, 1, 1]);
    expect(chunk.waterMask[0] & 1).toBe(1);
    expect(chunk.waterMask[0] & 2).toBe(0);
  });

  it("reads legacy chunks without the edge override section", async () => {
    const encoded = await encodeChunkFixture(
      0,
      0,
      () => ({
        corners: [0, 0, 0, 0],
        surface: 0,
        water: true,
      }),
      GAME_CONSTANTS.worldFormat.legacyChunkVersion,
    );

    const chunk = await decodeMiniMapChunk(encoded);

    expect(chunk.waterMask[0] & 1).toBe(1);
  });

  it("reads v2 chunks without vegetation suppression", async () => {
    const encoded = await encodeChunkFixture(
      0,
      0,
      () => ({ corners: [0, 0, 0, 0], surface: 0, water: true }),
      GAME_CONSTANTS.worldFormat.edgeOverridesChunkVersion,
    );
    expect((await decodeMiniMapChunk(encoded)).waterMask[0] & 1).toBe(1);
  });

  it("reads v3 chunks without the manual props section", async () => {
    const encoded = await encodeChunkFixture(
      0,
      0,
      () => ({ corners: [0, 0, 0, 0], surface: 0, water: true }),
      GAME_CONSTANTS.worldFormat.vegetationChunkVersion,
    );
    expect((await decodeMiniMapChunk(encoded)).waterMask[0] & 1).toBe(1);
  });

  it("rejects a chunk with an unsupported header", async () => {
    const encoded = await encodeChunkFixture(0, 0, () => ({
      corners: [0, 0, 0, 0],
      surface: 0,
      water: false,
    }));
    new Uint8Array(encoded)[0] = 0;

    await expect(decodeMiniMapChunk(encoded)).rejects.toThrow(
      "Unsupported encoded chunk format for the mini-map.",
    );
  });

  it("rejects truncated compressed chunk data", async () => {
    const encoded = await encodeChunkFixture(0, 0, () => ({
      corners: [0, 0, 0, 0],
      surface: 0,
      water: false,
    }));

    await expect(
      decodeMiniMapChunk(encoded.slice(0, encoded.byteLength - 1)),
    ).rejects.toThrow();
  });
});
