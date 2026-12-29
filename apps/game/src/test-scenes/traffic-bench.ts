/** Traffic benchmark options, seeded scene plan, URL parameters and report types. */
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
  seed: string;
}

export interface TrafficBenchPlan {
  readonly options: TrafficBenchOptions;
  readonly bounds: {
    readonly min: TileCoordinate;
    readonly max: TileCoordinate;
  };
  readonly commands: readonly SimWorkerCommand[];
  readonly markers: readonly TripMarker[];
  readonly report: TrafficBenchReport;
  readonly hash: string;
}

export interface TrafficBenchReport {
  readonly roadPieces: number;
  readonly intersections: number;
  readonly interchanges: number;
  readonly markers: number;
  readonly residents: number;
  readonly markerCapacity: number;
  readonly expectedVehicles: number;
  readonly estimatedTripDurationSeconds: number;
  readonly targetVehicles: number;
}

function dailyFactor(curve: readonly number[], hour: number): number {
  const index = Math.floor(hour) % curve.length;
  const fraction = hour - Math.floor(hour);
  return (
    curve[index]! +
    (curve[(index + 1) % curve.length]! - curve[index]!) * fraction
  );
}

function peakVehiclesPerUnit(kind: TripMarkerKind): number {
  const { cityTrips, bench, gameDaySeconds, hoursPerDay } =
    GAME_CONSTANTS.traffic;
  const departureRate = (curve: readonly number[]) =>
    (dailyFactor(curve, bench.peakSampleHour) * hoursPerDay) /
    (curve.reduce((sum, value) => sum + value, 0) * gameDaySeconds);
  const commuteOut = departureRate(cityTrips.commuteOut);
  const commuteBack = departureRate(cityTrips.commuteBack);
  const shopping = departureRate(cityTrips.shopping);
  const freight = departureRate(cityTrips.freight);
  const rate = {
    home: commuteOut + shopping,
    work: commuteBack + freight,
    shop: freight,
    depot: freight,
  }[kind];
  return rate * bench.estimatedTripDurationSeconds;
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
  seed: string | number,
): void {
  if (
    !(GAME_CONSTANTS.traffic.bench.sizeOptions as readonly number[]).includes(
      size,
    )
  ) {
    throw new Error(`Unsupported traffic bench size: ${size}`);
  }
  if (!Number.isSafeInteger(vehicles) || vehicles < 1) {
    throw new Error(`Invalid traffic bench vehicle target: ${vehicles}`);
  }
  if (
    (typeof seed === "number" && !Number.isSafeInteger(seed)) ||
    !/^(0|[1-9][0-9]*)$/.test(String(seed)) ||
    BigInt(seed) > 0xffff_ffff_ffff_ffffn
  ) {
    throw new Error(`Invalid traffic bench seed: ${seed}`);
  }
}

export function createTrafficBenchPlan(
  size: number,
  vehicles: number,
  seed: string | number,
  prepareTerrain = false,
): TrafficBenchPlan {
  validateTrafficBenchOptions(size, vehicles, seed);
  const seedBits = BigInt(seed);
  const foldedSeed = Number(BigInt.asUintN(32, seedBits ^ (seedBits >> 32n)));
  const random = mulberry32(foldedSeed ^ (size * 0x9e3779b1));
  const half = size / 2;
  const block = GAME_CONSTANTS.traffic.bench.blockTiles;
  const inset = block / 2;
  const min: TileCoordinate = [-half + inset, -half + inset];
  const max: TileCoordinate = [half - 1 - inset, half - 1 - inset];
  const roadLength = max[0] - min[0] + 1;
  const arterialEvery = GAME_CONSTANTS.traffic.bench.arterialEveryBlocks;
  const commands: SimWorkerCommand[] = [];

  if (prepareTerrain) {
    commands.push({
      t: "terrain.edit",
      op: "flatten",
      area: { kind: "area", min, max },
      amount: 0,
      sharp: false,
    });
  }

  let roadPieces = 0;
  let gridLines = 0;
  for (let coordinate = min[0]; coordinate <= max[0]; coordinate += block) {
    const isArterial = ((coordinate - min[0]) / block) % arterialEvery === 0;
    commands.push({
      t: "road.build",
      path: [
        [coordinate, min[1]],
        [coordinate, max[1]],
      ],
      profile: isArterial ? "transit" : "street",
      heightMode: "follow",
      level: 0,
    });
    roadPieces += roadLength;
    gridLines += 1;
  }
  for (let coordinate = min[1]; coordinate <= max[1]; coordinate += block) {
    const isArterial = ((coordinate - min[1]) / block) % arterialEvery === 0;
    commands.push({
      t: "road.build",
      path: [
        [min[0], coordinate],
        [max[0], coordinate],
      ],
      profile: isArterial ? "transit" : "street",
      heightMode: "follow",
      level: 0,
    });
    roadPieces += roadLength;
  }

  const hasHighway = size >= GAME_CONSTANTS.traffic.bench.highwayMinSizeTiles;
  const templateOrigins = hasHighway ? [-size / 4, size / 4] : [];
  if (hasHighway) {
    commands.push({
      t: "road.build",
      path: [
        [min[0], 0],
        [max[0], 0],
      ],
      profile: "highway",
      heightMode: "fixed",
      level: 1,
    });
    roadPieces += roadLength;
    for (const originX of templateOrigins) {
      commands.push({
        t: "template.place",
        id: "diamond",
        origin: [originX, 0],
        rotation: 0,
      });
    }
  }

  const units = GAME_CONSTANTS.traffic.cityTrips.unitsPerMarkerSize;
  const kinds: readonly TripMarkerKind[] = ["home", "work", "shop", "depot"];
  const shares = GAME_CONSTANTS.traffic.bench.markerShares;
  const averageMarkerSize =
    (GAME_CONSTANTS.worldFormat.maxTripMarkerSize + 1) / 2;
  const expectedVehiclesPerMarker = kinds.reduce(
    (sum, kind, index) =>
      sum +
      (shares[index]! / 100) *
        units[index]! *
        averageMarkerSize *
        peakVehiclesPerUnit(kind),
    0,
  );
  const markerCount = Math.min(
    GAME_CONSTANTS.worldFormat.maxTripMarkers,
    Math.max(1, Math.ceil(vehicles / expectedVehiclesPerMarker)),
  );

  const candidates: TileCoordinate[] = [];
  const candidateKeys = new Set<string>();
  const addCandidate = (tile: TileCoordinate) => {
    if (
      tile[0] >= min[0] &&
      tile[0] <= max[0] &&
      tile[1] >= min[1] &&
      tile[1] <= max[1] &&
      !(hasHighway && tile[1] === 0)
    ) {
      const key = `${tile[0]},${tile[1]}`;
      if (candidateKeys.has(key)) return;
      candidateKeys.add(key);
      candidates.push(tile);
    }
  };
  for (let z = min[1] + inset; z < max[1]; z += block) {
    for (let x = min[0]; x + inset < max[0]; x += block) {
      for (const offset of [1, 3, 5, 7]) {
        addCandidate([x + offset, z]);
        addCandidate([x + 1, z + offset]);
      }
    }
  }
  for (let index = candidates.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [candidates[index], candidates[swap]] = [
      candidates[swap],
      candidates[index],
    ];
  }
  candidates.sort(
    ([x1, z1], [x2, z2]) =>
      x1 * x1 + z1 * z1 - (x2 * x2 + z2 * z2),
  );

  const markers: TripMarker[] = [];
  for (
    let index = 0;
    index < markerCount && index < candidates.length;
    index += 1
  ) {
    const roll = random() * 100;
    let kindIndex = 0;
    let cumulative = shares[0];
    while (roll > cumulative && kindIndex < kinds.length - 1) {
      kindIndex += 1;
      cumulative += shares[kindIndex];
    }
    const size =
      1 + Math.floor(random() * GAME_CONSTANTS.worldFormat.maxTripMarkerSize);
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

  const markerCapacity = markers.reduce(
    (sum, marker) => sum + units[kinds.indexOf(marker.kind)] * marker.size,
    0,
  );
  const residents = markers.reduce(
    (sum, marker) =>
      sum + (marker.kind === "home" ? units[0] * marker.size : 0),
    0,
  );
  const expectedVehicles = markers.reduce(
    (sum, marker) =>
      sum +
      units[kinds.indexOf(marker.kind)] *
        marker.size *
        peakVehiclesPerUnit(marker.kind),
    0,
  );
  const serializable = JSON.stringify({
    size,
    vehicles,
    seed: String(seed),
    commands,
  });

  return {
    options: { size, vehicles, seed: String(seed) },
    bounds: { min, max },
    commands,
    markers,
    report: {
      roadPieces,
      intersections: gridLines ** 2,
      interchanges: templateOrigins.length,
      markers: markers.length,
      residents,
      markerCapacity,
      expectedVehicles,
      estimatedTripDurationSeconds:
        GAME_CONSTANTS.traffic.bench.estimatedTripDurationSeconds,
      targetVehicles: vehicles,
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
  const seed = parameters.get("seed") ?? "42";
  validateTrafficBenchOptions(size, vehicles, seed);
  return { size, vehicles, seed };
}
