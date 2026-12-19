import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { inspectGlbLods } from "../../packages/building-gen/glb.ts";
import { assetLotProps } from "../../packages/building-gen/lot.ts";
import {
  modelMassOutline,
  simplifyModelOutline,
} from "../../packages/building-gen/model-prism.ts";
import { BUILDING_LOD_BUDGETS as limits } from "../../packages/shared/constants.ts";
import { parseReferenceNotes } from "../building-description/reference-notes.mjs";
import {
  decodeImage,
  makeCliIssue,
} from "../building-description/validate.mjs";

const textureNames = {
  "albedo.png": "albedo",
  "emissive.png": "emissive",
  "lod1_facade.png": "facade",
};

export function areaTriangleAllowance([width, depth]) {
  const extra = Math.max(0, width * depth - limits.baseAreaTiles);
  return limits.extraTrianglesPerTile.map((rate) => extra * rate);
}

// Model LOD1 keeps the SHAPE as is; the area allowance is added separately.
export function modelLod1TriangleBudget(masses) {
  const shapeTriangles = masses.reduce(
    (sum, mass) =>
      sum +
      limits.lod1ModelTrianglesPerVertex * modelMassOutline(mass).length +
      limits.lod1ModelTrianglesPerMass,
    limits.lod1ModelLotTriangles,
  );
  return Math.min(
    limits.lod1ModelMaxTriangles,
    Math.max(limits.lod1Triangles, shapeTriangles),
  );
}

export async function validateBuildingLods(
  build,
  description,
  asset,
  errors,
  warnings,
) {
  const add = (code, path, message) =>
    errors.push(makeCliIssue(code, path, message));
  const expectedProps = assetLotProps(description);
  const declaredProps = Array.isArray(asset?.lot_props) ? asset.lot_props : [];
  const lotProps = new Map(expectedProps.map(({ prop, far }) => [prop, far]));
  for (const entry of declaredProps) {
    if (
      !entry ||
      typeof entry.prop !== "string" ||
      !lotProps.has(entry.prop) ||
      entry.far === null ||
      entry.far !== lotProps.get(entry.prop)
    ) {
      add(
        "LOT_PROP_FAR_MISSING",
        "/lot_props",
        `Lot prop "${entry?.prop}" does not have the declared far representation in the catalog`,
      );
    }
  }
  for (const { prop, far } of expectedProps) {
    if (
      !far ||
      !declaredProps.some((entry) => entry?.prop === prop && entry.far === far)
    ) {
      add(
        "LOT_PROP_FAR_MISSING",
        "/lot_props",
        `Lot prop "${prop}" has no verified far representation in asset.json`,
      );
    }
  }
  if (!Array.isArray(asset?.lot_props)) {
    add(
      "INVALID_LOT_PROP_DATA",
      "/lot_props",
      "asset.json must contain a lot_props array",
    );
  }

  let geometry;
  let lods;
  const model = description.geometry?.source === "model";
  let hasWindowLight;
  try {
    geometry = inspectGlbLods(await readFile(join(build, "model.glb")), model);
    lods = await Promise.all(
      geometry.map(async ({ metrics, textureUris }) => ({
        ...metrics,
        textures: Object.fromEntries(
          await Promise.all(
            textureUris.map(async (uri) => {
              if (!/^[\w.-]+\.png$/i.test(uri)) {
                throw new Error(`Unsupported building texture URI: ${uri}`);
              }
              const path = join(build, uri);
              const { width, height, data } = await decodeImage(
                path,
                await readFile(path),
              );
              if (model && uri === "emissive.png")
                hasWindowLight = data.some(
                  (value, index) => index % 4 === 0 && value > 0,
                );
              return [textureNames[uri] ?? uri, [width, height]];
            }),
          ),
        ),
      })),
    );
    if (model) {
      for (const [index, name] of ["albedo", "facade"].entries()) {
        const lod = lods[index];
        const size = lod.textures[name];
        if (!size || !geometry[index].modelUvsMatch(size))
          add(
            "MODEL_UV_GRID",
            `/lods/${lod.node}/textures`,
            "Model UVs must follow the local face grid and texel density.",
          );
      }
    }
  } catch (error) {
    add(
      "INVALID_LOD_GLB",
      "/build/model.glb",
      `Cannot inspect building LODs: ${error.message}`,
    );
    return;
  }

  if (!isDeepStrictEqual(asset?.lods, lods)) {
    add(
      "LOD_METADATA_MISMATCH",
      "/lods",
      "asset.json.lods must match model.glb and its texture sizes",
    );
  }
  const [lod0, lod1, lod2] = lods;
  const lod1TextureMax = lod0.textures.albedo?.map((size) =>
    Math.floor(size / limits.lod1TextureDivisor),
  );
  let massTriangles =
    limits.lod2TrianglesPerMass * (description.masses?.length ?? 0);
  let lod1Triangles = limits.lod1Triangles;
  if (model) {
    if (hasWindowLight === false)
      warnings.push(
        makeCliIssue(
          "MODEL_NO_GLASS",
          "/build/emissive.png",
          "The model has no emissive window pixels.",
        ),
      );
    const notesWarnings = [];
    try {
      const notes = parseReferenceNotes(
        await readFile(join(build, "model-notes.json")),
        notesWarnings,
      );
      if (!notes?.masses?.length)
        throw new Error(notesWarnings[0] ?? "Expected model mass metadata");
      massTriangles = notes.masses.reduce(
        (sum, mass) =>
          sum + 4 * simplifyModelOutline(modelMassOutline(mass)).length - 4,
        0,
      );
      // LOD1 keeps the SHAPE as is.
      lod1Triangles = modelLod1TriangleBudget(notes.masses);
    } catch (error) {
      add("INVALID_LOD_DATA", "/build/model-notes.json", error.message);
      return;
    }
    let adaptation;
    try {
      adaptation = JSON.parse(
        await readFile(join(build, "model-adaptation.json"), "utf8"),
      );
      if (typeof adaptation?.uv_reprojected !== "boolean")
        throw new Error("Expected the uv_reprojected flag.");
    } catch (error) {
      if (error.code !== "ENOENT")
        add("INVALID_LOD_DATA", "/build/model-adaptation.json", error.message);
    }
    if (adaptation?.uv_reprojected === true)
      warnings.push(
        makeCliIssue(
          "MODEL_UV_REPROJECTED",
          "/build/albedo.png",
          "Source textures were resampled onto the local face grid.",
        ),
      );
    if (asset?.geometry_source !== "model")
      add(
        "GEOMETRY_SOURCE_CONFLICT",
        "/geometry_source",
        "Expected model geometry in asset.json",
      );
  }
  const lod2Triangles =
    massTriangles + (description.lot ? limits.lod2LotTriangles : 0);
  const allowance = areaTriangleAllowance(description.footprint_tiles);
  const budgets = [
    { tris: limits.lod0Triangles + allowance[0] },
    {
      tris: lod1Triangles + allowance[1],
      meshes: limits.lod1Meshes,
      materials: limits.lod1Materials,
      textureSize: lod1TextureMax,
    },
    {     tris: lod2Triangles + allowance[2], meshes: 1, materials: 1, textures: 0 },
  ];
  const check = ({ node }, metric, code, message) =>
    add(`${node}_${code}`, `/lods/${node}/${metric}`, message);
  const count = (lod, key, code, maximum, exact = false) => {
    if (exact ? lod[key] !== maximum : lod[key] > maximum) {
      check(
        lod,
        key,
        code,
        `${lod.node} has ${lod[key]} ${key}; ${exact ? "required" : "maximum"} is ${maximum}`,
      );
    }
  };
  for (const [index, lod] of lods.entries()) {
    count(lod, "tris", "TRIANGLE_BUDGET", budgets[index].tris);
    if (index > 0) {
      count(lod, "meshes", "MESH_BUDGET", budgets[index].meshes, index === 2);
      count(
        lod,
        "materials",
        "MATERIAL_BUDGET",
        budgets[index].materials,
        index === 2,
      );
    }
    if (lod.meshes === 0 || lod.tris === 0) {
      add(
        "INVALID_LOD_DATA",
        `/lods/${lod.node}`,
        `${lod.node} must contain geometry`,
      );
    }
  }
  if (
    Object.values(lod1.textures).some(
      (size) =>
        !lod1TextureMax ||
        size.some((side, axis) => side > lod1TextureMax[axis]),
    )
  ) {
    check(
      lod1,
      "textures",
      "TEXTURE_BUDGET",
      "LOD1 facade texture must fit within one quarter of each LOD0 albedo side",
    );
  }
  if (geometry[1].texturedSurfaces) {
    check(
      lod1,
      "textures",
      "SURFACE_TEXTURE",
      "LOD1 roofs and lot slabs must not use textures",
    );
  }
  if (geometry[2].textureUris.length) {
    check(lod2, "textures", "TEXTURE_BUDGET", "LOD2 must not use textures");
  }
  if (!geometry[2].hasVertexColors) {
    check(
      lod2,
      "colors",
      "VERTEX_COLORS_MISSING",
      "LOD2 must use vertex colors",
    );
  }
  return { lods, budgets, lot_props: expectedProps };
}
