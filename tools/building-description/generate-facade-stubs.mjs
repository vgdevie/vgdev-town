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

// Hand-drawn modules for modern facades: whole-bay glazing, pilotis and panels.
const whiteTrim = { base: 94, indices: [92, 93, 94, 95] };
const blueGlass = {
  base: 123,
  indices: [120, 121, 122, 123, 124, 125, 126, 127],
};
const darkGlass = { base: 122, indices: [120, 121, 122, 123] };
const greyFrame = { base: 89, indices: [87, 88, 89, 90] };

function slot(colorsSlot, extra = {}) {
  return {
    base_palette_index: colorsSlot.base,
    palette_indices: colorsSlot.indices,
    ...extra,
  };
}

function markEmissive(module, indices) {
  for (let index = 0; index < module.pixels.length; index += 1) {
    if (indices.includes(module.pixels[index])) module.emissive[index] = 255;
  }
}

const detailedModules = [
  {
    id: "win_curtain_glass",
    type: "curtain",
    size: [8, 12],
    fit: "tile",
    slots: {
      frame: slot(whiteTrim),
      glass: slot(blueGlass, { emissive: true }),
    },
    draw(module, width, height) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          // Diagonal sky reflections running across neighbouring bays.
          const band = (x + y * 2) % 16;
          module.pixels[y * width + x] =
            band < 2 ? 127 : band < 5 ? 125 : y < 4 ? 123 : 122;
        }
      }
      rectangle(module.pixels, width, height, 0, 0, width, 1, 94);
      rectangle(module.pixels, width, height, 0, 0, 1, height, 93);
      rectangle(module.pixels, width, height, 1, 8, width, 9, 92);
      module.pixels[1 * width + 2] = 127;
      markEmissive(module, blueGlass.indices);
    },
  },
  {
    id: "col_pilotis",
    type: "colonnade",
    size: [8, 16],
    fit: "tile",
    slots: {
      column: slot(whiteTrim),
      glass: slot(darkGlass, { emissive: true }),
    },
    draw(module, width, height) {
      rectangle(module.pixels, width, height, 0, 0, width, height, 122);
      rectangle(module.pixels, width, height, 0, 0, width, 2, 120);
      rectangle(module.pixels, width, height, 2, 2, 3, height, 120);
      rectangle(module.pixels, width, height, 5, 2, 6, height, 121);
      rectangle(module.pixels, width, height, 0, 0, 2, height, 94);
      rectangle(module.pixels, width, height, 1, 0, 2, height, 93);
      rectangle(module.pixels, width, height, 3, 3, 5, 6, 123);
      markEmissive(module, [122, 123]);
    },
  },
  {
    id: "win_ribbon_core",
    type: "window",
    size: [16, 8],
    slots: {
      frame: slot(greyFrame),
      glass: slot(darkGlass, { emissive: true }),
    },
    draw(module, width, height) {
      rectangle(module.pixels, width, height, 0, 0, width, height, 88);
      rectangle(module.pixels, width, height, 1, 1, width - 1, height - 1, 122);
      rectangle(module.pixels, width, height, 1, 1, width - 1, 2, 123);
      for (const x of [5, 10]) {
        rectangle(module.pixels, width, height, x, 1, x + 1, height - 1, 89);
      }
      module.pixels[2 * width + 2] = 123;
      module.pixels[2 * width + 7] = 123;
      markEmissive(module, [122, 123]);
    },
  },
  {
    id: "door_glass_double",
    type: "door",
    size: [16, 14],
    slots: {
      frame: slot(greyFrame),
      glass: slot(darkGlass, { emissive: true }),
    },
    draw(module, width, height) {
      rectangle(module.pixels, width, height, 0, 0, width, height, 89);
      rectangle(module.pixels, width, height, 1, 1, width - 1, height, 121);
      rectangle(module.pixels, width, height, 1, 1, width - 1, 4, 123);
      rectangle(module.pixels, width, height, 1, 4, width - 1, 5, 88);
      rectangle(module.pixels, width, height, 7, 4, 9, height, 88);
      rectangle(module.pixels, width, height, 5, 8, 6, 10, 90);
      rectangle(module.pixels, width, height, 10, 8, 11, 10, 90);
      markEmissive(module, [123]);
    },
  },
  {
    id: "wall_panel_white",
    type: "wall",
    size: [12, 12],
    materialId: "white_panel",
    slots: { wall: slot(whiteTrim, { color_property: "material" }) },
    draw(module, width, height) {
      rectangle(module.pixels, width, height, 0, 0, width, height, 94);
      rectangle(module.pixels, width, height, 0, height - 1, width, height, 92);
      rectangle(module.pixels, width, height, width - 1, 0, width, height, 93);
    },
  },
  {
    id: "wall_brick_modern",
    type: "wall",
    size: [8, 6],
    materialId: "brick_modern",
    slots: {
      wall: slot(
        { base: 21, indices: [19, 20, 21, 22, 23] },
        {
          color_property: "material",
        },
      ),
    },
    draw(module, width, height) {
      const shades = [21, 22, 20, 21, 23, 21, 20, 22];
      for (let course = 0; course < height / 3; course += 1) {
        const offset = course % 2 === 0 ? 0 : 4;
        for (let y = course * 3; y < course * 3 + 2; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const brick = Math.floor(((x + offset) % width) / 4) + course * 2;
            module.pixels[y * width + x] = shades[brick % shades.length];
          }
          module.pixels[y * width + offset] = 19;
        }
        rectangle(
          module.pixels,
          width,
          height,
          0,
          course * 3 + 2,
          width,
          course * 3 + 3,
          23,
        );
      }
    },
  },
  {
    id: "cornice_white",
    type: "cornice",
    size: [8, 2],
    slots: { trim: slot(whiteTrim) },
    draw(module, width, height) {
      rectangle(module.pixels, width, height, 0, 0, width, 1, 95);
      rectangle(module.pixels, width, height, 0, 1, width, height, 93);
    },
  },
];
const transparency = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount).fill(
  255,
);
transparency[0] = 0;
const allModules = [
  ...moduleSpecs.map(([id, type, width, height, materialSlot, materialId]) => ({
    id,
    type,
    width,
    height,
    materialId,
    module: makeModule(id, type, width, height, materialSlot),
  })),
  ...detailedModules.map((spec) => {
    const [width, height] = spec.size;
    const module = {
      pixels: new Uint8Array(width * height).fill(transparent),
      emissive: new Uint8Array(width * height),
      paletteSlots: spec.slots,
    };
    spec.draw(module, width, height);
    return { ...spec, width, height, module };
  }),
];

for (const { id, type, width, height, materialId, fit, module } of allModules) {
  const destination = resolve(modulesRoot, id);
  await mkdir(destination, { recursive: true });
  const indexedPixels = Uint8Array.from(module.pixels, (index) =>
    index === transparent ? 0 : index,
  );
  const moduleJson = {
    schema: "facade-module/1",
    id,
    type,
    size_px: [width, height],
    ...(materialId ? { material_id: materialId } : {}),
    ...(fit ? { fit } : {}),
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
      modules_version: "0.5.0",
      modules: allModules.map(({ id }) => id),
    },
    null,
    2,
  )}\n`,
);
console.log(`Generated ${allModules.length} temporary facade modules.`);
