import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sharedConstants = readFileSync(
  resolve(root, "packages/shared/constants.ts"),
  "utf8",
);
function readSharedNumber(name) {
  const matches = [
    ...sharedConstants.matchAll(new RegExp(`\\b${name}:\\s*(\\d+)\\b`, "g")),
  ];
  if (matches.length !== 1) {
    throw new Error(`Expected one shared numeric constant named ${name}.`);
  }
  return Number(matches[0][1]);
}
const paletteWidth =
  readSharedNumber("coreColorCount") / readSharedNumber("coreRampCount");
const paletteHeight = readSharedNumber("coreRampCount");
const paletteSize = readSharedNumber("coreColorCount");
const terrainRampCount = readSharedNumber("terrainRampCount");
const waterRampIndex = readSharedNumber("waterRampIndex");
const buildingRampIndex = readSharedNumber("buildingRampIndex");
const tileSize = readSharedNumber("texturePixelsPerTile");
const surfaces = [
  { name: "grass", hue: 92, saturation: 24, lightness: [22, 58] },
  { name: "dirt", hue: 27, saturation: 32, lightness: [30, 69] },
  { name: "sand", hue: 45, saturation: 33, lightness: [38, 76] },
  { name: "rock", hue: 42, saturation: 11, lightness: [29, 65] },
  { name: "pavement", hue: 164, saturation: 8, lightness: [27, 62] },
  // Display-only surface for peaks above the snow line (B-14); cold blue shadows.
  { name: "snow", hue: 214, saturation: 20, lightness: [58, 92] },
];
const buildingMaterials = [
  { hue: 12, saturation: 38, lightness: [24, 58] },
  { hue: 207, saturation: 31, lightness: [22, 64] },
];
if (
  !Number.isInteger(paletteWidth) ||
  paletteWidth % buildingMaterials.length !== 0 ||
  terrainRampCount !== surfaces.length ||
  waterRampIndex !== terrainRampCount ||
  buildingRampIndex !== waterRampIndex + 1 ||
  paletteHeight !== buildingRampIndex + 1
) {
  throw new Error("The shared palette layout does not match its color ramps.");
}

const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  crcTable[index] = value >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const checksumData = Buffer.concat([typeBytes, data]);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(checksumData));
  return Buffer.concat([header, typeBytes, data, checksum]);
}

function png(width, height, colorType, pixels, palette) {
  const channels = colorType === 6 ? 4 : 1;
  const scanlines = Buffer.alloc(height * (width * channels + 1));
  for (let row = 0; row < height; row++) {
    const offset = row * (width * channels + 1);
    scanlines[offset] = 0;
    Buffer.from(
      pixels.buffer,
      pixels.byteOffset + row * width * channels,
      width * channels,
    ).copy(scanlines, offset + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  const chunks = [
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
  ];
  if (palette) {
    const plte = Buffer.from(palette.flatMap((color) => color.slice(0, 3)));
    chunks.push(chunk("PLTE", plte));
  }
  chunks.push(chunk("IDAT", deflateSync(scanlines)));
  chunks.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function hslToRgb(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360;
  const s = saturation / 100;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const section = h / 60;
  const x = chroma * (1 - Math.abs((section % 2) - 1));
  const [r, g, b] =
    section < 1
      ? [chroma, x, 0]
      : section < 2
        ? [x, chroma, 0]
        : section < 3
          ? [0, chroma, x]
          : section < 4
            ? [0, x, chroma]
            : section < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = l - chroma / 2;
  return [r, g, b].map((value) => Math.round((value + m) * 255));
}

const palette = [];
for (const surface of surfaces) {
  for (let shade = 0; shade < paletteWidth; shade++) {
    const t = shade / (paletteWidth - 1);
    const lightness =
      surface.lightness[0] + (surface.lightness[1] - surface.lightness[0]) * t;
    const hue = surface.hue - 8 + 13 * t;
    palette.push([...hslToRgb(hue, surface.saturation, lightness), 255]);
  }
}
for (let shade = 0; shade < paletteWidth; shade++) {
  const t = shade / (paletteWidth - 1);
  palette.push([...hslToRgb(205 + 5 * t, 17, 18 + 46 * t), 255]);
}
const buildingShades = paletteWidth / buildingMaterials.length;
for (const material of buildingMaterials) {
  for (let shade = 0; shade < buildingShades; shade++) {
    const t = shade / (buildingShades - 1);
    const lightness =
      material.lightness[0] +
      (material.lightness[1] - material.lightness[0]) * t;
    const hue = material.hue - 8 + 13 * t;
    palette.push([...hslToRgb(hue, material.saturation, lightness), 255]);
  }
}
if (palette.length !== paletteSize) {
  throw new Error("Generated palette size does not match shared constants.");
}

const palettePixels = new Uint8Array(paletteSize * 4);
palette.forEach((color, index) => palettePixels.set(color, index * 4));
const palettePath = resolve(root, "assets/palette/core.png");
mkdirSync(dirname(palettePath), { recursive: true });
writeFileSync(palettePath, png(paletteWidth, paletteHeight, 6, palettePixels));

function hash(x, y, seed) {
  let value = Math.imul(x + seed * 31, 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value ^= y + seed * 73;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  return (value ^ (value >>> 16)) >>> 0;
}

function tileShade(x, y) {
  const col = Math.floor(x / 4),
    row = Math.floor(y / 4);
  const joint = x % 4 === 0 || y % 4 === 0;
  return (
    (joint ? 6 : 10 + ((col + row) % 2)) +
    (hash(col, row, 17) % 3) +
    (hash(x, y, 9) % 9 === 0 ? -1 : 0)
  );
}

function textureShade(surface, x, y) {
  const noise = hash(x, y, surface);
  const speckle = noise % 5 === 0 ? 2 : noise % 7 === 0 ? -2 : 0;
  if (surface === 0) {
    const patch = Math.floor(x / 4) + Math.floor(y / 5);
    return 8 + ((patch + (noise % 3) - 1) % 3) + speckle;
  }
  if (surface === 1) {
    const furrow = Math.floor((x + y * 2) / 7) % 3;
    return 7 + furrow + speckle;
  }
  if (surface === 2) {
    const dune = Math.floor((y + Math.floor(x / 4)) / 6) % 3;
    return 8 + dune + speckle;
  }
  if (surface === 3) {
    const strata = Math.floor((y + Math.floor(x / 5)) / 5) % 4;
    const crack = x % 9 === Math.floor(y / 4) % 9;
    return (crack ? 5 : 6 + strata) + speckle;
  }
  if (surface === 5) {
    const drift = Math.floor((x * 2 + y + (noise % 3)) / 9) % 3;
    return 10 + drift + (noise % 11 === 0 ? -2 : 0);
  }
  const joint = x % 8 === 0 || y % 8 === 0;
  const chipped = (noise & 31) === 0;
  return (joint ? 5 : chipped ? 11 : 7 + ((x + y) % 3)) + speckle;
}

const textures = surfaces.map(({ name }, ramp) => ({ name, ramp }));
textures.push({ name: "tile", ramp: readSharedNumber("surfaceRock") });
for (const { name, ramp: surface } of textures) {
  const indexed = new Uint8Array(tileSize * tileSize);
  const rgba = new Uint8Array(tileSize * tileSize * 4);
  for (let y = 0; y < tileSize; y++) {
    for (let x = 0; x < tileSize; x++) {
      const sampleX = x === tileSize - 1 ? 0 : x;
      const sampleY = y === tileSize - 1 ? 0 : y;
      const shade = Math.max(
        0,
        Math.min(
          paletteWidth - 1,
          name === "tile"
            ? tileShade(x, y)
            : textureShade(surface, sampleX, sampleY),
        ),
      );
      const pixel = y * tileSize + x;
      const paletteIndex = surface * paletteWidth + shade;
      indexed[pixel] = paletteIndex;
      rgba.set(palette[paletteIndex], pixel * 4);
    }
  }
  const regularPath = resolve(root, `assets/terrain/${name}.png`);
  const indexedPath = resolve(root, `assets/terrain/indexed/${name}.png`);
  mkdirSync(dirname(regularPath), { recursive: true });
  mkdirSync(dirname(indexedPath), { recursive: true });
  writeFileSync(regularPath, png(tileSize, tileSize, 6, rgba));
  writeFileSync(indexedPath, png(tileSize, tileSize, 3, indexed, palette));
}
