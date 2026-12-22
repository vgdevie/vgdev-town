import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import {
  isBlenderProp,
  isEffectOnlyProp,
  PROP_CATALOG,
} from "../../../../assets/props/catalog.mts";
import {
  bakeDecorationAtlases,
  LEGACY_TREE_BILLBOARD,
  NatureBillboardAtlas,
  NatureBillboardBatch,
  type NatureBillboardInstance,
} from "./nature-billboards";

it("bakes every catalog silhouette and the legacy tree into separate padded cells", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const ids = [
      ...PROP_CATALOG.filter((prop) => !isEffectOnlyProp(prop)).map(
        ({ id }) => id,
      ),
      LEGACY_TREE_BILLBOARD,
    ];
    const baked: string[] = [];
    const size = GAME_CONSTANTS.vegetation.billboardTexturePixels;
    for (const { frames, pixels, width, height } of Object.values(
      bakeDecorationAtlases(scene),
    )) {
      const occupied = new Set<number>();
      for (const [id, { uvs }] of frames) {
        baked.push(id);
        const x0 = Math.round(uvs[0] * width);
        const y0 = Math.round(uvs[1] * height);
        const x1 = Math.round(uvs[2] * width);
        const y1 = Math.round(uvs[5] * height);
        expect([x1 - x0, y1 - y0], id).toEqual([2 * size, 2 * size]);
        let opaque = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const pixel = y * width + x;
            if (occupied.has(pixel)) throw new Error(`Overlapping cell: ${id}`);
            occupied.add(pixel);
            if (!pixels[pixel * 4 + 3]) continue;
            expect(x - x0, id).toBeLessThan(size);
            expect(y - y0, id).toBeLessThan(size);
            opaque++;
          }
        }
        expect(opaque, id).toBeGreaterThan(0);
      }
    }
    expect(baked.sort()).toEqual(ids.sort());
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

it("keeps a deterministic mixed batch and one draw range as both groups shrink", () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const atlas = new NatureBillboardAtlas(scene);
    const blender = PROP_CATALOG.find(
      (prop) => isBlenderProp(prop) && !isEffectOnlyProp(prop),
    );
    if (!blender) throw new Error("Missing Blender silhouette");
    const entry = (
      x: number,
      sizeBand: number,
      groundCover = false,
    ): NatureBillboardInstance => ({
      prop: groundCover ? blender.id : LEGACY_TREE_BILLBOARD,
      x,
      y: 0,
      z: 0,
      sizeBand,
      groundCover,
      tint: [1, 1, 1],
      scale: 1,
    });
    const instances = [
      entry(4, 2, true),
      entry(2, 1),
      entry(1, 5),
      entry(3, 4, true),
      entry(0, 5),
    ];
    const batch = new NatureBillboardBatch("mixed", scene, atlas, instances);
    const reversed = new NatureBillboardBatch(
      "reversed",
      scene,
      atlas,
      [...instances].reverse(),
    );
    const pivots = batch.mesh.getVerticesData(VertexBuffer.PositionKind);
    const indices = batch.mesh.getIndices();
    if (!pivots || !indices) throw new Error("Missing geometry");
    expect(pivots).toEqual(
      reversed.mesh.getVerticesData(VertexBuffer.PositionKind),
    );
    expect(indices).toEqual(reversed.mesh.getIndices());
    const visible = () => {
      expect(batch.mesh.subMeshes).toHaveLength(1);
      const { indexStart, indexCount } = batch.mesh.subMeshes[0];
      return Array.from(
        { length: indexCount / 3 },
        (_, i) => pivots[indices[indexStart + 3 * i] * 3],
      );
    };
    batch.setVisibility(true, 0, false);
    expect(visible()).toEqual([2, 1, 0, 3, 4]);
    batch.setVisibility(true, 2, false);
    expect(visible()).toEqual([1, 0, 3]);
    batch.setVisibility(true, 2, true);
    expect(visible()).toEqual([1, 0]);
    batch.setVisibility(true, 5, false);
    expect(batch.mesh.isEnabled()).toBe(false);
    batch.setVisibility(true, 0, false);
    expect(visible()).toEqual([2, 1, 0, 3, 4]);
    expect(batch.mesh.getIndices()).toBe(indices);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
