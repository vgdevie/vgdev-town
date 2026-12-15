import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  makeCliIssue,
  validateBuildingDescription,
} from "../building-description/validate.mjs";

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
      },
    );
    errors.push(...descriptionValidation.errors);
    warnings.push(...descriptionValidation.warnings);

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
  if (assetResult.missing) {
    warnings.push(
      issue(
        "ASSET_METADATA_MISSING",
        "/asset.json",
        "asset.json is not present; add metadata before catalog registration",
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
  } else {
    const asset = assetResult.value;
    if (!Array.isArray(asset.lods) || asset.lods.length === 0) {
      errors.push(
        issue(
          "INVALID_LOD_DATA",
          "/lods",
          "asset.json must contain a non-empty lods array",
        ),
      );
    } else {
      const lod0 = asset.lods.find((lod) => lod.node === "LOD0");
      const lod1 = asset.lods.find((lod) => lod.node === "LOD1");
      if (!lod0 || !Number.isInteger(lod0.tris)) {
        errors.push(
          issue(
            "INVALID_LOD_DATA",
            "/lods/LOD0",
            "LOD0 triangle data is missing",
          ),
        );
      } else if (lod0.tris > 3000) {
        errors.push(
          issue(
            "LOD0_TRIANGLE_BUDGET",
            "/lods/LOD0/tris",
            `LOD0 has ${lod0.tris} triangles; maximum is 3000`,
          ),
        );
      }
      if (!lod1 || !Number.isInteger(lod1.tris)) {
        if (lod0?.tris > 500) {
          errors.push(
            issue(
              "INVALID_LOD_DATA",
              "/lods/LOD1",
              "LOD1 is required when LOD0 exceeds 500 triangles",
            ),
          );
        }
      } else if (lod1.tris > 300) {
        errors.push(
          issue(
            "LOD1_TRIANGLE_BUDGET",
            "/lods/LOD1/tris",
            `LOD1 has ${lod1.tris} triangles; maximum is 300`,
          ),
        );
      }
      if (
        Number.isInteger(asset.lod1_material_count) &&
        asset.lod1_material_count > 2
      ) {
        errors.push(
          issue(
            "LOD1_MATERIAL_BUDGET",
            "/lod1_material_count",
            `LOD1 uses ${asset.lod1_material_count} materials; maximum is 2`,
          ),
        );
      }
    }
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
  };
}
