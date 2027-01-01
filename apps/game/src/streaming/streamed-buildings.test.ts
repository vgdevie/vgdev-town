import { describe, expect, it, vi } from "vitest";
import type { PlacedBuildingInstance } from "./chunk-buildings";
import { StreamedBuildings } from "./streamed-buildings";

const building = { assetId: "house" } as unknown as PlacedBuildingInstance;

function setup(tracked: Set<string>, rendered: Set<string>) {
  const setChunk = vi.fn();
  const removeChunk = vi.fn();
  const onError = vi.fn();
  const buildings = new StreamedBuildings(
    { setChunk, removeChunk },
    (cx, cz) => tracked.has(`${cx},${cz}`),
    (cx, cz) => rendered.has(`${cx},${cz}`),
    onError,
  );
  return { buildings, setChunk, removeChunk, onError };
}

describe("streamed buildings", () => {
  it("ignores chunks the streamer does not track, such as mini-map scans", async () => {
    const { buildings, setChunk } = setup(new Set(), new Set());
    buildings.receive(0, 0, Promise.resolve([building]));
    await Promise.resolve();
    buildings.rendered(0, 0);
    expect(setChunk).not.toHaveBeenCalled();
  });

  it("shows halo data only once its terrain is rendered and hides it on release", async () => {
    const tracked = new Set(["1,2"]);
    const rendered = new Set<string>();
    const { buildings, setChunk, removeChunk } = setup(tracked, rendered);
    buildings.receive(1, 2, Promise.resolve([building]));
    expect(buildings.decodingVisible).toBe(false);
    await Promise.resolve();
    expect(setChunk).not.toHaveBeenCalled();
    buildings.rendered(1, 2);
    buildings.rendered(1, 2);
    expect(setChunk).toHaveBeenCalledTimes(1);
    expect(setChunk).toHaveBeenCalledWith(1, 2, [building]);
    buildings.hidden(1, 2);
    expect(removeChunk).toHaveBeenCalledWith(1, 2);
    buildings.rendered(1, 2);
    expect(setChunk).toHaveBeenCalledTimes(2);
    buildings.released(1, 2);
    expect(removeChunk).toHaveBeenCalledTimes(2);
    buildings.rendered(1, 2);
    expect(setChunk).toHaveBeenCalledTimes(2);
  });

  it("builds only buildings added to a known chunk and forgets gone ones", async () => {
    const lot = (originX: number) =>
      ({
        assetId: "house",
        originX,
        originZ: 0,
        rotation: 0,
      }) as unknown as PlacedBuildingInstance;
    const construct = vi.fn();
    const forget = vi.fn();
    const buildings = new StreamedBuildings(
      { setChunk: vi.fn(), removeChunk: vi.fn(), construct, forget },
      () => true,
      () => true,
      vi.fn(),
    );
    const receive = async (instances: PlacedBuildingInstance[]) => {
      buildings.receive(0, 0, Promise.resolve(instances));
      await Promise.resolve();
    };
    await receive([lot(0), lot(1)]);
    await receive([lot(0), lot(1)]);
    expect(construct).not.toHaveBeenCalled();
    await receive([lot(1), lot(2)]);
    expect(construct.mock.calls).toEqual([[[lot(2)]]]);
    expect(forget.mock.calls).toEqual([[[lot(0)]]]);
    buildings.released(0, 0);
    expect(forget).toHaveBeenLastCalledWith([lot(1), lot(2)]);
    await receive([lot(1), lot(2)]);
    expect(construct).toHaveBeenCalledTimes(1);
  });

  it("applies updates to shown chunks and drops stale or released decodes", async () => {
    const tracked = new Set(["0,0"]);
    const rendered = new Set(["0,0"]);
    const { buildings, setChunk, onError } = setup(tracked, rendered);
    let resolveOld!: (value: PlacedBuildingInstance[]) => void;
    buildings.receive(0, 0, new Promise((resolve) => (resolveOld = resolve)));
    buildings.receive(0, 0, Promise.resolve([building]));
    expect(buildings.decodingVisible).toBe(true);
    await Promise.resolve();
    expect(buildings.decodingVisible).toBe(false);
    resolveOld([]);
    await Promise.resolve();
    expect(setChunk.mock.calls).toEqual([[0, 0, [building]]]);
    let resolveLate!: (value: PlacedBuildingInstance[]) => void;
    buildings.receive(0, 0, new Promise((resolve) => (resolveLate = resolve)));
    buildings.released(0, 0);
    expect(buildings.decodingVisible).toBe(false);
    resolveLate([building]);
    await Promise.resolve();
    expect(setChunk).toHaveBeenCalledTimes(1);
    buildings.receive(0, 0, Promise.reject(new Error("bad buildings")));
    await Promise.resolve();
    await Promise.resolve();
    expect(buildings.decodingVisible).toBe(false);
    expect(onError).toHaveBeenCalledWith(new Error("bad buildings"));
  });
});
