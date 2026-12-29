/** Planet noise terrain shared by GLSL and CPU: elevation and cityDirections. */
import { MENU_PLANET, PLANET_SEED } from "@vgdev/shared";

const hashScale = [0.1031, 0.11369, 0.13787] as const;
const hashSeedScale = 0.0137;
const hashBias = 19.19;
const terrainOffset = [9.8, -3.9, 8.1] as const;
const octaves = [
  [1, 0, 0.57],
  [2.03, 23.4, 0.27],
  [4.11, -12.3, 0.11],
  [8.23, 8.9, 0.05],
] as const;

type Direction = readonly [number, number, number];
const fract = (value: number) => value - Math.floor(value);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const fade = (t: number) => t * t * (3 - 2 * t);
const gl = (value: number) =>
  Number.isInteger(value) ? value.toFixed(1) : String(value);

export const hashShader = `
float hash(vec3 p) {
  p = fract((p + vec3(uSeed * ${hashSeedScale})) * vec3(${hashScale.join(", ")}));
  p += dot(p, p.yzx + ${hashBias});
  return fract((p.x + p.y) * p.z);
}`;

export const fbmShader = `
float fbm(vec3 p) {
  return ${octaves
    .map(
      ([frequency, offset, weight]) =>
        `noise3(p * ${gl(frequency)} + ${gl(offset)}) * ${weight}`,
    )
    .join("\n       + ")};
}

float elevation(vec3 p) {
  return fbm(p * ${MENU_PLANET.terrainFrequency} + vec3(${terrainOffset.map(gl).join(", ")}));
}`;

function hash(ix: number, iy: number, iz: number) {
  const offset = PLANET_SEED * hashSeedScale;
  const x = fract((ix + offset) * hashScale[0]);
  const y = fract((iy + offset) * hashScale[1]);
  const z = fract((iz + offset) * hashScale[2]);
  const d = x * (y + hashBias) + y * (z + hashBias) + z * (x + hashBias);
  return fract((x + y + 2 * d) * (z + d));
}

function noise(x: number, y: number, z: number) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const k = Math.floor(z);
  const u = fade(x - i);
  const v = fade(y - j);
  const w = fade(z - k);
  const slice = (depth: number) =>
    mix(
      mix(hash(i, j, depth), hash(i + 1, j, depth), u),
      mix(hash(i, j + 1, depth), hash(i + 1, j + 1, depth), u),
      v,
    );
  return mix(slice(k), slice(k + 1), w);
}

export function elevation(direction: Direction) {
  const [x, y, z] = direction.map(
    (component, axis) =>
      component * MENU_PLANET.terrainFrequency + terrainOffset[axis],
  );
  return octaves.reduce(
    (height, [frequency, offset, weight]) =>
      height +
      weight *
        noise(
          x * frequency + offset,
          y * frequency + offset,
          z * frequency + offset,
        ),
    0,
  );
}

export function cityDirections() {
  let seed = PLANET_SEED;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const cities: Direction[] = [];
  for (
    let attempt = 0;
    attempt < MENU_PLANET.cityCount * 100 &&
    cities.length < MENU_PLANET.cityCount;
    attempt++
  ) {
    const y = (random() * 2 - 1) * 0.79;
    const radius = Math.sqrt(1 - y * y);
    const angle = random() * Math.PI * 2;
    const p: Direction = [
      Math.cos(angle) * radius,
      y,
      Math.sin(angle) * radius,
    ];
    if (elevation(p) < MENU_PLANET.landThreshold + MENU_PLANET.coastWidth)
      continue;
    if (cities.some(([a, b, c]) => a * p[0] + b * p[1] + c * p[2] > 0.998))
      continue;
    cities.push(p);
  }
  if (cities.length !== MENU_PLANET.cityCount) {
    throw new Error(
      `Menu planet generated only ${cities.length} decorative cities.`,
    );
  }
  return cities;
}
