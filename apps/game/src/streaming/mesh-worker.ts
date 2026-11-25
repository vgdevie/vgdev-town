import init, {
  decodeTerrainHeights,
  decodeTerrainSurfaces,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { buildTerrainGeometry } from "./terrain-geometry";
import type { MeshRequest, MeshResponse } from "./mesh-protocol";

type WorkerScope = typeof globalThis & {
  postMessage(message: MeshResponse, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<MeshRequest>) => void,
  ): void;
};

const scope = globalThis as WorkerScope;
const ready = init();
const chunks = new Map<string, { heights: Int16Array; surfaces: Uint8Array }>();
const key = (cx: number, cz: number) => `${cx},${cz}`;
const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;

scope.addEventListener("message", (event) => {
  void handle(event.data);
});

async function handle(message: MeshRequest): Promise<void> {
  try {
    await ready;
    if (message.t === "store") {
      const encoded = new Uint8Array(message.buffer);
      chunks.set(key(message.cx, message.cz), {
        heights: decodeTerrainHeights(encoded),
        surfaces: decodeTerrainSurfaces(encoded),
      });
      return;
    }
    if (message.t === "remove") {
      chunks.delete(key(message.cx, message.cz));
      return;
    }
    const chunk = chunks.get(key(message.cx, message.cz));
    if (!chunk) {
      throw new Error(`Terrain chunk ${message.cx},${message.cz} is missing.`);
    }
    const geometry = buildTerrainGeometry(
      chunk.heights,
      chunk.surfaces,
      message.cx,
      message.cz,
      (x, z) => {
        const dx = Math.floor(x / side);
        const dz = Math.floor(z / side);
        const adjacent = chunks.get(key(message.cx + dx, message.cz + dz));
        if (!adjacent) return undefined;
        const localX = x - dx * side;
        const localZ = z - dz * side;
        const start =
          (localZ * side + localX) * GAME_CONSTANTS.terrain.cornersPerTile;
        return [
          adjacent.heights[start],
          adjacent.heights[start + 1],
          adjacent.heights[start + 2],
          adjacent.heights[start + 3],
        ];
      },
      (x, z) => {
        const dx = Math.floor(x / side);
        const dz = Math.floor(z / side);
        const adjacent = chunks.get(key(message.cx + dx, message.cz + dz));
        if (!adjacent) return undefined;
        const localX = x - dx * side;
        const localZ = z - dz * side;
        return adjacent.surfaces[localZ * side + localX];
      },
    );
    scope.postMessage({ t: "mesh", requestId: message.requestId, geometry }, [
      geometry.positions.buffer,
      geometry.normals.buffer,
      geometry.uvs.buffer,
      geometry.indices.buffer,
      geometry.surfaceHalo.buffer,
      geometry.lightingBands.buffer,
    ]);
  } catch (error) {
    scope.postMessage({
      t: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
