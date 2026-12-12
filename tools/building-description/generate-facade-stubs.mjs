import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import { encodeGrayscalePng, encodeIndexedPng } from "./indexed-png.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const paletteImage = PNG.sync.read(
  await readFile(resolve(root, "assets/palette/core.png")),
);
const palette = new Uint8Array(paletteImage.data);
const modulesRoot = resolve(root, "assets/facade-modules");
const transparent = 255;
const colors = {
  wall: { base: 21, indices: [20, 21, 22], material: true },
  trim: { base: 28, indices: [27, 28, 29] },
  frame: { base: 22, indices: [21, 22, 23] },
  glass: { base: 103, indices: [101, 103, 105] },
  door: { base: 25, indices: [24, 25, 26] },
  metal: { base: 58, indices: [57, 58, 59] },
};

const moduleSpecs = [
  ["win_1960_double", "window", 8, 8, "frame"],
  ["win_tall_single", "window", 8, 10, "frame"],
  ["win_shopfront", "shopfront", 10, 8, "frame"],
  ["door_entrance_metal", "door", 8, 10, "door"],
  ["door_simple_wood", "door", 8, 10, "door"],
  ["arch_simple", "arch", 8, 10, "door"],
  ["garage_single", "garage", 10, 10, "metal"],
  ["wall_brick_red", "wall", 10, 10, "wall", "brick_red"],
  ["wall_plaster", "wall", 10, 10, "wall", "plaster"],
  ["cornice_simple", "cornice", 10, 2, "trim"],
  ["balcony_concrete", "balcony", 10, 3, "trim"],
  ["awning_simple", "awning", 10, 3, "trim"],
  ["roof_tile_red", "roof", 10, 10, "wall"],
];

function rectangle(pixels, width, height, x0, y0, x1, y1, color) {
  for (let y = Math.max(0, y0); y < Math.min(height, y1); y += 1) {
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x += 1) {
      pixels[y * width + x] = color;
    }
  }
}

function makeModule(id, type, width, height, materialSlot) {
  const pixels = new Uint8Array(width * height).fill(transparent);
  const emissive = new Uint8Array(width * height);
  const slot = colors[materialSlot];
  const paletteSlots = {
    [materialSlot]: {
      base_palette_index: slot.base,
      palette_indices: slot.indices,
      ...(slot.material ? { color_property: "material" } : {}),
    },
  };
  const fill = slot.indices[0];
  if (type === "window" || type === "shopfront") {
    const glass = colors.glass.indices[1];
    paletteSlots.glass = {
      base_palette_index: colors.glass.base,
      palette_indices: colors.glass.indices,
      emissive: true,
    };
    rectangle(pixels, width, height, 0, 0, width, height, fill);
    rectangle(pixels, width, height, 1, 1, width - 1, height - 1, glass);
    for (let y = 1; y < height - 1; y += 1) {
      emissive.fill(255, y * width + 1, y * width + width - 1);
    }
    if (
      type === "window" &&
      width > GAME_CONSTANTS.building.minFacadeBayPixels - 1
    ) {
      const mullion = colors.frame.indices[1];
      rectangle(
        pixels,
        width,
        height,
        Math.floor(width / 2),
        1,
        Math.floor(width / 2) + 1,
        height - 1,
        mullion,
      );
    }
  } else if (type === "door" || type === "garage" || type === "arch") {
    const doorColor = colors.door.indices[1];
    const border = colors.trim.indices[1];
    rectangle(pixels, width, height, 0, 0, width, height, border);
    rectangle(pixels, width, height, 1, 1, width - 1, height - 1, doorColor);
    if (type === "arch") {
      rectangle(pixels, width, height, 2, 0, width - 2, 2, transparent);
      rectangle(pixels, width, height, 0, 2, 2, height, transparent);
      rectangle(
        pixels,
        width,
        height,
        width - 2,
        2,
        width,
        height,
        transparent,
      );
    }
  } else if (type === "wall") {
    rectangle(pixels, width, height, 0, 0, width, height, fill);
    for (let y = 2; y < height; y += 3) {
      for (let x = (y % 2) * 2; x < width; x += 4) {
        pixels[y * width + x] = slot.indices[2];
      }
    }
  } else if (type === "cornice") {
    rectangle(pixels, width, height, 0, 0, width, 1, colors.trim.indices[2]);
    rectangle(pixels, width, height, 0, 1, width, height, fill);
  } else if (type === "balcony" || type === "awning") {
    rectangle(pixels, width, height, 0, height - 1, width, height, fill);
    for (let x = 0; x < width; x += 2) {
      rectangle(
        pixels,
        width,
        height,
        x,
        0,
        x + 1,
        height - 1,
        slot.indices[2],
      );
    }
  } else if (type === "roof") {
    rectangle(pixels, width, height, 0, 0, width, height, fill);
    for (let y = 1; y < height; y += 3) {
      rectangle(pixels, width, height, 0, y, width, y + 1, slot.indices[2]);
    }
  }
  return { pixels, emissive, paletteSlots };
}

const transparency = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount).fill(
  255,
);
transparency[0] = 0;
for (const [id, type, width, height, materialSlot, materialId] of moduleSpecs) {
  const destination = resolve(modulesRoot, id);
  await mkdir(destination, { recursive: true });
  const module = makeModule(id, type, width, height, materialSlot);
  const indexedPixels = Uint8Array.from(module.pixels, (index) =>
    index === transparent ? 0 : index,
  );
  const moduleJson = {
    schema: "facade-module/1",
    id,
    type,
    size_px: [width, height],
    ...(materialId ? { material_id: materialId } : {}),
    epochs: ["prototype"],
    styles: ["placeholder"],
    color_slots: module.paletteSlots,
    albedo: "albedo.png",
    ...(module.emissive.some(Boolean) ? { emissive: "emissive.png" } : {}),
  };
  await writeFile(
    resolve(destination, "module.json"),
    `${JSON.stringify(moduleJson, null, 2)}\n`,
  );
  await writeFile(
    resolve(destination, "albedo.png"),
    encodeIndexedPng(width, height, indexedPixels, palette, transparency),
  );
  if (moduleJson.emissive) {
    await writeFile(
      resolve(destination, "emissive.png"),
      encodeGrayscalePng(width, height, module.emissive),
    );
  }
}

await writeFile(
  resolve(modulesRoot, "library.json"),
  `${JSON.stringify(
    {
      schema: "facade-module-library/1",
      modules_version: "0.3.0",
      modules: moduleSpecs.map(([id]) => id),
    },
    null,
    2,
  )}\n`,
);
console.log(`Generated ${moduleSpecs.length} temporary facade modules.`);
