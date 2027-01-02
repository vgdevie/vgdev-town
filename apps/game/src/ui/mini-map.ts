/** createMiniMap: collapsible overview map built from scanned chunks, with navigation and clock. */
import {
  GAME_CONSTANTS,
  type ChunkCoordinate,
  type ChunkDataMessage,
  type WorldBounds,
} from "@vgdev/shared";
import { createIcon } from "./icons";
import { decodeMiniMapChunk, miniMapPositionToWorld } from "./mini-map-data";
import { UI_STRINGS } from "./strings";

export interface MiniMapTransport {
  want(list: readonly [cx: number, cz: number, priority: number][]): void;
  release(list: readonly ChunkCoordinate[]): void;
  hasChunk(cx: number, cz: number): boolean;
}

export interface MiniMap {
  hasRoad(x: number, z: number): boolean;
  root: HTMLElement;
  startScan(): void;
  receiveChunk(message: ChunkDataMessage, encoded: ArrayBuffer): void;
  updateCamera(globalX: number, globalZ: number): void;
  updateGameTime(seconds: number): void;
  refresh(): void;
  /** White map with a layer over it, or the plain map. */
  setLayer(active: boolean): void;
  /** RGBA per tile of a chunk, row by row along Z. */
  setLayerChunk(
    cx: number,
    cz: number,
    colors: Uint8ClampedArray | undefined,
  ): void;
  createSnapshot(): string;
  dispose(): void;
}

interface ScanRequest {
  received: boolean;
}

function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function createMiniMap(
  container: HTMLElement,
  bounds: WorldBounds,
  transport: MiniMapTransport,
  onError: (error: Error) => void,
  onNavigate: (globalX: number, globalZ: number) => void,
): MiniMap {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const width = bounds.maxX - bounds.minX + 1;
  const height = bounds.maxZ - bounds.minZ + 1;
  const root = document.createElement("section");
  root.className = "mini-map";
  root.setAttribute("aria-label", strings.miniMapTitle);

  const toggle = document.createElement("button");
  toggle.className = "mini-map__toggle";
  toggle.type = "button";
  toggle.setAttribute("aria-label", strings.miniMapTitle);
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "game-mini-map");
  toggle.title = strings.miniMapTitle;
  const toggleLabel = document.createElement("span");
  toggleLabel.className = "visually-hidden";
  toggleLabel.textContent = strings.miniMapTitle;
  toggle.append(createIcon("map"), toggleLabel);

  const panel = document.createElement("div");
  panel.className = "mini-map__panel";
  panel.id = "game-mini-map";
  panel.hidden = true;
  const viewport = document.createElement("button");
  viewport.className = "mini-map__viewport";
  viewport.type = "button";
  viewport.setAttribute("aria-label", strings.miniMapNavigate);
  const canvas = document.createElement("canvas");
  canvas.className = "mini-map__canvas";
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute("aria-label", strings.miniMapCanvasLabel);
  const marker = document.createElement("span");
  marker.className = "mini-map__camera";
  marker.setAttribute("aria-hidden", "true");
  const clock = document.createElement("time");
  clock.className = "mini-map__time";
  clock.setAttribute("aria-label", strings.gameTime);
  let displayedMinute = -1;
  const updateGameTime = (seconds: number) => {
    const { gameDaySeconds, hoursPerDay, minutesPerHour } =
      GAME_CONSTANTS.traffic;
    if (!Number.isFinite(seconds) || seconds < 0 || seconds >= gameDaySeconds) {
      throw new RangeError("Invalid simulation time.");
    }
    const minute = Math.floor(
      (seconds * hoursPerDay * minutesPerHour) / gameDaySeconds,
    );
    if (minute === displayedMinute) return;
    displayedMinute = minute;
    const text = `${String(Math.floor(minute / minutesPerHour)).padStart(2, "0")}:${String(minute % minutesPerHour).padStart(2, "0")}`;
    clock.dateTime = text;
    clock.textContent = text;
  };
  updateGameTime(
    (GAME_CONSTANTS.traffic.gameStartHour *
      GAME_CONSTANTS.traffic.gameDaySeconds) /
      GAME_CONSTANTS.traffic.hoursPerDay,
  );
  viewport.append(canvas, marker, clock);
  panel.append(viewport);
  root.append(toggle, panel);
  container.append(root);

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Unable to create the mini-map canvas context.");
  }
  const image = context.createImageData(width, height);
  const bytesPerPixel = image.data.length / (width * height);
  const background = [38, 54, 52, 255] as const;
  for (
    let offset = 0;
    offset < image.data.length;
    offset += background.length
  ) {
    image.data.set(background, offset);
  }
  const terrain = Uint8ClampedArray.from(image.data);
  const roadCounts = new Uint16Array(width * height);
  const buildings = new Uint8Array(width * height);
  const roadPixels = new Map<string, number[]>();
  const roadColor = [176, 172, 160] as const;
  const buildingColor = [214, 122, 92] as const;
  const pixelOf = (tileX: number, tileZ: number): number | undefined =>
    tileX < bounds.minX ||
    tileX > bounds.maxX ||
    tileZ < bounds.minZ ||
    tileZ > bounds.maxZ
      ? undefined
      : ((bounds.maxZ - tileZ) * width + tileX - bounds.minX) * bytesPerPixel;
  const paint = (pixel: number) => {
    const tile = pixel / bytesPerPixel;
    const color = buildings[tile]
      ? buildingColor
      : roadCounts[tile] > 0
        ? roadColor
        : terrain.subarray(pixel, pixel + 3);
    image.data[pixel] = color[0];
    image.data[pixel + 1] = color[1];
    image.data[pixel + 2] = color[2];
    image.data[pixel + 3] = 255;
  };

  let drawRequest: number | undefined;
  let layerColors: Map<string, Uint8ClampedArray> | undefined;
  let open = false;
  let disposed = false;
  let failed = false;
  const surfaceColors: Partial<Record<number, number[]>> = {
    [GAME_CONSTANTS.terrain.surfaceDirt]: [152, 116, 83],
    [GAME_CONSTANTS.terrain.surfaceSand]: [214, 195, 142],
    [GAME_CONSTANTS.terrain.surfaceRock]: [128, 123, 112],
    [GAME_CONSTANTS.terrain.surfacePavement]: [106, 122, 118],
    [GAME_CONSTANTS.terrain.surfaceTile]: [182, 173, 156],
  };
  let scanStarted = false;
  let cameraX = 0.5;
  let cameraY = 0.5;
  let nextScanIndex = 0;
  const scanRequests = new Map<string, ScanRequest>();
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const minChunkX = Math.floor(bounds.minX / side);
  const minChunkZ = Math.floor(bounds.minZ / side);
  const chunksWide = Math.floor(bounds.maxX / side) - minChunkX + 1;
  const chunksDeep = Math.floor(bounds.maxZ / side) - minChunkZ + 1;
  const scanChunkCount = chunksWide * chunksDeep;

  const draw = () => {
    context.putImageData(layerColors ? layerImage() : image, 0, 0);
    context.strokeStyle = "#d9c46c";
    context.lineWidth = 1;
    context.strokeRect(0, 0, width, height);
  };
  /** The white world: the map in light tones with the layer over it. */
  const layerImage = (): ImageData => {
    const painted = context.createImageData(width, height);
    for (let offset = 0; offset < image.data.length; offset += bytesPerPixel) {
      const light =
        0.299 * image.data[offset]! +
        0.587 * image.data[offset + 1]! +
        0.114 * image.data[offset + 2]!;
      const tone = 185 + light * 0.27;
      painted.data.set([tone - 8, tone, tone + 6, 255], offset);
    }
    for (const [key, colors] of layerColors!) {
      const [cx, cz] = key.split(",").map(Number) as [number, number];
      for (let tile = 0; tile < side * side; tile++) {
        if (!colors[tile * 4 + 3]) continue;
        const pixel = pixelOf(
          cx * side + (tile % side),
          cz * side + Math.floor(tile / side),
        );
        if (pixel === undefined) continue;
        painted.data.set(colors.subarray(tile * 4, tile * 4 + 4), pixel);
      }
    }
    return painted;
  };
  const refresh = () => {
    if (!open || drawRequest !== undefined) return;
    drawRequest = requestAnimationFrame(() => {
      drawRequest = undefined;
      if (open) draw();
    });
  };
  const fail = (error: Error) => {
    if (failed || disposed) return;
    failed = true;
    for (const key of scanRequests.keys()) {
      const [cx, cz] = key.split(",").map(Number);
      releaseScanChunk(cx, cz);
    }
    scanRequests.clear();
    root.remove();
    onError(error);
  };
  const pumpScan = () => {
    if (disposed || failed) return;
    const wanted: [number, number, number][] = [];
    while (
      nextScanIndex < scanChunkCount &&
      scanRequests.size + wanted.length <
        GAME_CONSTANTS.streaming.miniMapChunksPerBatch
    ) {
      const index = nextScanIndex++;
      const cx = minChunkX + (index % chunksWide);
      const cz = minChunkZ + Math.floor(index / chunksWide);
      if (transport.hasChunk(cx, cz)) continue;
      scanRequests.set(chunkKey(cx, cz), { received: false });
      wanted.push([cx, cz, GAME_CONSTANTS.streaming.chunkPriorityBackground]);
    }
    if (wanted.length) {
      try {
        transport.want(wanted);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
  };
  const releaseScanChunk = (cx: number, cz: number) => {
    if (!transport.hasChunk(cx, cz)) transport.release([[cx, cz]]);
  };

  const onToggle = () => {
    open = !open;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) draw();
  };
  toggle.addEventListener("click", onToggle);
  viewport.addEventListener("click", (event) => {
    if (event.detail === 0) {
      onNavigate(...miniMapPositionToWorld(bounds, cameraX, cameraY));
      return;
    }
    const rect = viewport.getBoundingClientRect();
    onNavigate(
      ...miniMapPositionToWorld(
        bounds,
        (event.clientX - rect.left) / rect.width,
        (event.clientY - rect.top) / rect.height,
      ),
    );
  });
  viewport.addEventListener("keydown", (event) => {
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    onNavigate(
      ...miniMapPositionToWorld(
        bounds,
        cameraX + (direction[0] * side) / width,
        cameraY + (direction[1] * side) / height,
      ),
    );
  });

  return {
    root,
    hasRoad(x, z) {
      const pixel = pixelOf(x, z);
      return pixel !== undefined && roadCounts[pixel / bytesPerPixel] > 0;
    },
    updateGameTime,
    startScan() {
      if (scanStarted || disposed || failed) return;
      scanStarted = true;
      pumpScan();
    },
    receiveChunk(message, encoded) {
      const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
      if (
        message.cx * side > bounds.maxX ||
        (message.cx + 1) * side <= bounds.minX ||
        message.cz * side > bounds.maxZ ||
        (message.cz + 1) * side <= bounds.minZ
      )
        return;
      // The mesh queue transfers these buffers before decoding finishes.
      const buildingMask =
        message.buffers[1] instanceof ArrayBuffer
          ? new Uint8Array(message.buffers[1].slice(0))
          : undefined;
      const scan = scanRequests.get(chunkKey(message.cx, message.cz));
      const scanResponse = scan !== undefined && !scan.received;
      if (scanResponse) scan.received = true;
      void decodeMiniMapChunk(encoded)
        .then(({ heights, surfaces, waterMask, roadTiles }) => {
          const chunkTiles = chunkKey(message.cx, message.cz);
          const touched = new Set<number>();
          for (const pixel of roadPixels.get(chunkTiles) ?? []) {
            roadCounts[pixel / bytesPerPixel] -= 1;
            touched.add(pixel);
          }
          const nextRoadPixels: number[] = [];
          for (const [x, z] of roadTiles) {
            const pixel = pixelOf(message.cx * side + x, message.cz * side + z);
            if (pixel === undefined) continue;
            roadCounts[pixel / bytesPerPixel] += 1;
            nextRoadPixels.push(pixel);
            touched.add(pixel);
          }
          if (nextRoadPixels.length) roadPixels.set(chunkTiles, nextRoadPixels);
          else roadPixels.delete(chunkTiles);
          for (let z = 0; z < side; z++) {
            const tileZ = message.cz * side + z;
            if (tileZ < bounds.minZ || tileZ > bounds.maxZ) continue;
            for (let x = 0; x < side; x++) {
              const tileX = message.cx * side + x;
              if (tileX < bounds.minX || tileX > bounds.maxX) continue;
              const tile = z * side + x;
              const pixel =
                ((bounds.maxZ - tileZ) * width + tileX - bounds.minX) *
                bytesPerPixel;
              buildings[pixel / bytesPerPixel] =
                buildingMask && buildingMask.length * 8 >= side * side
                  ? (buildingMask[tile >>> 3] >>> (tile % 8)) & 1
                  : 0;
              touched.add(pixel);
              const water = (waterMask[tile >>> 3] >>> (tile % 8)) & 1;
              if (water) {
                terrain[pixel] = 57;
                terrain[pixel + 1] = 127;
                terrain[pixel + 2] = 156;
              } else {
                let elevationSteps = 0;
                const firstCorner =
                  tile * GAME_CONSTANTS.terrain.cornersPerTile;
                for (
                  let corner = 0;
                  corner < GAME_CONSTANTS.terrain.cornersPerTile;
                  corner++
                ) {
                  elevationSteps += heights[firstCorner + corner];
                }
                const elevationMeters =
                  (elevationSteps / GAME_CONSTANTS.terrain.cornersPerTile) *
                  GAME_CONSTANTS.terrain.heightStepMeters;
                const relief =
                  1 -
                  Math.exp(
                    -Math.max(0, elevationMeters) /
                      GAME_CONSTANTS.grid.metersPerTile,
                  );
                const color = surfaceColors[surfaces[tile]];
                if (color) {
                  for (let channel = 0; channel < 3; channel++)
                    terrain[pixel + channel] = Math.round(
                      color[channel] * (0.8 + 0.2 * relief),
                    );
                  continue;
                }
                terrain[pixel] = Math.round(65 + 105 * relief);
                terrain[pixel + 1] = Math.round(104 + 58 * relief);
                terrain[pixel + 2] = Math.round(67 + 28 * relief);
              }
            }
          }
          for (const pixel of touched) paint(pixel);
          refresh();
        })
        .catch((error: unknown) => {
          fail(error instanceof Error ? error : new Error(String(error)));
        })
        .finally(() => {
          if (!scanResponse) return;
          if (!scanRequests.delete(chunkKey(message.cx, message.cz))) return;
          releaseScanChunk(message.cx, message.cz);
          pumpScan();
        });
    },
    updateCamera(globalX, globalZ) {
      const metersPerTile = GAME_CONSTANTS.grid.metersPerTile;
      const tileX = globalX / metersPerTile;
      const tileZ = globalZ / metersPerTile;
      const x = Math.min(1, Math.max(0, (tileX - bounds.minX) / width));
      const y = Math.min(1, Math.max(0, (bounds.maxZ + 1 - tileZ) / height));
      cameraX = x;
      cameraY = y;
      marker.style.left = `${x * 100}%`;
      marker.style.top = `${y * 100}%`;
    },
    refresh,
    setLayer(active) {
      layerColors = active ? new Map() : undefined;
      refresh();
    },
    setLayerChunk(cx, cz, colors) {
      if (!layerColors) return;
      if (colors) layerColors.set(chunkKey(cx, cz), colors);
      else layerColors.delete(chunkKey(cx, cz));
      refresh();
    },
    createSnapshot() {
      // The thumbnail of a save shows the city, not the layer.
      const layer = layerColors;
      layerColors = undefined;
      draw();
      layerColors = layer;
      const thumbnail = document.createElement("canvas");
      thumbnail.width = 96;
      thumbnail.height = 96;
      const thumbnailContext = thumbnail.getContext("2d");
      if (!thumbnailContext) {
        throw new Error("Unable to create the saved mini-map thumbnail.");
      }
      thumbnailContext.imageSmoothingEnabled = false;
      thumbnailContext.drawImage(
        canvas,
        0,
        0,
        thumbnail.width,
        thumbnail.height,
      );
      if (layer) draw();
      return thumbnail.toDataURL("image/webp", 0.65);
    },
    dispose() {
      disposed = true;
      if (drawRequest !== undefined) cancelAnimationFrame(drawRequest);
      toggle.removeEventListener("click", onToggle);
      for (const key of scanRequests.keys()) {
        const [cx, cz] = key.split(",").map(Number);
        releaseScanChunk(cx, cz);
      }
      scanRequests.clear();
      root.remove();
    },
  };
}
