import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const wasm = (
  await import(pathToFileURL(resolve(process.argv[2], "map_core.js")).href)
).default;
assert.deepEqual(wasm.mapPresetIds().split(","), [
  "plain",
  "coast",
  "islands",
  "river-valley",
  "mountains",
]);
for (const id of wasm.mapPresetIds().split(",")) {
  assert.equal(JSON.parse(wasm.mapPresetJson(id)).id, id);
  const generator = new wasm.MapGenerator(
    "18446744073709551615",
    id,
    -16,
    -16,
    15,
    15,
    0,
  );
  const first = generator.generateChunk(-1, -1);
  assert.equal(Buffer.from(first.subarray(0, 4)).toString(), "VGCH");
  generator.generateChunk(0, 0);
  generator.generateChunk(1, 0);
  assert.deepEqual(generator.generateChunk(-1, -1), first);
  assert.throws(() => generator.generateChunk(2, 0));
  generator.free();
}
const golden = new wasm.MapGenerator(
  "18446744073709551615",
  "mountains",
  -16,
  -16,
  15,
  15,
  0,
);
let hash = 0xcbf29ce484222325n;
for (const byte of golden.generateChunk(-1, -1)) {
  hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
}
assert.equal(hash, 0x1916cb5d9e8ef6f4n);
golden.free();
const coast = new wasm.MapGenerator("42", "coast", 0, 0, 127, 127, 0);
function waterMask(encoded) {
  const sections = inflateSync(encoded.subarray(10));
  for (let offset = 0; offset < sections.length;) {
    const id = sections[offset];
    const length = sections.readUInt32LE(offset + 1);
    offset += 5;
    if (id === 4) return sections.subarray(offset, offset + 32);
    offset += length;
  }
  throw new Error("water section missing");
}
assert.ok(waterMask(coast.generateChunk(0, 0)).every((byte) => byte === 255));
const coastalMask = waterMask(coast.generateChunk(1, 0));
assert.ok(coastalMask.some((byte) => byte !== 0));
assert.ok(coastalMask.some((byte) => byte !== 255));
coast.free();
assert.throws(
  () => new wasm.MapGenerator("18446744073709551616", "plain", 0, 0, 1, 1, 0),
);
assert.throws(() => new wasm.MapGenerator("1", "plain", 0, 0, 1, 1, 32768));
assert.throws(() => wasm.mapPresetJson("missing"));
console.log("map-core WASM smoke tests passed");
