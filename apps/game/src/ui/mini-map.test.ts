// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { createMiniMap } from "./mini-map";
import { decodeMiniMapChunk } from "./mini-map-data";

vi.mock("./mini-map-data", async (original) => ({
  ...(await original<typeof import("./mini-map-data")>()),
  decodeMiniMapChunk: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("keeps the building mask while the mesh worker takes ownership of chunk buffers", async () => {
  const size = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const pixels: ImageData = {
    data: new Uint8ClampedArray(size * size * 4),
    width: size,
    height: size,
    colorSpace: "srgb",
  };
  const putImageData = vi.fn();
  const context: Pick<
    CanvasRenderingContext2D,
    "createImageData" | "putImageData" | "strokeRect"
  > = {
    createImageData: () => pixels,
    putImageData,
    strokeRect: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as CanvasRenderingContext2D,
  );
  let finish:
    | ((data: Awaited<ReturnType<typeof decodeMiniMapChunk>>) => void)
    | undefined;
  vi.mocked(decodeMiniMapChunk).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const onError = vi.fn();
  const map = createMiniMap(
    document.body,
    { minX: 0, minZ: 0, maxX: size - 1, maxZ: size - 1 },
    { want: vi.fn(), release: vi.fn(), hasChunk: () => true },
    onError,
    vi.fn(),
  );
  const clock = map.root.querySelector("time");
  expect(clock?.textContent).toBe("07:00");
  map.updateGameTime(180);
  expect(clock?.textContent).toBe("12:00");
  expect(clock?.dateTime).toBe("12:00");
  map.updateGameTime(0);
  expect(clock?.textContent).toBe("00:00");
  expect(() => map.updateGameTime(NaN)).toThrow("Invalid simulation time.");
  const encoded = new ArrayBuffer(1);
  const mask = new Uint8Array((size * size) / 8);
  mask[0] = 1;
  map.receiveChunk(
    {
      t: "chunk.data",
      worldId: 1,
      cx: 0,
      cz: 0,
      kinds: ["terrain"],
      buffers: [encoded, mask.buffer],
    },
    encoded.slice(0),
  );
  structuredClone([encoded, mask.buffer], { transfer: [encoded, mask.buffer] });
  if (!finish) throw new Error("Mini-map decoding did not start.");
  finish({
    heights: new Int16Array(
      size * size * GAME_CONSTANTS.terrain.cornersPerTile,
    ),
    surfaces: new Uint8Array(size * size),
    waterMask: new Uint8Array((size * size) / 8),
    roadTiles: [],
  });
  await vi.waitFor(() => {
    const tileZero = (size - 1) * size * 4;
    expect([...pixels.data.slice(tileZero, tileZero + 3)]).toEqual([
      214, 122, 92,
    ]);
  });
  expect(onError).not.toHaveBeenCalled();
  expect(map.root.isConnected).toBe(true);
  map.dispose();
});
