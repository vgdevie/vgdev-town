/** createZoneLayer: toggleable colored zone overlay built from chunk zone sections. */
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { setInfoRole } from "./info-white";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type { ChunkDataMessage } from "@vgdev/shared";
import type { SimulationClient } from "../bridge/simulation-client";

const COLORS: readonly { type: number[]; density: number }[] = [
  { type: [0.72, 0.42, 0.24], density: 0.42 },
  { type: [0.72, 0.42, 0.24], density: 0.62 },
  { type: [0.72, 0.42, 0.24], density: 0.82 },
  { type: [0.20, 0.52, 0.78], density: 0.48 },
  { type: [0.20, 0.52, 0.78], density: 0.82 },
  { type: [0.38, 0.58, 0.88], density: 0.48 },
  { type: [0.38, 0.58, 0.88], density: 0.82 },
  { type: [0.72, 0.58, 0.20], density: 0.48 },
  { type: [0.72, 0.58, 0.20], density: 0.82 },
  { type: [0.38, 0.68, 0.48], density: 0.68 },
  { type: [0.70, 0.44, 0.72], density: 0.68 },
];

function parseZoneSection(buffer: ArrayBuffer): Uint8Array | undefined {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const sectionHeaderBytes = 1 + Uint32Array.BYTES_PER_ELEMENT;
  let offset = 0;
  while (offset < bytes.length) {
    if (bytes.length - offset < sectionHeaderBytes) return undefined;
    const section = bytes[offset];
    const length = view.getUint32(offset + 1, true);
    offset += sectionHeaderBytes;
    if (length > bytes.length - offset) return undefined;
    if (section === GAME_CONSTANTS.worldFormat.sectionZones) {
      if (length === 0) return new Uint8Array();
      if (length < 257 || bytes[offset] !== GAME_CONSTANTS.worldFormat.zonesSectionVersion)
        return undefined;
      return bytes.slice(offset + 1, offset + 257);
    }
    offset += length;
  }
  return undefined;
}

export function createZoneLayer(
  scene: Scene,
  client: SimulationClient,
  origin: () => readonly [number, number],
) {
  const meshes = new Map<string, Mesh>();
  const materials = new Map<string, StandardMaterial>();
  const chunkCache = new Map<string, ChunkDataMessage>();
  let visible = false;

  const disposeChunk = (key: string) => {
    meshes.get(key)?.dispose();
    meshes.delete(key);
    materials.get(key)?.dispose();
    materials.delete(key);
  };
  const updateChunk = (message: ChunkDataMessage) => {
    if (!message.kinds || !Array.isArray(message.kinds)) return;
    if (!message.kinds.includes("zones")) return;
    const key = `${message.cx},${message.cz}`;
    chunkCache.set(key, message);
    disposeChunk(key);
    if (!visible || message.buffers.length === 0) return;
    const zones = parseZoneSection(message.buffers[0]);
    if (!zones || zones.length === 0) return;

    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const positions: number[] = [];
    const indices: number[] = [];
    const colors: number[] = [];
    const [originX, originZ] = origin();
    let vertex = 0;
    for (let localZ = 0; localZ < side; localZ++) {
      for (let localX = 0; localX < side; localX++) {
        const code = zones[localZ * side + localX];
        if (code === 0) continue;
        const color = COLORS[code - 1];
        if (!color) continue;
        const x0 =
          message.cx * side * meters + localX * meters - originX;
        const z0 =
          message.cz * side * meters + localZ * meters - originZ;
        const x1 = x0 + meters;
        const z1 = z0 + meters;
        const y = 0.55;
        positions.push(
          x0, y, z0,
          x1, y, z0,
          x1, y, z1,
          x0, y, z1,
        );
        indices.push(vertex, vertex + 1, vertex + 2, vertex, vertex + 2, vertex + 3);
        for (let i = 0; i < 4; i++)
          colors.push(color.type[0], color.type[1], color.type[2], color.density);
        vertex += 4;
      }
    }
    if (positions.length === 0) return;
    const material = new StandardMaterial(`zone-material-${key}`, scene);
    material.disableLighting = true;
    material.backFaceCulling = false;
    material.alpha = 0.72;
    setInfoRole(material, "overlay");
    materials.set(key, material);
    const mesh = new Mesh(`zone-layer-${key}`, scene);
    mesh.material = material;
    mesh.isPickable = false;
    const data = new VertexData();
    data.positions = positions;
    data.indices = indices;
    data.colors = colors;
    data.applyToMesh(mesh);
    meshes.set(key, mesh);
  };
  const refreshVisible = () => {
    for (const mesh of meshes.values()) mesh.setEnabled(visible);
  };
  const unsubscribeChunk = client.onChunkData(updateChunk);
  const unsubscribeDelta = client.onWorldDelta(() => {
    // The chunk stream sends fresh chunk.data for every zone delta.
  });

  return {
    setVisible(value: boolean) {
      visible = value;
      if (value) {
        for (const message of chunkCache.values()) updateChunk(message);
      } else {
        refreshVisible();
      }
    },
    updateChunk,
    dispose() {
      unsubscribeChunk();
      unsubscribeDelta();
      chunkCache.clear();
      for (const key of [...meshes.keys(), ...materials.keys()])
        disposeChunk(key);
    },
  };
}
