import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { resolveAliasId, resolveGameplay, orderGameplayKeys } from "./gameplay.mjs";

function entryFromAsset(asset, description) {
  const entry = {
    id: description.id,
    footprint: description.footprint_tiles,
    tags: Array.isArray(asset.tags) ? asset.tags : (description.tags ?? []),
    version: asset.version ?? 1,
  };
  const className = description.class?.type;
  if (className && className !== "unknown") entry.class = className;
  return entry;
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
  const gameplayPath = resolve(absoluteAsset, "gameplay.json");
  const gameplay = await readJson(gameplayPath);
  const registryRoot = resolve(absoluteAsset, "../../..");
  let entry = entryFromAsset(asset ?? {}, description);
  if (gameplay) {
    const categories = await readJson(resolve(registryRoot, "assets/registry/categories.json"));
    const aliases = await readJson(resolve(registryRoot, "assets/registry/id-aliases.json"));
    const resolvedId = resolveAliasId(gameplay.id ?? description.id, aliases);
    const resolved = resolveGameplay(gameplay, categories);
    entry = {
      ...entry,
      id: resolvedId,
      name: resolved.name,
      status: resolved.status,
      category: resolved.category,
      tags: Array.isArray(resolved.tags) ? resolved.tags : [],
      size_px: Array.isArray(asset?.size_px) ? asset.size_px : undefined,
      preview: "preview.png",
      ...Object.fromEntries(
        ["floors", "growable", "income", "residents", "workers", "capacity", "trip_profile", "influence"].filter((key) =>
          Object.hasOwn(resolved, key),
        ).map((key) => [key, resolved[key]]),
      ),
    };
    await writeFile(
      gameplayPath,
      `${JSON.stringify(orderGameplayKeys({ ...gameplay, id: resolvedId }), null, 2)}\n`,
    );
  }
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
