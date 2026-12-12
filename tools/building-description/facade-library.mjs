import { readFile, readdir } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { decodeGrayscalePng, decodeIndexedPng } from "./indexed-png.mjs";

function modulePath(directory, file) {
  if (
    typeof file !== "string" ||
    file.length === 0 ||
    file.includes("\\") ||
    file.startsWith("/")
  ) {
    throw new Error("Facade module image path must be a relative filename");
  }
  const absolute = resolve(directory, file);
  if (!absolute.startsWith(`${resolve(directory)}${sep}`)) {
    throw new Error("Facade module image path escapes its module directory");
  }
  return absolute;
}

function requireModuleSlots(slots, paletteSize, moduleId) {
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) {
    throw new Error(`Facade module "${moduleId}" has invalid color_slots`);
  }
  return Object.fromEntries(
    Object.entries(slots).map(([name, slot]) => {
      if (
        !slot ||
        !Number.isInteger(slot.base_palette_index) ||
        !Array.isArray(slot.palette_indices) ||
        slot.palette_indices.length === 0 ||
        slot.palette_indices.some(
          (index) =>
            !Number.isInteger(index) || index < 0 || index >= paletteSize,
        ) ||
        slot.base_palette_index < 0 ||
        slot.base_palette_index >= paletteSize
      ) {
        throw new Error(
          `Facade module "${moduleId}" has invalid color slot "${name}"`,
        );
      }
      if (
        slot.color_property !== undefined &&
        slot.color_property !== "material"
      ) {
        throw new Error(
          `Facade module "${moduleId}" has unsupported color property`,
        );
      }
      return [
        name,
        {
          basePaletteIndex: slot.base_palette_index,
          paletteIndices: slot.palette_indices,
          ...(slot.color_property
            ? { colorProperty: slot.color_property }
            : {}),
        },
      ];
    }),
  );
}

export async function loadFacadeLibrary(directory, paletteRgba) {
  if (paletteRgba.length === 0 || paletteRgba.length % 4 !== 0) {
    throw new RangeError("Core palette must contain RGBA entries");
  }
  const paletteSize = paletteRgba.length / 4;
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const library = JSON.parse(
    await readFile(resolve(directory, "library.json"), "utf8"),
  );
  if (
    library.schema !== "facade-module-library/1" ||
    typeof library.modules_version !== "string" ||
    !Array.isArray(library.modules) ||
    library.modules.some((id) => typeof id !== "string") ||
    new Set(library.modules).size !== library.modules.length ||
    [...library.modules].sort().join("\n") !== entries.join("\n")
  ) {
    throw new Error("Facade module library manifest is invalid or out of date");
  }
  const modules = Object.create(null);
  for (const id of library.modules) {
    const moduleDirectory = resolve(directory, id);
    const metadata = JSON.parse(
      await readFile(resolve(moduleDirectory, "module.json"), "utf8"),
    );
    if (
      metadata.schema !== "facade-module/1" ||
      metadata.id !== id ||
      !/^[a-z0-9_]+$/.test(metadata.id) ||
      typeof metadata.type !== "string" ||
      (metadata.material_id !== undefined &&
        typeof metadata.material_id !== "string") ||
      (metadata.fit !== undefined &&
        !["center", "tile"].includes(metadata.fit)) ||
      !Array.isArray(metadata.size_px) ||
      metadata.size_px.length !== 2 ||
      !metadata.size_px.every(
        (value) => Number.isInteger(value) && value > 0,
      ) ||
      !Array.isArray(metadata.epochs) ||
      !metadata.epochs.every((value) => typeof value === "string") ||
      !Array.isArray(metadata.styles) ||
      !metadata.styles.every((value) => typeof value === "string")
    ) {
      throw new Error(`Facade module "${id}" has invalid metadata`);
    }
    if (modules[id]) throw new Error(`Duplicate facade module "${id}"`);
    const indexed = decodeIndexedPng(
      await readFile(modulePath(moduleDirectory, metadata.albedo)),
    );
    const [width, height] = metadata.size_px;
    if (indexed.width !== width || indexed.height !== height) {
      throw new Error(
        `Facade module "${id}" image size does not match metadata`,
      );
    }
    if (!indexed.palette || indexed.palette.length !== paletteSize * 3) {
      throw new Error(`Facade module "${id}" does not use the core palette`);
    }
    for (let index = 0; index < paletteSize; index += 1) {
      const paletteOffset = index * 4;
      const moduleOffset = index * 3;
      if (
        indexed.palette[moduleOffset] !== paletteRgba[paletteOffset] ||
        indexed.palette[moduleOffset + 1] !== paletteRgba[paletteOffset + 1] ||
        indexed.palette[moduleOffset + 2] !== paletteRgba[paletteOffset + 2]
      ) {
        throw new Error(`Facade module "${id}" has a different palette`);
      }
    }
    const pixels = Uint8Array.from(indexed.pixels, (index) => {
      if (index >= paletteSize) {
        throw new Error(
          `Facade module "${id}" contains an invalid color index`,
        );
      }
      return (indexed.transparency?.[index] ?? 255) === 0 ? 255 : index;
    });
    const emissive = metadata.emissive
      ? decodeGrayscalePng(
          await readFile(modulePath(moduleDirectory, metadata.emissive)),
        )
      : { width, height, pixels: new Uint8Array(width * height) };
    if (emissive.width !== width || emissive.height !== height) {
      throw new Error(`Facade module "${id}" emissive size does not match`);
    }
    modules[id] = {
      id,
      type: metadata.type,
      ...(metadata.material_id ? { materialId: metadata.material_id } : {}),
      ...(metadata.fit ? { fit: metadata.fit } : {}),
      width,
      height,
      pixels,
      emissive: emissive.pixels,
      colorSlots: requireModuleSlots(metadata.color_slots, paletteSize, id),
    };
  }
  if (entries.length === 0) {
    throw new Error("Facade module library is empty");
  }
  return { modules, modulesVersion: library.modules_version };
}
