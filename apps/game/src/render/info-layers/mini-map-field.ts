/** Tile colours of a layer chunk for the mini-map: the layer drawn as a field. */
// spec: 38#интерфейс
import { GAME_CONSTANTS, type LayerChunkData } from "@vgdev/shared";
import { ZONE_OCCUPIED_BIT, type InfoLayerDefinition } from "./registry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const STRIDE = 7;

/**
 * RGBA per tile, row by row along Z; transparent where the layer has no data.
 * `undefined` when the chunk message does not change the field.
 */
export function layerTileColors(
  layer: InfoLayerDefinition,
  chunk: LayerChunkData,
): Uint8ClampedArray | undefined {
  const buffer =
    layer.source === "people"
      ? chunk.buildings
      : layer.methods.includes("field")
        ? chunk.field
        : chunk.lines;
  if (!buffer) return undefined;
  const steps = GAME_CONSTANTS.infoLayers.paletteSteps;
  const rgb = (layer.categories ?? layer.palette).map((color) =>
    [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)),
  );
  const pixels = new Uint8ClampedArray(side * side * 4);
  // A free lane must not hide congestion in the same mini-map pixel.
  const worst =
    layer.source === "traffic" ? new Uint8Array(side * side) : undefined;
  const paint = (tile: number, value: number) => {
    if (value === 0) return;
    if (worst) {
      if (value <= worst[tile]!) return;
      worst[tile] = value;
    }
    const index = layer.categories
      ? (value % ZONE_OCCUPIED_BIT) - 1
      : Math.min(steps - 1, Math.floor(((value - 1) * steps) / 255));
    const color = rgb[index];
    if (color) pixels.set([...color, 255], tile * 4);
  };
  if (layer.methods.includes("field")) {
    new Uint8Array(buffer).forEach((value, tile) => paint(tile, value));
    return pixels;
  }
  if (layer.source === "people") {
    const rows = new Int32Array(buffer);
    for (let i = 0; i < rows.length; i += 3) {
      const x = rows[i] - chunk.cx * side,
        z = rows[i + 1] - chunk.cz * side;
      paint(z * side + x, rows[i + 2]);
    }
    return pixels;
  }
  const lines = new Float32Array(buffer);
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  for (let start = 0; start < lines.length; start += STRIDE) {
    const x0 = lines[start]!;
    const z0 = lines[start + 2]!;
    const x1 = lines[start + 3]!;
    const z1 = lines[start + 5]!;
    const parts = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / meters));
    for (let part = 0; part <= parts; part++) {
      const x = Math.floor((x0 + ((x1 - x0) * part) / parts) / meters);
      const z = Math.floor((z0 + ((z1 - z0) * part) / parts) / meters);
      if (x < 0 || z < 0 || x >= side || z >= side) continue;
      paint(z * side + x, lines[start + 6]!);
    }
  }
  return pixels;
}
