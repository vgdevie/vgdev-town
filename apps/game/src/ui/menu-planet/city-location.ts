/** choosePlanetLocation: seeded planet site for a city by preset, plus distance and direction. */
import { MENU_PLANET, PLANET_MIN_CITY_DISTANCE_DEG } from "@vgdev/shared";
import { elevation } from "./terrain";

export interface PlanetLocation {
  lat: number;
  lon: number;
}

export interface LocatedCity {
  planet: PlanetLocation;
}

export type CityPreset = "coast" | "river-valley" | "plain";

const radians = Math.PI / 180;
const degrees = 180 / Math.PI;
const attemptsPerCity = 20_000;

function randomFor(seed: string, preset: CityPreset) {
  let state = 2_166_136_261;
  for (const character of `${seed}:${preset}`) {
    state = Math.imul(state ^ character.charCodeAt(0), 16_777_619);
  }
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

export function planetDistanceDegrees(
  first: PlanetLocation,
  second: PlanetLocation,
): number {
  const firstLat = first.lat * radians;
  const secondLat = second.lat * radians;
  const latitudeDelta = secondLat - firstLat;
  const longitudeDelta = (second.lon - first.lon) * radians;
  const halfChord =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLat) *
      Math.cos(secondLat) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 2 * Math.asin(Math.sqrt(Math.min(1, halfChord))) * degrees;
}

export function planetDirection({ lat, lon }: PlanetLocation) {
  const latitude = lat * radians;
  const longitude = lon * radians;
  return [
    Math.cos(latitude) * Math.cos(longitude),
    Math.sin(latitude),
    Math.cos(latitude) * Math.sin(longitude),
  ] as const;
}

export function choosePlanetLocation(
  seed: string,
  preset: CityPreset,
  existing: readonly PlanetLocation[] = [],
): PlanetLocation {
  if (
    !/^(0|[1-9]\d*)$/.test(seed) ||
    BigInt(seed) > 18_446_744_073_709_551_615n
  ) {
    throw new RangeError(
      "Planet city seed must be an unsigned 64-bit integer.",
    );
  }
  const random = randomFor(seed, preset);
  const shore = MENU_PLANET.landThreshold;
  const range =
    preset === "coast"
      ? [shore + MENU_PLANET.coastWidth * 0.15, shore + 0.075]
      : preset === "river-valley"
        ? [shore + 0.07, shore + 0.19]
        : [shore + 0.035, shore + 0.2];

  for (let attempt = 0; attempt < attemptsPerCity; attempt += 1) {
    const y = random() * 1.7 - 0.85;
    const angle = random() * Math.PI * 2;
    const radius = Math.sqrt(1 - y * y);
    const location = {
      lat: Math.asin(y) * degrees,
      lon: ((angle * degrees + 180) % 360) - 180,
    };
    const height = elevation([
      Math.cos(angle) * radius,
      y,
      Math.sin(angle) * radius,
    ]);
    if (
      Math.abs(location.lat) > 67 ||
      height < range[0] ||
      height > range[1] ||
      existing.some(
        (other) =>
          planetDistanceDegrees(location, other) < PLANET_MIN_CITY_DISTANCE_DEG,
      )
    ) {
      continue;
    }
    return location;
  }
  throw new Error(
    `Unable to find a suitable planet location for preset "${preset}" and seed ${seed}.`,
  );
}
