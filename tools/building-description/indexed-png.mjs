import { deflateSync, inflateSync } from "node:zlib";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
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

function encodePng(width, height, colorType, pixels, palette, transparency) {
  const channels = colorType === 6 ? 4 : 1;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    pixels.length !== width * height * channels
  ) {
    throw new RangeError("PNG dimensions do not match pixel data");
  }
  const scanlines = Buffer.alloc(height * (width * channels + 1));
  for (let row = 0; row < height; row += 1) {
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
  const chunks = [chunk("IHDR", header)];
  if (palette) {
    chunks.push(
      chunk(
        "PLTE",
        Buffer.from(
          Array.from({ length: palette.length / 4 }, (_, index) => [
            palette[index * 4],
            palette[index * 4 + 1],
            palette[index * 4 + 2],
          ]).flat(),
        ),
      ),
    );
    if (transparency?.some((alpha) => alpha !== 255)) {
      let end = transparency.length;
      while (end > 0 && transparency[end - 1] === 255) end -= 1;
      chunks.push(chunk("tRNS", Buffer.from(transparency.subarray(0, end))));
    }
  }
  chunks.push(chunk("IDAT", deflateSync(scanlines)));
  chunks.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat([signature, ...chunks]);
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const cornerDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= cornerDistance) {
    return left;
  }
  return aboveDistance <= cornerDistance ? above : upperLeft;
}

function parsePng(buffer, expectedColorType) {
  if (!buffer.subarray(0, signature.length).equals(signature)) {
    throw new Error("Invalid PNG signature");
  }
  let offset = signature.length;
  let width;
  let height;
  let colorType;
  let bitDepth;
  let palette;
  let transparency;
  const compressed = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error("Truncated PNG chunk");
    const data = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error("Unsupported PNG compression, filter, or interlace");
      }
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      transparency = data;
    } else if (type === "IDAT") {
      compressed.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || colorType !== expectedColorType) {
    throw new Error("PNG has an unsupported color format");
  }
  if (expectedColorType === 3 && (!palette || palette.length % 3 !== 0)) {
    throw new Error("Indexed PNG has no valid palette");
  }
  const bytesPerPixel = expectedColorType === 3 ? 1 : 1;
  const stride = width * bytesPerPixel;
  const raw = inflateSync(Buffer.concat(compressed));
  if (raw.length !== height * (stride + 1)) {
    throw new Error("PNG pixel data has invalid dimensions");
  }
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x += 1) {
      const rawValue = raw[rowStart + x + 1];
      const left =
        x >= bytesPerPixel ? pixels[y * width + x - bytesPerPixel] : 0;
      const above = y > 0 ? pixels[(y - 1) * width + x] : 0;
      const upperLeft =
        y > 0 && x >= bytesPerPixel
          ? pixels[(y - 1) * width + x - bytesPerPixel]
          : 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? above
              : filter === 3
                ? Math.floor((left + above) / 2)
                : filter === 4
                  ? paeth(left, above, upperLeft)
                  : undefined;
      if (predictor === undefined)
        throw new Error("Unsupported PNG row filter");
      pixels[y * width + x] = (rawValue + predictor) & 0xff;
    }
  }
  return { width, height, pixels, palette, transparency };
}

export function encodeIndexedPng(width, height, pixels, palette, alpha) {
  if (palette.length === 0 || palette.length % 4 !== 0) {
    throw new RangeError("Indexed PNG palette must contain RGBA entries");
  }
  if (pixels.some((index) => index >= palette.length / 4)) {
    throw new RangeError("Indexed PNG contains a color outside its palette");
  }
  return encodePng(width, height, 3, pixels, palette, alpha);
}

export function encodeGrayscalePng(width, height, pixels) {
  return encodePng(width, height, 0, pixels, undefined, undefined);
}

export function decodeIndexedPng(buffer) {
  return parsePng(buffer, 3);
}

export function decodeGrayscalePng(buffer) {
  return parsePng(buffer, 0);
}
