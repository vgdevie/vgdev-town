import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { nearestPaletteIndex, medianRgb } from "../../packages/shared/color.ts";

export function parseRegions(values) {
  const regions = values ?? [];
  const parsed = [];
  const names = new Set();
  for (const value of regions) {
    const match = /^([a-z0-9_]+):(-?\d+)[,\s]+(-?\d+)[,\s]+(\d+)[,\s]+(\d+)$/.exec(value);
    if (!match) throw new Error(`Invalid region: ${value}`);
    const [, name, x, y, width, height] = match;
    if (names.has(name)) throw new Error(`Duplicate region name: ${name}`);
    names.add(name);
    parsed.push({
      name,
      region: [Number(x), Number(y), Number(width), Number(height)],
    });
  }
  if (parsed.length === 0) throw new Error("Provide at least one --region.");
  return parsed;
}

export async function decodeReference(path, bytes) {
  const extension = path.toLowerCase().split(".").at(-1);
  if (extension === "png") {
    const image = PNG.sync.read(bytes);
    return { data: image.data, width: image.width, height: image.height };
  }
  if (extension === "jpg" || extension === "jpeg") {
    return jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  }
  return undefined;
}

export function sampleRegion(image, [x, y, width, height]) {
  if (x < 0 || y < 0 || width <= 0 || height <= 0 ||
      x + width > image.width || y + height > image.height) {
    throw new Error("Region is outside the reference image.");
  }
  const samples = [];
  for (let py = y; py < y + height; py += 1) {
    for (let px = x; px < x + width; px += 1) {
      const offset = (py * image.width + px) * 4;
      samples.push([
        image.data[offset],
        image.data[offset + 1],
        image.data[offset + 2],
      ]);
    }
  }
  return medianRgb(samples);
}

export async function sampleReferenceColors({
  folder,
  regions,
  palettePath,
  evidenceVersion,
}) {
  const manifest = JSON.parse(
    await readFile(join(folder, "input", "source.json"), "utf8"),
  );
  if (manifest.images.length === 0) throw new Error("Workspace has no reference image.");
  const reference = manifest.images[0];
  const referencePath = join(folder, "input", reference.file);
  const bytes = await readFile(referencePath);
  if (createHash("sha256").update(bytes).digest("hex") !== reference.sha256) {
    throw new Error(`Reference hash changed: ${reference.file}`);
  }
  const image = await decodeReference(reference.file, bytes);
  if (!image) throw new Error(`Unsupported reference image: ${reference.file}`);

  const paletteImage = PNG.sync.read(await readFile(palettePath));
  const palette = new Uint8Array(paletteImage.data);
  const evidence = {
    schema: "building-evidence/1",
    images: {
      ref1: { path: `input/${basename(reference.file)}`, sha256: reference.sha256 },
    },
    samples: {},
  };
  const samples = [];
  for (const { name, region } of regions) {
    const rgb = sampleRegion(image, region);
    const match = nearestPaletteIndex(palette, rgb);
    const [centerX, centerY] = [
      region[0] + Math.floor(region[2] / 2),
      region[1] + Math.floor(region[3] / 2),
    ];
    evidence.samples[name] = {
      image: "ref1",
      px: [centerX, centerY],
      radius: 0,
      rgb,
    };
    samples.push({ name, region, rgb, paletteIndex: match.index, deltaE: match.deltaE });
  }

  const evidencePath = join(folder, evidenceVersion ? `evidence_${evidenceVersion}.json` : "evidence.json");
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  if (evidenceVersion) {
    await writeFile(
      join(folder, "evidence.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
  }
  return { evidence, samples };
}
