import {
  GAME_CONSTANTS,
  type SimWorkerCommand,
  type TripMarker,
  type TripMarkerKind,
  type TileCoordinate,
} from "@vgdev/shared";

export interface TrafficBenchOptions {
  size: number;
  vehicles: number;
  seed: number;
}

export interface TrafficBenchPlan {
  readonly options: TrafficBenchOptions;
  readonly bounds: {
    readonly min: TileCoordinate;
    readonly max: TileCoordinate;
  };
  readonly commands: readonly SimWorkerCommand[];
  readonly markers: readonly TripMarker[];
  readonly report: {
    readonly roadPieces: number;
    readonly intersections: number;
    readonly interchanges: number;
    readonly markers: number;
    readonly estimatedVehicles: number;
  };
  readonly hash: string;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function validateTrafficBenchOptions(
  size: number,
  vehicles: number,
  seed: number,
): void {
  if (!(GAME_CONSTANTS.traffic.bench.sizeOptions as readonly number[]).includes(size)) {
    throw new Error(`Unsupported traffic bench size: ${size}`);
  }
  if (!Number.isSafeInteger(vehicles) || vehicles < 1) {
    throw new Error(`Invalid traffic bench vehicle target: ${vehicles}`);
  }
  if (
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > Number.MAX_SAFE_INTEGER
  ) {
    throw new Error(`Invalid traffic bench seed: ${seed}`);
  }
}

export function createTrafficBenchPlan(
  size: number,
  vehicles: number,
  seed: number,
): TrafficBenchPlan {
  validateTrafficBenchOptions(size, vehicles, seed);
  const random = mulberry32(seed ^ (size * 0x9e3779b1));
  const half = size / 2;
  const min: TileCoordinate = [-half, -half];
  const max: TileCoordinate = [half - 1, half - 1];
  const block = GAME_CONSTANTS.traffic.bench.blockTiles;
  const arterialEvery = GAME_CONSTANTS.traffic.bench.arterialEveryBlocks;
  const commands: SimWorkerCommand[] = [];

  commands.push({
    t: "terrain.edit",
    op: "flatten",
    area: { kind: "area", min, max },
    amount: 0,
    sharp: false,
  });

  let roadPieces = 0;
  for (let coordinate = min[0]; coordinate <= max[0]; coordinate += block) {
    const isArterial =
      ((coordinate - min[0]) / block) % arterialEvery === 0;
    commands.push({
      t: "road.build",
      path: [[coordinate, min[1]], [coordinate, max[1]]],
      profile: isArterial ? "transit" : "street",
      heightMode: "follow",
      level: 0,
    });
    roadPieces += size;
  }
  for (let coordinate = min[1]; coordinate <= max[1]; coordinate += block) {
    const isArterial =
      ((coordinate - min[1]) / block) % arterialEvery === 0;
    commands.push({
      t: "road.build",
      path: [[min[0], coordinate], [max[0], coordinate]],
      profile: isArterial ? "transit" : "street",
      heightMode: "follow",
      level: 0,
    });
    roadPieces += size;
  }

  const interchanges =
    size >= GAME_CONSTANTS.traffic.bench.highwayMinSizeTiles ? 4 : 0;
  if (interchanges > 0) {
    commands.push({
      t: "road.build",
      path: [[min[0], 0], [max[0], 0]],
      profile: "highway",
      heightMode: "follow",
      level: 0,
    });
    roadPieces += size;
    for (const originX of [-size / 4, size / 4]) {
      commands.push({
        t: "template.place",
        id: "diamond",
        origin: [originX, 0],
        rotation: 0,
      });
    }
  }

  const units = GAME_CONSTANTS.traffic.cityTrips.unitsPerMarkerSize;
  const averageUnits =
    (units[0] + units[1] + units[2] + units[3]) / units.length;
  let markerCount = Math.min(
    GAME_CONSTANTS.worldFormat.maxTripMarkers,
    Math.max(1, Math.round(vehicles / averageUnits)),
  );
  markerCount = Math.min(markerCount, Math.floor(size * size / 64));

  const candidates: TileCoordinate[] = [];
  for (let z = min[1] + block / 2; z < max[1]; z += block) {
    for (let x = min[0] + block / 2; x < max[0]; x += block) {
      if (
        interchanges > 0 &&
        (Math.abs(x) <= block || Math.abs(z) <= block)
      ) {
        continue;
      }
      candidates.push([x, z]);
    }
  }
  for (let index = candidates.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [candidates[index], candidates[swap]] = [
      candidates[swap],
      candidates[index],
    ];
  }

  const kinds: readonly TripMarkerKind[] = [
    "home",
    "work",
    "shop",
    "depot",
  ];
  const shares = GAME_CONSTANTS.traffic.bench.markerShares;
  const markers: TripMarker[] = [];
  for (let index = 0; index < markerCount && index < candidates.length; index += 1) {
    const roll = random() * 100;
    let kindIndex = 0;
    let cumulative = shares[0];
    while (roll > cumulative && kindIndex < kinds.length - 1) {
      kindIndex += 1;
      cumulative += shares[kindIndex];
    }
    const size = 1 + Math.floor(random() * GAME_CONSTANTS.worldFormat.maxTripMarkerSize);
    const marker: TripMarker = {
      x: candidates[index][0],
      z: candidates[index][1],
      kind: kinds[kindIndex],
      size,
    };
    markers.push(marker);
    commands.push({
      t: "debug.marker.place",
      tile: [marker.x, marker.z],
      kind: marker.kind,
      size: marker.size,
    });
  }

  const estimatedVehicles = markers.reduce(
    (sum, marker) => sum + units[marker.size - 1],
    0,
  );
  const serializable = JSON.stringify({
    size,
    vehicles,
    seed,
    roadPieces,
    markers,
  });

  return {
    options: { size, vehicles, seed },
    bounds: { min, max },
    commands,
    markers,
    report: {
      roadPieces,
      intersections: roadPieces > 0 ? Math.ceil(size / block) * 2 : 0,
      interchanges,
      markers: markers.length,
      estimatedVehicles,
    },
    hash: hashText(serializable),
  };
}

export function trafficBenchSceneParameters(
  parameters: URLSearchParams,
): TrafficBenchOptions | undefined {
  const test = parameters.get("test");
  if (
    test !== "traffic_bench" &&
    test !== "traffic_10k" &&
    test !== "traffic_20k"
  ) {
    return undefined;
  }
  const size =
    test === "traffic_10k"
      ? 256
      : test === "traffic_20k"
        ? 1024
        : Number(parameters.get("size") ?? "128");
  const vehicles =
    test === "traffic_10k"
      ? 10000
      : test === "traffic_20k"
        ? 20000
        : Number(parameters.get("vehicles") ?? "10000");
  const seed = Number(parameters.get("seed") ?? "42");
  validateTrafficBenchOptions(size, vehicles, seed);
  return { size, vehicles, seed };
}
