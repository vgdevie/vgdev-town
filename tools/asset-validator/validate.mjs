import { readFile, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import buildingGameplaySchema from "../../packages/shared/schemas/gameplay/building.schema.json" with { type: "json" };
import categoriesSchema from "../../packages/shared/schemas/gameplay/categories.schema.json" with { type: "json" };
import tagsSchema from "../../packages/shared/schemas/gameplay/tags.schema.json" with { type: "json" };
import aliasesSchema from "../../packages/shared/schemas/gameplay/id-aliases.schema.json" with { type: "json" };
import {
  makeCliIssue,
  validateBuildingDescription,
} from "../building-description/validate.mjs";
import { validateBuildingLods } from "./building-lods.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function issue(code, path, message) {
  return makeCliIssue(code, path, message);
}

async function readJson(path) {
  try {
    return { value: JSON.parse(await readFile(path, "utf8")) };
  } catch (error) {
    if (error.code === "ENOENT") return { missing: true };
    return { error };
  }
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const gameplayAjv = new Ajv2020({
  allErrors: true,
  ownProperties: true,
  strict: false,
});
const validateGameplaySchema = gameplayAjv.compile(buildingGameplaySchema);
const validateCategoriesSchema = gameplayAjv.compile(categoriesSchema);
const validateTagsSchema = gameplayAjv.compile(tagsSchema);
const validateAliasesSchema = gameplayAjv.compile(aliasesSchema);

async function validateGameplayFiles(absolute, assetJson, errors) {
    const gameplayPath = resolve(absolute, "gameplay.json");
    const gameplayExists = await exists(gameplayPath);
    const managedAssetRoot = resolve(root, "assets/buildings");
    if (!gameplayExists && !absolute.startsWith(managedAssetRoot)) return;
    const registryRoot = resolve(root, "assets/registry");
    const categoriesResult = await readJson(resolve(registryRoot, "categories.json"));
    const tagsResult = await readJson(resolve(registryRoot, "tags.json"));
    const aliasesResult = await readJson(resolve(registryRoot, "id-aliases.json"));

    const registryValidators = [
      [categoriesResult, validateCategoriesSchema, "categories"],
      [tagsResult, validateTagsSchema, "tags"],
      [aliasesResult, validateAliasesSchema, "id-aliases"],
    ];
    for (const [result, validator, name] of registryValidators) {
      if (result.missing) {
        errors.push(issue("GAMEPLAY_REGISTRY_MISSING", `/assets/registry/${name}.json`, `${name}.json is required`));
      } else if (result.error || !validator(result.value)) {
        errors.push(issue("GAMEPLAY_REGISTRY_SCHEMA_INVALID", `/assets/registry/${name}.json`, `${name}.json does not match its schema`));
      }
    }

    const gameplayResult = await readJson(resolve(absolute, "gameplay.json"));
    if (gameplayResult.missing) {
      errors.push(issue("GAMEPLAY_MISSING", "/gameplay.json", "gameplay.json is required"));
      return;
    }
    if (gameplayResult.error) {
      errors.push(issue("JSON_PARSE_ERROR", "/gameplay.json", `could not read gameplay.json: ${gameplayResult.error.message}`));
      return;
    }
    const gameplay = gameplayResult.value;
    if (gameplay?.schema && gameplay.schema !== "building-gameplay/1") {
      if (/^building-gameplay\/(\d+)$/.test(gameplay.schema)) {
        const version = Number(gameplay.schema.match(/(\d+)$/)?.[1] ?? 0);
        if (version > 1) errors.push(issue("GAMEPLAY_SCHEMA_NEWER", "/schema", `unsupported gameplay schema: ${gameplay.schema}`));
      } else {
        errors.push(issue("GAMEPLAY_SCHEMA_INVALID", "/schema", `unsupported gameplay schema: ${gameplay.schema}`));
      }
    }
    if (!validateGameplaySchema(gameplay)) {
      const unknown = validateGameplaySchema.errors?.some((item) =>
        item.keyword === "additionalProperties",
      );
      errors.push(issue(
        unknown ? "GAMEPLAY_UNKNOWN_FIELD" : "GAMEPLAY_SCHEMA_INVALID",
        "/gameplay",
        "gameplay.json does not match building gameplay schema",
      ));
    }

    const categories = categoriesResult.value?.categories;
    if (gameplay.category && categories) {
      if (!Object.hasOwn(categories, gameplay.category)) {
        errors.push(issue("GAMEPLAY_CATEGORY_UNKNOWN", "/category", `unknown category: ${gameplay.category}`));
      } else {
        const parts = gameplay.category.split("/");
        for (let index = 1; index < parts.length; index += 1) {
          if (!Object.hasOwn(categories, parts.slice(0, index).join("/"))) {
            errors.push(issue("GAMEPLAY_CATEGORY_UNKNOWN", "/category", `category parent is missing: ${parts.slice(0, index).join("/")}`));
      }
    }
    const tags = tagsResult.value?.tags;
    if (Array.isArray(gameplay.tags) && tags) {
      for (const tag of gameplay.tags) {
        if (!Object.hasOwn(tags, tag)) {
          errors.push(issue("GAMEPLAY_TAG_UNKNOWN", "/tags", `unknown tag: ${tag}`));
        }
      }
    }

    const folder = basename(absolute);
    const assetId = assetJson?.id ?? "";
    if (
      absolute.startsWith(resolve(root, "assets/buildings")) &&
      (gameplay.id !== assetId || gameplay.id !== `core:building/${folder}`)
    ) {
      errors.push(issue("GAMEPLAY_ID_MISMATCH", "/id", `gameplay id must match folder and asset.json: ${folder}`));
    }

    const aliases = aliasesResult.value?.aliases;
    if (aliases && typeof aliases === "object") {
      for (const [from, to] of Object.entries(aliases)) {
        let current = from;
        const visited = new Set();
        while (Object.hasOwn(aliases, current)) {
          if (visited.has(current)) {
            errors.push(issue("ID_ALIAS_CYCLE", "/assets/registry/id-aliases.json", `id alias cycle includes ${current}`));
            break;
          }
          visited.add(current);
          current = aliases[current];
        }
        if (typeof to !== "string") {
          errors.push(issue("ID_ALIAS_INVALID", "/aliases", `invalid alias target for ${from}`));
        }
      }
  }
}
}
}

function collectFacades(description) {
  const facades = [];
  const visit = (scope, scopePath) => {
    if (!scope || typeof scope !== "object") return;
    for (const side of ["n", "e", "s", "w"]) {
      if (Object.hasOwn(scope, side)) {
        facades.push({ value: scope[side], path: `${scopePath}/${side}` });
      }
    }
  };
  visit(description.facades, "/facades");
  for (const [index, mass] of (description.masses ?? []).entries()) {
    visit(mass.facades, `/masses/${index}/facades`);
  }
  return facades;
}

function collectResolvedModuleIds(description) {
  const ids = new Set();
  for (const { value } of collectFacades(description)) {
    if (!value || typeof value !== "object") continue;
    if (typeof value.material === "string") ids.add(value.material);
    for (const key of ["window_module", "door_module", "cornice"]) {
      if (typeof value[key] === "string") ids.add(value[key]);
    }
    if (typeof value.balconies?.module === "string") {
      ids.add(value.balconies.module);
    }
    if (value.modules && typeof value.modules === "object") {
      for (const moduleId of Object.values(value.modules)) {
        if (typeof moduleId === "string") ids.add(moduleId);
      }
    }
  }
  for (const mass of description.masses ?? []) {
    if (typeof mass.roof?.material === "string") ids.add(mass.roof.material);
  }
  for (const detail of description.details ?? []) {
    if (typeof detail.material === "string") ids.add(detail.material);
  }
  return ids;
}

export async function validateAsset(assetPath) {
  const absolute = resolve(assetPath);
  const errors = [];
  const warnings = [];
  if (!(await exists(absolute))) {
    return {
      asset: absolute,
      ok: false,
      errors: [
        issue("ASSET_NOT_FOUND", "", `asset path does not exist: ${absolute}`),
      ],
      warnings: [],
    };
  }

  const descriptionPath = resolve(absolute, "description.json");
  const descriptionResult = await readJson(descriptionPath);
  let descriptionValid = false;
  if (descriptionResult.missing) {
    errors.push(
      issue(
        "ASSET_DESCRIPTION_MISSING",
        "/description",
        "description.json is required",
      ),
    );
  } else if (descriptionResult.error) {
    errors.push(
      issue(
        "JSON_PARSE_ERROR",
        "/description",
        `could not read description.json: ${descriptionResult.error.message}`,
      ),
    );
  }

  if (descriptionResult.value) {
    const description = descriptionResult.value;
    const evidence = await readJson(resolve(absolute, "evidence.json"));
    if (evidence.error) {
      errors.push(
        issue(
          "JSON_PARSE_ERROR",
          "/evidence",
          `could not read evidence.json: ${evidence.error.message}`,
        ),
      );
    }
    const descriptionValidation = await validateBuildingDescription(
      description,
      {
        assetDirectory: absolute,
        evidence: evidence.value,
        requireVisualModel: false,
      },
    );
    errors.push(...descriptionValidation.errors);
    warnings.push(...descriptionValidation.warnings);
    descriptionValid = descriptionValidation.errors.length === 0;

    if (
      !Array.isArray(description.footprint_tiles) ||
      description.footprint_tiles.length !== 2 ||
      description.footprint_tiles.some(
        (value) => !Number.isInteger(value) || value <= 0,
      )
    ) {
      errors.push(
        issue(
          "INVALID_FOOTPRINT",
          "/footprint_tiles",
          "footprint_tiles must contain two positive integers",
        ),
      );
    }

    const libraryPath = resolve(root, "assets/facade-modules/library.json");
    const libraryResult = await readJson(libraryPath);
    if (libraryResult.value?.modules) {
      const modules = new Set(libraryResult.value.modules);
      const colorNames = new Set(Object.keys(description.colors ?? {}));
      for (const moduleId of collectResolvedModuleIds(description)) {
        if (modules.has(moduleId) || colorNames.has(moduleId)) continue;
        if (
          ["roof_membrane", "brick_modern", "white_panel"].includes(moduleId)
        ) {
          continue;
        }
        errors.push(
          issue(
            "UNKNOWN_FACADE_MODULE",
            "/",
            `module or material "${moduleId}" is missing from the facade library or description colors`,
          ),
        );
      }
    }

    if (description.colors && typeof description.colors === "object") {
      for (const [name, color] of Object.entries(description.colors)) {
        if (
          Number.isInteger(color?.palette) &&
          (color.palette < 0 || color.palette >= 128)
        ) {
          errors.push(
            issue(
              "INVALID_PALETTE",
              `/colors/${name}/palette`,
              `palette index ${color.palette} is outside 0..127`,
            ),
          );
        }
      }
    }
  }

  const buildPath = resolve(absolute, "build");
  const directBuild =
    (await exists(resolve(absolute, "model.glb"))) ||
    (await exists(resolve(absolute, "albedo.png")));
  const buildRoot = (await exists(buildPath))
    ? buildPath
    : directBuild
      ? absolute
      : null;
  if (!buildRoot) {
    errors.push(
      issue(
        "ASSET_BUILD_MISSING",
        "/build",
        "build/ is required for an approved asset",
      ),
    );
  } else {
    for (const required of ["model.glb", "albedo.png", "emissive.png"]) {
      if (!(await exists(resolve(buildRoot, required)))) {
        errors.push(
          issue(
            "ASSET_BUILD_MISSING",
            `/build/${required}`,
            `build/${required} is missing`,
          ),
        );
      }
    }
  }

  const assetJsonPath = resolve(absolute, "asset.json");
  const assetResult = await readJson(assetJsonPath);
  await validateGameplayFiles(
    absolute,
    assetResult.value,
    errors,
  );
  let lodReport;
  if (assetResult.missing) {
    errors.push(
      issue(
        "ASSET_METADATA_MISSING",
        "/asset.json",
        "asset.json is required to validate the building LODs",
      ),
    );
  } else if (assetResult.error) {
    errors.push(
      issue(
        "JSON_PARSE_ERROR",
        "/asset.json",
        `could not read asset.json: ${assetResult.error.message}`,
      ),
    );
  } else if (buildRoot && descriptionValid) {
    lodReport = await validateBuildingLods(
      buildRoot,
      descriptionResult.value,
      assetResult.value,
      errors,
      warnings,
    );
  }

  const uniqueErrors = new Map();
  const uniqueWarnings = new Map();
  for (const item of errors) {
    uniqueErrors.set(`${item.path}\0${item.code}\0${item.message}`, item);
  }
  for (const item of warnings) {
    uniqueWarnings.set(`${item.path}\0${item.code}\0${item.message}`, item);
  }
  const sort = (left, right) =>
    left.path.localeCompare(right.path) ||
    left.code.localeCompare(right.code) ||
    left.message.localeCompare(right.message);
  const errorsOut = [...uniqueErrors.values()].sort(sort);
  const warningsOut = [...uniqueWarnings.values()].sort(sort);
  return {
    asset: absolute,
    ok: errorsOut.length === 0,
    errors: errorsOut,
    warnings: warningsOut,
    ...lodReport,
  };
}
