import { describe, expect, it } from "vitest";
import { encodeChunkFixture } from "../streaming/chunk-fixture";
import { decodeMiniMapChunk } from "./mini-map-data";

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
