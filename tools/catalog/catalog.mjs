import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

function entryFromAsset(asset, description) {
  return {
    id: description.id,
    class: description.class?.type ?? null,
    footprint: description.footprint_tiles,
    tags: Array.isArray(asset.tags) ? asset.tags : (description.tags ?? []),
    version: asset.version ?? 1,
  };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function catalogAdd(assetPath, catalogPath) {
  const absoluteAsset = resolve(assetPath);
  const absoluteCatalog = resolve(catalogPath);
  const description = await readJson(
    resolve(absoluteAsset, "description.json"),
  );
  const asset = await readJson(resolve(absoluteAsset, "asset.json"));
  if (!description) throw new Error("description.json is required");
  if (!description.id) throw new Error("description.json is missing id");
  if (!Array.isArray(description.footprint_tiles)) {
    throw new Error("description.json is missing footprint_tiles");
  }

  let catalog = await readJson(absoluteCatalog);
  if (!catalog) catalog = { schema: "building-catalog/1", buildings: [] };
  if (Array.isArray(catalog)) {
    catalog = { schema: "building-catalog/1", buildings: catalog };
  }
  if (!Array.isArray(catalog.buildings)) catalog.buildings = [];
  const entry = entryFromAsset(asset ?? {}, description);
  const index = catalog.buildings.findIndex((item) => item.id === entry.id);
  if (index >= 0) catalog.buildings[index] = entry;
  else catalog.buildings.push(entry);
  catalog.buildings.sort((left, right) => left.id.localeCompare(right.id));
  await mkdir(dirname(absoluteCatalog), { recursive: true });
  await writeFile(absoluteCatalog, `${JSON.stringify(catalog, null, 2)}\n`);
  return entry;
}

export async function catalogList(catalogPath) {
  const catalog = await readJson(resolve(catalogPath));
  if (!catalog) return [];
  return Array.isArray(catalog) ? catalog : (catalog.buildings ?? []);
}
