import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { PNG } from "pngjs";
import {
  decodeImage,
  makeCliIssue,
  validateBuildingCritic,
  validateBuildingDescription,
} from "./validate.mjs";
import { validateAsset } from "../asset-validator/validate.mjs";
import { catalogAdd, catalogList } from "../catalog/catalog.mjs";
import { orderGameplayKeys } from "../catalog/gameplay.mjs";
import { applyGameplaySuggestion, defaultCategory } from "../catalog/suggestion.mjs";
import {
  bakeFacades as bakeFacadeBundle,
  blenderFailure,
  checkBundle,
} from "../blender/cli.mjs";
import { galleryHtml } from "./gallery.mjs";
import {
  bundleFiles,
  InvalidBundleError,
  readReferenceBundle,
} from "./reference-bundle.mjs";
import {
  makeNotesOutputs,
  parseReferenceNotes,
  referenceColorWarning,
} from "./reference-notes.mjs";
import {
  rasterizeShape,
  shapeLockIssues,
  shapeLockedPaths,
  shapeTopPng,
  ShapeFootprintError,
  ShapeSketchError,
  summarizeShape,
} from "./shape-sketch.mjs";
import { nearestPaletteIndex } from "../../packages/shared/color.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import {
  CAMERA_PRESETS,
  getCameraPreset,
  parseCameraSelection,
  serializeCameraPreset,
} from "../render-headless/camera-presets.mjs";
import { TASK_ID_PATTERN, loadTasks } from "../tasks/metadata.mjs";

const root = resolve(import.meta.dirname, "../..");
const maxAttempts = 3;
const maxIterations = 5;
const proportionTolerance = 0.15;
const deferredSteps = [
  ["preprocess", "Reference used as supplied"],
  ["analysis", "Description supplied by builder; no model invoked"],
  ["sample_colors", "C-21"],
  ["infer_hidden", "Builder supplies inferred fields"],
  ["match_camera", "C-23; ref uses default isometric view"],
  ["silhouette_iou", "Not in MVP"],
  ["asset_validate", "Build has not been validated"],
  ["catalog_search", "Not in MVP"],
  ["catalog_add", "Only after human approval"],
  ["batch", "Not in MVP"],
].map(([step, reason]) => ({ step, reason }));

class CliError extends Error {
  constructor(code, message, issues) {
    super(message);
    this.code = code;
    this.issues = issues;
  }
}

const argumentError = (message) => new CliError("ARGUMENT_ERROR", message);
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, data) =>
  writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const workspaceLog = (folder, line) =>
  appendFile(join(folder, "log.md"), `- ${line}\n`);
const isWorkspaceId = (id) =>
  /^[a-z0-9][a-z0-9_-]*$/.test(id) &&
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id);

function parseCommand(args) {
  const [command, subcommand, ...tail] = args;
  if (command === "eval") {
    const { positionals, tokens } = parseArgs({
      args: args.slice(1),
      options: { json: { type: "boolean" } },
      allowPositionals: true,
      tokens: true,
    });
    if (
      tokens.some(
        (token) => token.kind === "option" && token.name !== "json",
      ) ||
      !positionals.every(isWorkspaceId)
    ) {
      throw argumentError("Expected eval [id…] [--json].");
    }
    return { action: command, id: undefined, values: { ids: positionals } };
  }
  if (["gallery", "accept", "reject"].includes(command)) {
    const { positionals, tokens } = parseArgs({
      args: args.slice(1),
      options: { json: { type: "boolean" } },
      allowPositionals: true,
      tokens: true,
    });
    const [id, remark] = positionals;
    if (
      tokens.filter((token) => token.kind === "option").length > 1 ||
      (command === "gallery" && !positionals.every(isWorkspaceId)) ||
      (command === "accept" &&
        (positionals.length !== 1 || !isWorkspaceId(id))) ||
      (command === "reject" &&
        (positionals.length !== 2 || !isWorkspaceId(id) || !remark.trim()))
    ) {
      throw argumentError(
        `Expected ${command} ${
          { gallery: "[id…]", accept: "<id>", reject: '<id> "<remark>"' }[
            command
          ]
        }.`,
      );
    }
    return { action: command, id, values: { ids: positionals, remark } };
  }
  if (command === "critic-input" || command === "critic-save") {
    const { values, positionals, tokens } = parseArgs({
      args: args.slice(1),
      options: {
        ...(command === "critic-save" && { model: { type: "string" } }),
        json: { type: "boolean" },
      },
      allowPositionals: true,
      tokens: true,
    });
    if (
      (command === "critic-input" && positionals.length !== 1) ||
      (command === "critic-save" && positionals.length !== 2)
    ) {
      throw argumentError(
        command === "critic-input"
          ? "Expected critic-input <id>."
          : "Expected critic-save <id> <response.json>.",
      );
    }
    const [id, responseFile] = positionals;
    if (!isWorkspaceId(id)) {
      throw argumentError(
        "Expected one workspace id using lowercase letters, digits, _ or -. ",
      );
    }
    const allowedOptions =
      command === "critic-save" ? ["json", "model"] : ["json"];
    if (
      tokens.some(
        (token) =>
          token.kind === "option" && !allowedOptions.includes(token.name),
      )
    ) {
      throw argumentError("Unknown critic command option.");
    }
    const optionNames = tokens
      .filter((token) => token.kind === "option")
      .map(({ name }) => name);
    if (new Set(optionNames).size !== optionNames.length) {
      throw argumentError("Options may only appear once.");
    }
    if (values.model !== undefined && !values.model.trim()) {
      throw argumentError("--model must not be empty.");
    }
    return {
      action: command,
      id,
      presetNumber: undefined,
      values: { ...values, responseFile },
    };
  }
  const action =
    command === "gap" ||
    command === "gap-decide" ||
    command === "camera-sheet" ||
    command === "camera-select"
      ? command
      : subcommand;
  const stringOption = { type: "string" };
  const shapeOptions = {
    shape: stringOption,
    "shape-scale": stringOption,
    "shape-anchor": stringOption,
  };
  const options = {
    init: {
      image: { type: "string", multiple: true },
      bundle: stringOption,
      route: stringOption,
      "modeling-iterations": stringOption,
      source: stringOption,
      hint: stringOption,
      ...shapeOptions,
    },
    bundle: {
      bundle: stringOption,
      route: stringOption,
      "modeling-iterations": stringOption,
    },
    shape: shapeOptions,
    step: {
      desc: stringOption,
      bbox: stringOption,
      model: stringOption,
      route: stringOption,
    },
    gap: {
      field: stringOption,
      observed: stringOption,
      workaround: stringOption,
      impact: stringOption,
      task: stringOption,
    },
    "gap-decide": {
      field: stringOption,
      workaround: { type: "boolean" },
      "wait-for": stringOption,
    },
    "camera-sheet": {},
    "camera-select": {},
  };
  if (
    !Object.hasOwn(options, action) ||
    (command === "reconstruct" && action === "gap")
  ) {
    throw argumentError(
      "Expected reconstruct init, reconstruct shape, reconstruct bundle, reconstruct step, gap, camera-sheet or camera-select.",
    );
  }
  const { values, positionals, tokens } = parseArgs({
    args:
      command === "gap" || command === "gap-decide"
        ? args.slice(1)
        : command === "camera-sheet" || command === "camera-select"
          ? [subcommand, ...tail]
          : tail,
    options: { ...options[action], json: { type: "boolean" } },
    allowPositionals: true,
    tokens: true,
  });
  const expectedPositionals = action === "camera-select" ? 2 : 1;
  if (
    values.route !== undefined &&
    !["model", "description", "images"].includes(values.route)
  )
    throw argumentError("--route must be model, description or images.");
  const maxModeling = GAME_CONSTANTS.building.imagesModelingMaxIterations;
  if (
    (values.route === "images") !==
      (values["modeling-iterations"] !== undefined) &&
    action !== "step"
  )
    throw argumentError(
      "--route images requires --modeling-iterations, and only it accepts the option.",
    );
  if (
    values["modeling-iterations"] !== undefined &&
    !(
      /^[1-9]\d*$/.test(values["modeling-iterations"]) &&
      Number(values["modeling-iterations"]) <= maxModeling
    )
  )
    throw argumentError(
      `--modeling-iterations must be an integer from 1 to ${maxModeling}.`,
    );
  const [id, presetNumber] = positionals;
  if (positionals.length !== expectedPositionals || !isWorkspaceId(id))
    throw argumentError(
      "Expected one workspace id using lowercase letters, digits, _ or -.",
    );
  if (
    action === "camera-select" &&
    (!/^[1-8]$/.test(presetNumber) || !getCameraPreset(Number(presetNumber)))
  ) {
    throw argumentError("Camera preset number must be between 1 and 8.");
  }
  if (
    (action === "step" || action === "critic-save") &&
    values.model !== undefined &&
    !values.model.trim()
  ) {
    throw argumentError("--model must not be empty.");
  }
  if (
    action === "gap-decide" &&
    Boolean(values.workaround) === Boolean(values["wait-for"])
  ) {
    throw argumentError("Choose exactly one of --workaround or --wait-for.");
  }
  if (
    action === "gap-decide" &&
    values["wait-for"] !== undefined &&
    !TASK_ID_PATTERN.test(values["wait-for"])
  ) {
    throw argumentError("--wait-for must be a valid task ID.");
  }
  const singleOptions = tokens.filter(
    (token) => token.kind === "option" && token.name !== "image",
  );
  if (
    new Set(singleOptions.map(({ name }) => name)).size !== singleOptions.length
  ) {
    throw argumentError("Options may only appear once except --image.");
  }
  return { action, id, presetNumber, values };
}

async function objectOption(value, option) {
  let parsed;
  try {
    parsed = value.trimStart().startsWith("{")
      ? JSON.parse(value)
      : await readJson(value);
  } catch (error) {
    throw argumentError(`${option}: ${error.message}`);
  }
  if (!isRecord(parsed))
    throw argumentError(`${option} must be a JSON object.`);
  return parsed;
}

async function init(folder, values) {
  const paths = values.image ?? [];
  if (!values.bundle && ["model", "images"].includes(values.route))
    throw argumentError(`--route ${values.route} requires a bundle.`);
  if ((!values.bundle && paths.length < 1) || paths.length > 3)
    throw argumentError("Provide 1 to 3 --image arguments.");
  const hints = values.hint ? await objectOption(values.hint, "--hint") : {};
  for (const [key, value] of Object.entries(hints)) {
    const valid =
      key === "footprint_tiles"
        ? Array.isArray(value) &&
          value.length === 2 &&
          value.every((n) => Number.isSafeInteger(n) && n > 0)
        : (key === "class" || key === "era") &&
          typeof value === "string" &&
          value.trim();
    if (!valid) throw argumentError(`Invalid hint: ${key}.`);
  }
  const names = new Set();
  const images = [];
  for (const path of paths) {
    const file = basename(path);
    const key = file.toLowerCase();
    if (names.has(key))
      throw argumentError(`Duplicate reference filename: ${file}.`);
    names.add(key);
    const bytes = await readFile(path);
    if (!(await decodeImage(file, bytes)))
      throw argumentError(
        `Unsupported reference image: ${file}; use PNG or JPEG.`,
      );
    images.push({ file, sha256: digest(bytes), bytes });
  }
  const manifest = {
    images: images.map(({ file, sha256 }) => ({ file, sha256 })),
    hints,
    bbox: {},
  };
  const bundle =
    values.bundle !== undefined
      ? await prepareBundle(folder, values, manifest)
      : undefined;
  const shape = bundle ? bundle.shape : await loadShape(values, hints);
  if (shape) manifest.shape = shape.manifest;

  await mkdir(dirname(folder), { recursive: true });
  await mkdir(folder);
  const input = join(folder, "input");
  await mkdir(input);
  for (const { file, bytes } of images)
    await writeFile(join(input, file), bytes);
  await writeJson(join(input, "source.json"), manifest);
  const result = {
    status: "stopped",
    mode: shape ? "shape" : "image",
    iterations: 0,
    final_version: null,
    skipped: [
      ...deferredSteps,
      {
        step: "proportions",
        reason: "Awaiting description and reference bbox",
      },
    ],
    schema_gaps: [],
    shape_gaps: shape?.summary.shape_gaps ?? [],
    critic_last: null,
    validator: null,
    timings: [],
    model_calls: [],
    models: { builder: null, critic: null },
  };
  await writeJson(join(folder, "result.json"), result);
  const suggestion = bundle?.notes?.gameplay;
  const floors =
    suggestion?.floors ??
    (bundle?.notes?.masses?.length
      ? Math.max(...bundle.notes.masses.map((mass) => mass.floors))
      : undefined);
  const draftCategory = defaultCategory(hints.class, floors);
  const draftId = `core:building/${basename(folder)}`;
  const draftName = basename(folder)
    .replaceAll("_", " ")
    .replace(/(^|[ -])([a-z])/g, (_, prefix, letter) => `${prefix}${letter.toUpperCase()}`);
  await writeGameplayDraft(
    folder,
    {
      schema: "building-gameplay/1",
      id: draftId,
      name: { en: draftName, uk: draftName },
      status: "draft",
      category: draftCategory,
      tags: hints.class === "civic"
        ? ["civic", "education"]
        : hints.class === "commercial"
          ? ["commercial"]
          : hints.class === "industrial"
            ? ["industrial"]
            : ["residential"],
      ...(floors !== undefined && { floors }),
    },
    bundle?.notes,
  );
  await writeFile(join(folder, "log.md"), "# Reconstruction log\n\n");
  await workspaceLog(
    folder,
    `Initialized with ${manifest.images.length} reference(s); waiting for a description.`,
  );
  for (const { step, reason } of result.skipped) {
    await workspaceLog(folder, `Skipped ${step}: ${reason}.`);
  }
  if (bundle) {
    await writeBundle(folder, bundle);
    await configureBundleRoute(folder, values, bundle, result, 1);
  } else if (shape) await writeShape(folder, shape, hints);
  return {
    ok: true,
    source: manifest,
    result,
    ...(shape && { shape: shape.summary }),
    ...(bundle && { bundle: bundle.metadata }),
  };
}

async function configureBundleRoute(folder, values, bundle, result, version) {
  const checked = await logBlenderCheck(folder);
  result.route = bundle.route;
  if (result.route === "images") {
    const path = resolve(values.bundle);
    const local = relative(root, path);
    result.bundle_path =
      local.startsWith("..") || isAbsolute(local)
        ? path
        : local.split(sep).join("/");
    result.modeling_iterations = Number(values["modeling-iterations"]);
  } else {
    delete result.bundle_path;
    delete result.modeling_iterations;
  }
  if (result.route !== "description" && !checked.ok) {
    const codes = [...new Set(checked.issues.map(({ code }) => code))];
    const hint =
      "Fix the model package using docs/agents/blender-reference.md and rerun `pnpm blender check`; use `--route description` only when deliberately choosing that route.";
    result.status = "stopped";
    result.route_check = { status: "stopped", codes, hint };
    await rm(join(folder, `desc_v${version}.json`), { force: true });
    await writeJson(join(folder, "result.json"), result);
    throw new CliError(
      codes[0] ?? "MODEL_CHECK_FAILED",
      `Blender model check failed (${codes.join(", ")}). ${hint}`,
      checked.issues,
    );
  }
  delete result.route_check;
  await writeJson(join(folder, "result.json"), result);
  if (result.route === "description") return;
  const { id, schema, class: classification } = bundle.description;
  await writeJson(join(folder, `desc_v${version}.json`), {
    id: id.replaceAll("-", "_"),
    schema,
    class: classification,
    colors: {},
    footprint_tiles: bundle.notes.footprint_tiles,
    sockets: [],
    confidence: {},
    geometry: { source: "model", model: "input/visual.glb" },
  });
}

async function logBlenderCheck(folder) {
  const report = await checkBundle(join(folder, "input", "bundle"), {
    exportsOnly: true,
  }).catch(blenderFailure);
  if (
    !process.env.BLENDER_PATH &&
    report.issues.some(({ code }) => code === "BLENDER_NOT_FOUND")
  ) {
    await workspaceLog(
      folder,
      "Blender check skipped: Blender is not on PATH and BLENDER_PATH is unset.",
    );
    return report;
  }
  await workspaceLog(
    folder,
    `Blender check (exports only): ${JSON.stringify(report)}`,
  );
  const textureRoles = report.files?.["visual.glb"]?.textureRoles;
  if (textureRoles?.length)
    await workspaceLog(folder, `Texture roles: ${textureRoles.join(", ")}.`);
  return report;
}

async function loadShape(values, hints) {
  if (values.shape === undefined) {
    if (
      values["shape-scale"] !== undefined ||
      values["shape-anchor"] !== undefined
    ) {
      throw argumentError(
        "--shape-scale and --shape-anchor require an OBJ sketch.",
      );
    }
    return undefined;
  }
  return readShape(await readFile(values.shape), values, hints.footprint_tiles);
}

function readShape(bytes, values, footprintTiles, model = false) {
  const scale =
    model || values["shape-scale"] === undefined
      ? 1
      : Number(values["shape-scale"]);
  const anchor = model ? "origin" : (values["shape-anchor"] ?? "center");
  try {
    const sketch = rasterizeShape(bytes.toString("utf8"), {
      scale,
      anchor,
      footprintTiles,
    });
    return {
      bytes,
      sketch,
      summary: summarizeShape(sketch),
      manifest: {
        file: "shape.obj",
        sha256: digest(bytes),
        scale,
        anchor,
        footprint_tiles: sketch.footprint_tiles,
      },
    };
  } catch (error) {
    if (model && error instanceof ShapeFootprintError) {
      throw new CliError("MODEL_FOOTPRINT", error.message);
    }
    if (error instanceof ShapeSketchError) {
      throw new CliError("INVALID_SHAPE", error.message);
    }
    throw error;
  }
}

function shapeDescription(id, hints, summary) {
  const roofMaterial = "roof";
  return {
    schema: "building-description/1",
    id: `core:building/${id}`,
    class: {
      type: hints.class ?? "unknown",
      subtype: "unknown",
      era: hints.era ?? "unknown",
      region_style: "unknown",
    },
    footprint_tiles: summary?.footprint_tiles ?? hints.footprint_tiles,
    masses: (summary?.masses ?? []).map(
      ({
        id: massId,
        rect_px,
        floors,
        floor_height_px,
        ground_floor_height_px,
        shape,
        setback_px,
        roof,
      }) => ({
        id: massId,
        rect_px,
        floors,
        floor_height_px,
        ground_floor_height_px,
        shape,
        setback_px,
        roof: { ...roof, material: roofMaterial },
      }),
    ),
    facades: Object.fromEntries(["n", "e", "s", "w"].map((side) => [side, {}])),
    colors: {},
  };
}

async function writeShapeFiles(folder, shape, floorHeightsEditable = false) {
  await writeFile(join(folder, "input", shape.manifest.file), shape.bytes);
  await writeJson(join(folder, "shape.json"), {
    ...shape.manifest,
    ...shape.summary,
    ...(floorHeightsEditable && { floor_heights_editable: true }),
  });
  await writeFile(join(folder, "shape-top.png"), shapeTopPng(shape.sketch));
  await workspaceLog(
    folder,
    `Shape sketch: ${shape.summary.footprint_tiles.join("×")} tiles, up to ${shape.summary.max_floors} floors, ${shape.summary.masses.length} suggested masses (coverage ${shape.summary.coverage}).`,
  );
}

async function writeShape(folder, shape, hints = {}) {
  const bundle = await loadReport(join(folder, "input", "bundle.json"));
  await writeShapeFiles(folder, shape, Boolean(bundle));
  const descriptionPath = join(folder, "desc_v1.json");
  const scaffold = shapeDescription(basename(folder), hints, shape.summary);
  if (existsSync(descriptionPath)) {
    const description = await readJson(descriptionPath);
    description.footprint_tiles = scaffold.footprint_tiles;
    description.masses = scaffold.masses;
    await writeJson(descriptionPath, description);
  } else {
    await writeJson(descriptionPath, scaffold);
  }
  const resultPath = join(folder, "result.json");
  const result = await readJson(resultPath);
  result.mode = "shape";
  result.shape_gaps = shape.summary.shape_gaps;
  await writeJson(resultPath, result);
}

function axisAlignedRectangle(polygon) {
  if (!polygon || polygon.length !== 4) return false;
  const xs = new Set(polygon.map(([x]) => x));
  const ys = new Set(polygon.map(([, y]) => y));
  return (
    xs.size === 2 &&
    ys.size === 2 &&
    polygon.every((point, index) => {
      const next = polygon[(index + 1) % polygon.length];
      return point[0] === next[0] || point[1] === next[1];
    })
  );
}

export function modelMassSummary(notes) {
  const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
  const floorHeightPx =
    GAME_CONSTANTS.building.defaultFloorHeightMeters / metersPerPixel;
  return notes.masses.map((mass, index) => {
    const [x, y, width, depth] = mass.bbox_m;
    const rectPx = [x, y, width, depth].map((value) =>
      Math.round(value / metersPerPixel),
    );
    const polygonPx = mass.polygon_m?.map(([px, py]) => [
      Math.round(px / metersPerPixel),
      Math.round(py / metersPerPixel),
    ]);
    const polygonal = polygonPx && !axisAlignedRectangle(polygonPx);
    return {
      id: `model_${index + 1}`,
      ...(polygonal ? { polygon_px: polygonPx } : { rect_px: rectPx }),
      floors: mass.floors,
      height_px: mass.floors * floorHeightPx,
      floor_height_px: floorHeightPx,
      ground_floor_height_px: floorHeightPx,
      shape: "box",
      roof: { ...mass.roof },
    };
  });
}

async function prepareBundle(folder, values, manifest, previous) {
  if (!values.bundle?.trim())
    throw argumentError("Provide --bundle <reference.zip>.");
  const { files, payload, warnings } = await readReferenceBundle(values.bundle);
  const metadata = { files, warnings };
  const notes = parseReferenceNotes(payload.get("notes.json"), warnings);
  if (notes) files.find(({ file }) => file === "notes.json").used = "notes";
  const route =
    values.route ?? (payload.has("visual.glb") ? "model" : "description");
  const model = route !== "description";
  const { hints } = manifest;
  if (previous?.footprint_hint) delete hints.footprint_tiles;
  const explicitFootprint = hints.footprint_tiles;
  const modelFootprint = model ? notes?.footprint_tiles : undefined;
  if (
    modelFootprint &&
    explicitFootprint &&
    !isDeepStrictEqual(explicitFootprint, modelFootprint)
  ) {
    throw new CliError(
      "MODEL_FOOTPRINT",
      `Footprint hint ${explicitFootprint.join("×")} does not match the declared model footprint ${modelFootprint.join("×")}.`,
    );
  }
  if (
    model &&
    (values.shape !== undefined ||
      (values["shape-anchor"] !== undefined &&
        values["shape-anchor"] !== "origin") ||
      (values["shape-scale"] !== undefined &&
        Number(values["shape-scale"]) !== 1))
  ) {
    throw argumentError(
      "The model route uses the bundle's shape.obj in metres with its origin at the southwest corner.",
    );
  }
  const preferredFootprint = explicitFootprint ?? notes?.footprint_tiles;
  let shape;
  const obj = payload.get("shape.obj");
  if (obj && values.shape) {
    throw argumentError(
      "Use either the bundle's shape.obj or --shape, not both.",
    );
  }
  if (model) {
    if (obj && modelFootprint) {
      shape = readShape(obj, values, modelFootprint, true);
    }
    if (obj) {
      if (shape) shape.manifest.from_bundle = true;
      files.find(({ file }) => file === "shape.obj").used = "shape";
    }
  } else if (obj || values.shape) {
    const bytes = obj ?? (await readFile(values.shape));
    try {
      shape = readShape(bytes, values, explicitFootprint);
      if (
        !explicitFootprint &&
        preferredFootprint &&
        preferredFootprint.every(
          (tiles, axis) => tiles >= shape.summary.footprint_tiles[axis],
        )
      ) {
        shape = readShape(bytes, values, preferredFootprint);
      }
    } catch (error) {
      if (obj && error.code === "INVALID_SHAPE") {
        throw new InvalidBundleError(`shape.obj: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
    if (obj) {
      shape.manifest.from_bundle = true;
      files.find(({ file }) => file === "shape.obj").used = "shape";
    }
  } else if (manifest.shape && !manifest.shape.from_bundle) {
    const existing = manifest.shape;
    const bytes = await readFile(join(folder, "input", existing.file));
    if (digest(bytes) !== existing.sha256)
      throw new CliError(
        "REFERENCE_CHANGED",
        `Shape sketch hash changed: ${existing.file}.`,
      );
    shape = readShape(
      bytes,
      {
        "shape-scale": existing.scale,
        "shape-anchor": existing.anchor,
      },
      existing.footprint_tiles,
    );
  } else {
    await loadShape(values, hints);
  }
  if (notes?.footprint_tiles) {
    const actual =
      modelFootprint ?? shape?.summary.footprint_tiles ?? explicitFootprint;
    if (actual && !isDeepStrictEqual(actual, notes.footprint_tiles)) {
      warnings.push(
        `Notes footprint ${notes.footprint_tiles.join("×")} differs from ${shape ? "shape" : "explicit hint"} ${actual.join("×")}.`,
      );
    }
    if (!explicitFootprint) {
      hints.footprint_tiles = actual ?? notes.footprint_tiles;
      metadata.footprint_hint = true;
    }
  }

  const oldImage = previous?.input_image;
  if (oldImage) {
    if (!/^(iso|bundle-iso-[1-9]\d*)\.png$/.test(oldImage)) {
      throw new InvalidBundleError(
        "Unexpected image filename in the previous bundle manifest.",
      );
    }
    manifest.images = manifest.images.filter(({ file }) => file !== oldImage);
    delete manifest.bbox[oldImage];
  }
  const iso = payload.get("iso.png");
  if (iso && manifest.images.length < 3) {
    try {
      // Bound decoded PNG memory as well as the ZIP member's byte count.
      if (
        iso.length < 33 ||
        iso.readUInt32BE(16) * iso.readUInt32BE(20) * 8 >
          GAME_CONSTANTS.building.bundleMaxBytes
      ) {
        throw new Error("Image dimensions exceed the reference bundle budget.");
      }
      await decodeImage("iso.png", iso);
    } catch (error) {
      throw new InvalidBundleError(`iso.png: ${error.message}`, {
        cause: error,
      });
    }
    const names = new Set(
      manifest.images.map(({ file }) => file.toLowerCase()),
    );
    let file = "iso.png";
    for (let suffix = 1; names.has(file); suffix++)
      file = `bundle-iso-${suffix}.png`;
    const image = files.find(({ file: name }) => name === "iso.png");
    image.used = "image";
    metadata.input_image = file;
    manifest.images.splice(1, 0, { file, sha256: image.sha256 });
  } else if (iso) {
    warnings.push(
      "iso.png was not added to the reference list: all 3 image slots are occupied.",
    );
  }
  if (shape) manifest.shape = shape.manifest;
  else delete manifest.shape;
  const description = shapeDescription(basename(folder), hints, shape?.summary);
  const outputs = await makeNotesOutputs(notes, description, warnings);
  if (
    model &&
    shape &&
    notes?.masses.some(
      ({ polygon_m }) => polygon_m && !axisAlignedRectangle(polygon_m),
    )
  ) {
    // Box-decomposition gaps (coverage, oblique or curved walls, sketch roofs)
    // and notes-to-box mass matching describe masses that the polygonal model
    // masses replace.
    shape.summary = {
      ...shape.summary,
      masses: modelMassSummary(notes),
      shape_gaps: [],
    };
    const kept = warnings.filter(
      (warning) => !warning.endsWith("did not match a shape mass."),
    );
    warnings.splice(0, warnings.length, ...kept);
  }
  return {
    metadata,
    payload,
    oldImage,
    shape,
    description,
    notes,
    route,
    ...outputs,
  };
}

async function writeBundle(folder, bundle, version = 1) {
  const input = join(folder, "input");
  const directory = join(input, "bundle");
  await mkdir(directory, { recursive: true });
  for (const file of bundleFiles) {
    const bytes = bundle.payload.get(file);
    const path = join(directory, file);
    if (bytes) await writeFile(path, bytes);
    else await rm(path, { force: true });
  }
  if (bundle.oldImage && bundle.oldImage !== bundle.metadata.input_image) {
    await rm(join(input, bundle.oldImage), { force: true });
  }
  if (bundle.metadata.input_image) {
    await writeFile(
      join(input, bundle.metadata.input_image),
      bundle.payload.get("iso.png"),
    );
  }
  if (bundle.shape) {
    await writeShapeFiles(folder, bundle.shape, true);
  } else {
    for (const path of [
      join(input, "shape.obj"),
      join(folder, "shape.json"),
      join(folder, "shape-top.png"),
    ]) {
      await rm(path, { force: true });
    }
  }
  for (const [file, value] of [
    ["notes-hints.json", bundle.notesHints],
    ["notes-colors.json", bundle.notesColors],
  ]) {
    const path = join(folder, file);
    if (value) await writeJson(path, value);
    else await rm(path, { force: true });
  }
  await writeJson(join(folder, `desc_v${version}.json`), bundle.description);
  await writeJson(join(input, "bundle.json"), bundle.metadata);
  await workspaceLog(
    folder,
    `Reference bundle: ${bundle.metadata.files.map(({ file, used }) => `${file} (${used})`).join(", ")}.`,
  );
  for (const warning of bundle.metadata.warnings)
    await workspaceLog(folder, `Bundle warning: ${warning}`);
  for (const field of ["approximations", "assumptions"])
    for (const line of bundle.notesHints?.[field] ?? [])
      await workspaceLog(folder, `Bundle ${field}: ${JSON.stringify(line)}.`);
}

async function writeGameplayDraft(folder, draft, notes) {
  let value = draft;
  if (notes?.gameplay) {
    const [{ categories }, { tags }] = await Promise.all(
      ["categories", "tags"].map((name) =>
        readJson(new URL(`../../assets/registry/${name}.json`, import.meta.url)),
      ),
    );
    const applied = applyGameplaySuggestion(draft, notes, { categories, tags });
    value = applied.value;
    for (const warning of applied.warnings)
      await workspaceLog(folder, `Gameplay suggestion: ${warning}`);
    await workspaceLog(
      folder,
      `Gameplay draft filled from notes.json; review before approval. ${notes.gameplay.reasoning?.join(" ") ?? ""}`.trim(),
    );
  }
  await writeJson(join(folder, "gameplay.json"), orderGameplayKeys(value));
}

async function attachBundle(folder, values, result) {
  const path = join(folder, "input", "source.json");
  const manifest = await readJson(path);
  const previous = await loadReport(join(folder, "input", "bundle.json"));
  const bundle = await prepareBundle(folder, values, manifest, previous);
  const version = result.iterations + 1;
  await writeBundle(folder, bundle, version);
  await writeJson(path, manifest);
  const draft = await loadReport(join(folder, "gameplay.json"));
  if (draft && bundle.notes?.gameplay) await writeGameplayDraft(folder, draft, bundle.notes);
  await rm(join(folder, "validate", `v${version}.json`), { force: true });
  result.mode = bundle.shape ? "shape" : "image";
  result.shape_gaps = bundle.shape?.summary.shape_gaps ?? [];
  result.critic_last = null;
  if (result.status === "ready_for_review") result.status = "stopped";
  await configureBundleRoute(folder, values, bundle, result, version);
  return {
    ok: true,
    source: manifest,
    result,
    version,
    bundle: bundle.metadata,
  };
}

async function attachShape(folder, values) {
  if (values.shape === undefined) {
    throw argumentError("Provide --shape <sketch.obj>.");
  }
  const manifestPath = join(folder, "input", "source.json");
  const manifest = await readJson(manifestPath);
  const shape = await loadShape(values, manifest.hints);
  manifest.shape = shape.manifest;
  await writeJson(manifestPath, manifest);
  await writeShape(folder, shape, manifest.hints);
  return { ok: true, shape: shape.summary };
}

async function sketchIssues(folder, shape, description) {
  const bytes = await readFile(join(folder, "input", shape.file));
  if (digest(bytes) !== shape.sha256) {
    throw new CliError(
      "REFERENCE_CHANGED",
      `Shape sketch hash changed: ${shape.file}.`,
    );
  }
  const sketch = rasterizeShape(bytes.toString("utf8"), {
    scale: shape.scale,
    anchor: shape.anchor,
    footprintTiles: shape.footprint_tiles,
  });
  return shapeLockIssues(description, {
    ...summarizeShape(sketch),
    footprint_tiles: sketch.footprint_tiles,
    floor_heights_editable: (await readJson(join(folder, "shape.json")))
      .floor_heights_editable,
  });
}

async function updateBboxes(folder, manifest, input) {
  if (input === undefined) return;
  const bboxes = await objectOption(input, "--bbox");
  for (const [file, box] of Object.entries(bboxes)) {
    const image = manifest.images.find((item) => item.file === file);
    if (!image) throw argumentError(`Unknown bbox reference: ${file}.`);
    if (
      !Array.isArray(box) ||
      box.length !== 4 ||
      !box.every(Number.isSafeInteger)
    ) {
      throw argumentError(
        `bbox for ${file} must be [x, y, width, height] in pixels.`,
      );
    }
    const [x, y, width, height] = box;
    const bytes = await readFile(join(folder, "input", image.file));
    if (digest(bytes) !== image.sha256)
      throw new CliError(
        "REFERENCE_CHANGED",
        `Reference hash changed: ${file}.`,
      );
    const dimensions = await decodeImage(file, bytes);
    if (
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      x + width > dimensions.width ||
      y + height > dimensions.height
    ) {
      throw argumentError(`bbox is outside the reference image: ${file}.`);
    }
  }
  Object.assign(manifest.bbox, bboxes);
  await writeJson(join(folder, "input", "source.json"), manifest);
}

async function loadReport(path) {
  try {
    return await readJson(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

async function renderBuilding(...args) {
  const { renderReconstruction } = await import("../render-headless/cli.mjs");
  return renderReconstruction(...args);
}

const visualViews = ["ref", "n", "e", "s", "w"];

async function visualModel(folder) {
  const bundle = await loadReport(join(folder, "input", "bundle.json"));
  const entry = bundle?.files.find(({ file }) => file === "visual.glb");
  if (!entry) return undefined;
  return {
    file: join(folder, "input", "bundle", "visual.glb"),
    directory: join(folder, "renders", "visual"),
    sha256: entry.sha256,
  };
}

async function renderWithVisual(folder, version, render) {
  const visual = await visualModel(folder);
  if (!visual) return render();
  const marker = join(visual.directory, "frames.json");
  await rm(marker, { force: true });
  const rendered = await render(visual);
  for (const view of visualViews)
    await stat(join(visual.directory, `${view}.png`));
  await writeJson(marker, {
    version,
    sha256: visual.sha256,
    cameras: rendered.visualCameras,
  });
  return rendered;
}

async function currentVisual(folder, version) {
  const visual = await visualModel(folder);
  if (!visual || !version) return undefined;
  const marker = await loadReport(join(visual.directory, "frames.json"));
  if (marker?.version === version && marker.sha256 === visual.sha256)
    return { ...visual, cameras: marker.cameras };
  return undefined;
}

async function logColorSamples(folder, name, result, description, evidence) {
  if (!evidence) return [];
  const palette = PNG.sync.read(
    await readFile(join(root, "assets", "palette", "core.png")),
  ).data;
  const paletteGapThreshold = 10;
  const notesColors = await loadReport(join(folder, "notes-colors.json"));
  const warnings = [];
  for (const [role, color] of Object.entries(description.colors ?? {})) {
    if (!color.sample) continue;
    const sample = evidence.samples?.[color.sample];
    if (!sample) continue;
    const warning = referenceColorWarning(role, sample.rgb, notesColors);
    if (warning) {
      warnings.push(
        makeCliIssue("BUNDLE_COLOR_MISMATCH", `/colors/${role}`, warning),
      );
      await workspaceLog(folder, `${name}: bundle warning: ${warning}`);
    }
  }
  for (const [sampleName, sample] of Object.entries(evidence.samples ?? {})) {
    const match = nearestPaletteIndex(palette, sample.rgb);
    await workspaceLog(
      folder,
      `${name}: color sample ${sampleName} rgb=[${sample.rgb.join(",")}] palette=${match.index} DeltaE2000=${match.deltaE.toFixed(6)}.`,
    );
    if (match.deltaE >= paletteGapThreshold) {
      const duplicate = result.schema_gaps.some(
        ({ field }) => field === `colors.${sampleName}`,
      );
      if (!duplicate) {
        result.schema_gaps.push({
          field: `colors.${sampleName}`,
          observed: `Reference sample RGB [${sample.rgb.join(",")}] is ${match.deltaE.toFixed(6)} DeltaE2000 from palette index ${match.index}`,
          workaround:
            "Use the nearest palette entry while palette expansion is reviewed",
          impact: "medium",
        });
        await workspaceLog(
          folder,
          `${name}: palette schema_gap candidate for ${sampleName}: DeltaE2000=${match.deltaE.toFixed(6)}.`,
        );
      }
    }
  }
  result.skipped = result.skipped.filter(
    ({ step }) => step !== "sample_colors",
  );
  return warnings;
}

async function renderCameraSheetBuilding(...args) {
  const { renderCameraSheet } = await import("../render-headless/cli.mjs");
  return renderCameraSheet(...args);
}

async function renderCameraPresetBuilding(...args) {
  const { renderCameraPreset } = await import("../render-headless/cli.mjs");
  return renderCameraPreset(...args);
}

function skippedSteps(cameraPreset, box, reference) {
  const skipped = cameraPreset
    ? deferredSteps.filter(({ step }) => step !== "match_camera")
    : deferredSteps;
  return box
    ? skipped
    : [
        ...skipped,
        {
          step: "proportions",
          reason: reference
            ? `No bbox for primary reference (${reference})`
            : "No reference image",
        },
      ];
}

async function loadSelectedCamera(folder, version) {
  for (let current = version; current > 0; current -= 1) {
    const path = join(folder, "renders", `v${current}`, "camera.json");
    const value = await loadReport(path);
    if (value) {
      try {
        return { preset: parseCameraSelection(value), value };
      } catch (error) {
        throw new CliError("INVALID_CAMERA_SELECTION", error.message);
      }
    }
  }
  return undefined;
}

function tasksById(taskRoot) {
  return new Map(
    loadTasks(taskRoot).map(({ metadata }) => [metadata.id, metadata]),
  );
}

function unresolvedHighGaps(result) {
  return result.schema_gaps.filter(
    ({ impact, resolved, decision }) =>
      impact === "high" && !resolved && !decision,
  );
}

async function resumeWaitingSchema(folder, result, taskRoot) {
  if (result.status !== "waiting_schema") return;
  const waiting = result.schema_gaps.filter(
    ({ decision, resolved }) => decision?.kind === "wait_for" && !resolved,
  );
  const tasks = tasksById(taskRoot);
  const open = waiting.filter(
    ({ decision }) => tasks.get(decision.task_id)?.status !== "done",
  );
  if (open.length) {
    throw new CliError(
      "WAITING_SCHEMA",
      `Waiting for task(s): ${open.map(({ decision }) => decision.task_id).join(", ")}.`,
    );
  }
  for (const gap of waiting) gap.resolved = true;
  result.status = unresolvedHighGaps(result).length
    ? "waiting_decision"
    : result.final_version
      ? "ready_for_review"
      : "stopped";
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `Schema task(s) closed; continuing from the next version.`,
  );
}

async function step(
  folder,
  values,
  result,
  render,
  taskRoot,
  bakeFacadesImpl,
) {
  if (!values.desc) throw argumentError("Provide --desc <description.json>.");
  result.models ??= { builder: null, critic: null };
  if (values.model) result.models.builder = values.model.trim();
  await resumeWaitingSchema(folder, result, taskRoot);
  if (result.status === "waiting_schema") {
    throw new CliError(
      "WAITING_SCHEMA",
      "Reconstruction is waiting for a schema task to close.",
    );
  }
  if (
    result.status === "waiting_decision" ||
    unresolvedHighGaps(result).length
  ) {
    throw new CliError(
      "WAITING_DECISION",
      "Reconstruction is waiting for a human schema-gap decision.",
    );
  }
  const critic = result.critic_last;
  const rejection = await readRejection(folder);
  const decidedSinceCritic = result.schema_gaps.some(
    ({ decision }) => decision?.version === result.final_version,
  );
  if (
    critic?.version === result.final_version &&
    rejection?.version !== result.final_version &&
    !decidedSinceCritic &&
    critic?.verdict === "good_enough" &&
    !critic.findings?.some(({ severity }) =>
      ["high", "medium"].includes(severity),
    )
  ) {
    throw new CliError(
      "ITERATION_GOOD_ENOUGH",
      "Iteration stopped by an accepted good-enough critic verdict.",
    );
  }
  if (result.iterations >= maxIterations)
    throw new CliError("ITERATION_LIMIT", "Iteration limit reached.");
  const version = result.iterations + 1;
  const name = `v${version}`;
  const reportPath = join(folder, "validate", `${name}.json`);
  const previous = await loadReport(reportPath);
  const previousFailures = previous?.description_failures ?? 0;
  if (previousFailures >= maxAttempts) {
    throw new CliError(
      "RETRY_LIMIT",
      "Description retry limit reached.",
      previous.errors,
    );
  }
  const manifest = await readJson(join(folder, "input", "source.json"));
  const selectedCamera = await loadSelectedCamera(folder, result.final_version);
  await updateBboxes(folder, manifest, values.bbox);
  const text = await readFile(values.desc, "utf8");
  await mkdir(dirname(reportPath), { recursive: true });

  const started = performance.now();
  let description;
  let validation;
  let evidence;
  try {
    description = JSON.parse(text);
  } catch (error) {
    validation = {
      errors: [makeCliIssue("JSON_PARSE_ERROR", "", error.message)],
      warnings: [],
    };
  }
  if (!validation) {
    const route =
      values.route ??
      result.route ??
      description?.geometry?.source ??
      "description";
    const source = route === "images" ? "model" : route;
    if (
      description &&
      source !== (description.geometry?.source ?? "description")
    ) {
      throw argumentError(
        `--route ${route} does not match the description geometry source.`,
      );
    }
    if (source === "model" && !(await visualModel(folder)))
      throw argumentError(
        `--route ${route} requires a checked bundle with visual.glb.`,
      );
    result.route = route;
    try {
      evidence = await readJson(join(folder, `evidence_${name}.json`));
      await writeJson(join(folder, "evidence.json"), evidence);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      try {
        evidence = await readJson(join(folder, "evidence.json"));
      } catch (fallbackError) {
        if (fallbackError.code !== "ENOENT") throw fallbackError;
      }
    }
    validation = await validateBuildingDescription(description, {
      evidence,
      assetDirectory: folder,
    });
    if (validation.errors.length === 0 && manifest.shape && source !== "model") {
      validation.errors.push(
        ...(await sketchIssues(folder, manifest.shape, description)),
      );
    }
  }
  const failed = validation.errors.length > 0;
  const report = {
    ...validation,
    description_failures: previousFailures + Number(failed),
    proportions: null,
  };
  const timing = { version, validation_ms: performance.now() - started };
  result.timings.push(timing);
  if (failed) {
    const retry = report.description_failures < maxAttempts;
    result.status = "stopped";
    await writeFile(
      join(
        folder,
        "validate",
        `${name}-attempt${report.description_failures}.txt`,
      ),
      text,
    );
    await writeJson(reportPath, report);
    await writeJson(join(folder, "result.json"), result);
    await workspaceLog(
      folder,
      `${name}: description invalid (${validation.errors.map(({ code, path }) => `${code} ${path}`).join("; ")}); ${retry ? "retry allowed" : "retry limit reached"}.`,
    );
    return { ok: false, version, ...validation, retry, result };
  }

  const descPath = join(folder, `desc_${name}.json`);
  await writeFile(descPath, text);
  await writeJson(reportPath, report);
  await workspaceLog(
    folder,
    `${name}: description validated${validation.warnings.length ? ` (${validation.warnings.length} warnings)` : ""}.`,
  );
  const reference = manifest.images[0]?.file;
  const box =
    reference && Object.hasOwn(manifest.bbox, reference)
      ? manifest.bbox[reference]
      : undefined;
  const proportionsSkipped = {
    step: "proportions",
    reason: reference
      ? `No bbox for primary reference (${reference})`
      : "No reference image",
  };
  result.skipped = skippedSteps(selectedCamera, box, reference);
  report.warnings.push(
    ...(await logColorSamples(folder, name, result, description, evidence)),
  );
  if (!box)
    await workspaceLog(
      folder,
      `Skipped ${name} proportions: ${proportionsSkipped.reason}.`,
    );
  try {
    const asset = join(folder, "build", name);
    const hasBakedFacades = description.masses?.some((mass) =>
      Object.values(mass.facades ?? {}).some(
        (facade) => facade.source === "baked",
      ),
    );
    const { buildMs, renderMs, silhouetteAspect, farViewHeights } =
      await renderWithVisual(folder, version, async (visual) => {
        if (hasBakedFacades) {
          if (!visual) {
            throw new Error("Baked facades require visual.glb in the bundle.");
          }
          const baked = await bakeFacadesImpl(
            dirname(visual.file),
            join(folder, "shape.json"),
            join(folder, "input", "baked-facades"),
          );
          if (!baked.ok) {
            throw new Error(
              baked.issues.map(({ code, message }) => `[${code}] ${message}`).join("; "),
            );
          }
        }
        return render(
          descPath,
          join(folder, "renders", name),
          asset,
          Boolean(box),
          selectedCamera?.preset,
          visual,
        );
      });
    if (selectedCamera) {
      await writeJson(
        join(folder, "renders", name, "camera.json"),
        selectedCamera.value,
      );
    }
    timing.build_ms = buildMs;
    timing.render_ms = renderMs;
    await writeFile(join(asset, "description.json"), text);
    if (evidence) await writeJson(join(asset, "evidence.json"), evidence);
    const assetValidation = await validateAsset(asset);
    report.errors.push(
      ...assetValidation.errors.map((error) =>
        error.path.startsWith("/lods") || error.path === "/lot_props"
          ? {
              ...error,
              message: `${error.message}. Simplify the description or record a schema_gap if simplification is not possible.`,
            }
          : error,
      ),
    );
    report.warnings.push(...assetValidation.warnings);
    if (assetValidation.lods) {
      const { lods, budgets, lot_props } = assetValidation;
      report.lod = {
        lods,
        budgets,
        lot_props,
        far_view_heights: farViewHeights,
      };
    }
    result.validator = assetValidation;
    result.skipped = result.skipped.filter(
      ({ step }) => step !== "asset_validate",
    );
    if (box) {
      if (!(Number.isFinite(silhouetteAspect) && silhouetteAspect > 0)) {
        throw new Error("Missing rendered silhouette aspect ratio.");
      }
      const expected = box[2] / box[3];
      const difference = Math.abs(silhouetteAspect / expected - 1);
      const ok = difference <= proportionTolerance + Number.EPSILON;
      report.proportions = {
        image: reference,
        expected,
        actual: silhouetteAspect,
        difference,
        ok,
      };
      if (!ok) {
        report.errors.push({
          code: "PROPORTION_MISMATCH",
          path: "/bbox",
          message: `Silhouette differs from ${reference} by ${(100 * difference).toFixed(1)}%; revise the description or bbox.`,
        });
      }
    }
  } catch (error) {
    result.status = "stopped";
    result.skipped = [
      ...deferredSteps,
      { step: "proportions", reason: "Build or render did not complete" },
    ];
    await writeJson(join(folder, "result.json"), result);
    await workspaceLog(
      folder,
      `${name}: build or render failed: ${error.message}`,
    );
    throw new CliError("BUILD_RENDER_ERROR", error.message);
  }
  result.iterations = version;
  result.final_version = version;
  result.status = report.errors.length ? "stopped" : "ready_for_review";
  await writeJson(reportPath, report);
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `${name}: built and rendered ref, n, e, s, w, top, lod1, lod2, far; ${report.proportions ? `proportions ${report.proportions.ok ? "passed" : "failed"}; ` : ""}${result.status}.`,
  );
  return {
    ok: !report.errors.length,
    version,
    ...report,
    retry: Boolean(report.errors.length && version < maxIterations),
    result,
  };
}

async function cameraSheet(folder, result, renderSheet) {
  if (!result.final_version) {
    throw new CliError(
      "VERSION_NOT_READY",
      "Build a reconstruction version before rendering a camera sheet.",
    );
  }
  const version = result.final_version;
  const description = join(folder, `desc_v${version}.json`);
  const output = join(folder, "renders", `v${version}`, "camera-sheet.png");
  await renderSheet(description, output, CAMERA_PRESETS);
  return {
    ok: true,
    version,
    sheet: output,
    presets: CAMERA_PRESETS,
  };
}

async function selectCamera(folder, presetNumber, result, renderPreset) {
  if (!result.final_version) {
    throw new CliError(
      "VERSION_NOT_READY",
      "Build a reconstruction version before selecting a camera preset.",
    );
  }
  const version = result.final_version;
  const versionFolder = join(folder, "renders", `v${version}`);
  const description = join(folder, `desc_v${version}.json`);
  const sheet = join(versionFolder, "camera-sheet.png");
  try {
    await readFile(sheet);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new CliError(
        "CAMERA_SHEET_REQUIRED",
        "Render the camera sheet before selecting a preset.",
      );
    }
    throw error;
  }
  const preset = getCameraPreset(Number(presetNumber));
  const selection = serializeCameraPreset(preset);
  const manifest = await readJson(join(folder, "input", "source.json"));
  const reference = manifest.images[0]?.file;
  const box =
    reference && Object.hasOwn(manifest.bbox, reference)
      ? manifest.bbox[reference]
      : undefined;
  const rendered = await renderWithVisual(folder, version, (visual) =>
    renderPreset(
      description,
      join(versionFolder, "ref.png"),
      preset,
      join(folder, "build", `v${version}`),
      Boolean(box),
      visual,
    ),
  );
  const reportPath = join(folder, "validate", `v${version}.json`);
  const report = await readJson(reportPath);
  const wasProportionMismatch = report.errors.some(
    ({ code }) => code === "PROPORTION_MISMATCH",
  );
  if (box && report.proportions) {
    if (!(
      Number.isFinite(rendered.silhouetteAspect) &&
      rendered.silhouetteAspect > 0
    )) {
      throw new CliError(
        "INVALID_SILHOUETTE_ASPECT",
        "Selected camera did not return a valid silhouette aspect ratio.",
      );
    }
    const expected = box[2] / box[3];
    const difference = Math.abs(rendered.silhouetteAspect / expected - 1);
    const ok = difference <= proportionTolerance + Number.EPSILON;
    report.proportions = {
      image: reference,
      expected,
      actual: rendered.silhouetteAspect,
      difference,
      ok,
    };
    report.errors = report.errors.filter(
      ({ code }) => code !== "PROPORTION_MISMATCH",
    );
    if (!ok) {
      report.errors.push({
        code: "PROPORTION_MISMATCH",
        path: "/bbox",
        message: `Silhouette differs from ${reference} by ${(100 * difference).toFixed(1)}%; revise the description or bbox.`,
      });
    }
    if (result.status === "ready_for_review" || wasProportionMismatch) {
      result.status = report.errors.length ? "stopped" : "ready_for_review";
    }
  }
  if (report.lod && rendered.farViewHeights) {
    report.lod.far_view_heights = rendered.farViewHeights;
  }
  await writeJson(reportPath, report);
  const timing = result.timings.find(
    ({ version: timingVersion }) => timingVersion === version,
  );
  if (timing && rendered.buildMs !== undefined) {
    timing.build_ms += rendered.buildMs;
    timing.render_ms += rendered.renderMs;
  }
  await writeJson(join(versionFolder, "camera.json"), selection);
  result.skipped = result.skipped.filter(({ step }) => step !== "match_camera");
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `Selected camera preset ${preset.number} (${preset.name}) for v${version} and following versions.`,
  );
  return { ok: true, version, camera: selection };
}

function collectDescriptionFields(
  value,
  fields = new Set(),
  paths = new Set(),
  path = "",
) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      collectDescriptionFields(item, fields, paths, `${path}/${index}`);
    }
    return { fields, paths };
  }
  if (!isRecord(value)) return { fields, paths };
  for (const [key, child] of Object.entries(value)) {
    fields.add(key);
    const childPath = `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
    paths.add(childPath);
    collectDescriptionFields(child, fields, paths, childPath);
  }
  return { fields, paths };
}

function normalizedShapePath(path) {
  return path.replace(/\/\d+(?=\/|$)/g, "/*");
}

function isShapeLockedPath(path, lockedPaths) {
  const normalized = normalizedShapePath(path);
  return lockedPaths.some((lockedPath) => {
    const locked = normalizedShapePath(lockedPath);
    if (locked === "/masses") return normalized === locked;
    return locked === normalized || locked.startsWith(`${normalized}/`);
  });
}

function isShapeLockedFinding(field, lockedPaths) {
  if (typeof field !== "string") return false;
  const path = `/${field
    .replace(/^\//, "")
    .replace(/\[(\d+)\]/g, "/$1")
    .replace(/\[\]/g, "/*")
    .replace(/\./g, "/")}`;
  return isShapeLockedPath(path, lockedPaths);
}

async function criticInput(folder, result) {
  if (!result.final_version) {
    throw new CliError(
      "CRITIC_NOT_READY",
      "No rendered reconstruction version is ready for critic input.",
    );
  }
  const version = result.final_version;
  const name = `v${version}`;
  const manifest = await readJson(join(folder, "input", "source.json"));
  const description = await readJson(join(folder, `desc_${name}.json`));
  const { fields, paths } = collectDescriptionFields(description);
  const lockedPaths =
    result.mode === "shape"
      ? shapeLockedPaths(await readJson(join(folder, "shape.json")))
      : [];
  const fieldPaths = [...paths].filter(
    (path) => !isShapeLockedPath(path, lockedPaths),
  );
  const availableFields =
    result.mode === "shape"
      ? [...fields].filter((field) =>
          fieldPaths.some((path) => path.split("/").includes(field)),
        )
      : [...fields];
  const renders = {};
  for (const view of ["ref", "n", "e", "s", "w", "top"]) {
    const path = join(folder, "renders", name, `${view}.png`);
    try {
      await readFile(path);
      renders[view] = `renders/${name}/${view}.png`;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const visual = await currentVisual(folder, version);
  return {
    ok: true,
    critic_schema: "building-critic/1",
    mode: result.mode,
    version,
    references: manifest.images.map(({ file, sha256 }) => ({ file, sha256 })),
    bbox: manifest.bbox,
    renders,
    ...(visual && {
      model_reference: {
        kind: "visual.glb",
        camera: await loadReport(join(folder, "renders", name, "camera.json")),
        cameras: visual.cameras,
        renders: Object.fromEntries(
          visualViews.map((view) => [view, `renders/visual/${view}.png`]),
        ),
      },
    }),
    fields: availableFields.sort(),
    field_paths: fieldPaths.sort(),
  };
}

async function criticSave(folder, values, result) {
  if (result.status === "waiting_decision") {
    throw new CliError(
      "WAITING_DECISION",
      "Resolve high-impact schema gaps before saving another critic response.",
    );
  }
  if (result.status === "waiting_schema") {
    throw new CliError(
      "WAITING_SCHEMA",
      "Wait for the linked schema task to close before saving another critic response.",
    );
  }
  if (!values.responseFile) throw argumentError("Provide <response.json>.");
  if (!result.final_version) {
    throw new CliError(
      "CRITIC_NOT_READY",
      "No rendered reconstruction version is ready for a critic response.",
    );
  }
  const version = result.final_version;
  const name = `v${version}`;
  result.models ??= { builder: null, critic: null };
  if (values.model) result.models.critic = values.model.trim();
  let critic;
  try {
    critic = await readJson(resolve(values.responseFile));
  } catch (error) {
    throw new CliError(
      "CRITIC_RESPONSE_READ_ERROR",
      `Could not read critic response: ${error.message}`,
    );
  }
  const validation = validateBuildingCritic(critic);
  if (
    result.mode === "shape" &&
    isRecord(critic) &&
    Array.isArray(critic.findings)
  ) {
    const lockedPaths = shapeLockedPaths(
      await readJson(join(folder, "shape.json")),
    );
    for (const [index, finding] of critic.findings.entries()) {
      if (isShapeLockedFinding(finding?.field, lockedPaths)) {
        validation.errors.push(
          makeCliIssue(
            "CRITIC_SHAPE_LOCKED",
            `/findings/${index}/field`,
            `The shape-mode critic cannot assess "${finding.field}".`,
          ),
        );
      }
    }
  }
  const criticFolder = join(folder, "critic");
  await mkdir(criticFolder, { recursive: true });
  const attemptsPath = join(criticFolder, `${name}.attempts.json`);
  let attempts = 0;
  try {
    attempts = (await readJson(attemptsPath)).attempts ?? 0;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (validation.errors.length) {
    attempts += 1;
    await writeJson(attemptsPath, { attempts, retry: attempts < 2 });
    if (attempts >= 2) result.status = "stopped";
    await writeJson(join(folder, "result.json"), result);
    await workspaceLog(
      folder,
      `${name}: critic response invalid (${validation.errors
        .map(({ code, path }) => `${code} ${path}`)
        .join(
          "; ",
        )}); ${attempts < 2 ? "retry allowed" : "retry limit reached"}.`,
    );
    return {
      ok: false,
      retry: attempts < 2,
      errors: validation.errors,
      result,
    };
  }
  await writeJson(attemptsPath, { attempts: 0, retry: false });
  await writeJson(join(criticFolder, `${name}.json`), critic);
  result.critic_last = { version, ...critic };
  const isGoodEnough =
    critic.verdict === "good_enough" &&
    !critic.findings.some(({ severity }) =>
      ["high", "medium"].includes(severity),
    );
  if (isGoodEnough || result.iterations >= maxIterations) {
    result.status = "ready_for_review";
  }
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `${name}: critic saved ${critic.findings.length} finding(s); verdict ${critic.verdict}.${isGoodEnough ? " Iterations stopped: good enough." : ""}`,
  );
  return { ok: true, version, critic, result };
}

async function gap(folder, values, result, taskRoot) {
  const { field, observed, workaround, impact, task: taskId } = values;
  if (
    ![field, observed, workaround].every((value) => value?.trim()) ||
    !["high", "medium", "low"].includes(impact)
  ) {
    throw argumentError(
      "Provide --field, --observed, --workaround and --impact high|medium|low.",
    );
  }
  let task;
  if (taskId !== undefined) {
    if (!TASK_ID_PATTERN.test(taskId)) {
      throw argumentError("--task must be a valid task ID.");
    }
    task = tasksById(taskRoot).get(taskId);
    if (!task) {
      throw new CliError("TASK_NOT_FOUND", `Task ${taskId} does not exist.`);
    }
  }
  result.schema_gaps.push({
    field,
    observed,
    workaround,
    impact,
    ...(taskId && { task: taskId }),
  });
  if (impact === "high") result.status = "waiting_decision";
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `Schema gap (${impact}): ${field} — ${observed}. Workaround: ${workaround}.${impact === "high" ? " Stopped." : ""}`,
  );
  return { ok: true, result };
}

async function gapDecide(folder, values, result, taskRoot) {
  const pending = result.schema_gaps.filter(
    ({ field, impact, decision, resolved }) =>
      field === values.field && impact === "high" && !decision && !resolved,
  );
  if (!values.field?.trim() || pending.length === 0) {
    throw new CliError(
      "SCHEMA_GAP_NOT_PENDING",
      `No undecided high-impact schema gap for field "${values.field ?? ""}".`,
    );
  }

  if (values["wait-for"]) {
    const task = tasksById(taskRoot).get(values["wait-for"]);
    if (!task) {
      throw new CliError(
        "TASK_NOT_FOUND",
        `Task ${values["wait-for"]} does not exist.`,
      );
    }
    if (["done", "cancelled"].includes(task.status)) {
      throw new CliError(
        "TASK_NOT_OPEN",
        `Task ${values["wait-for"]} is already ${task.status}.`,
      );
    }
    for (const gap of pending) {
      gap.task = task.id;
      gap.decision = {
        kind: "wait_for",
        task_id: task.id,
        decided_by: "human",
        version: result.final_version,
      };
    }
  } else {
    for (const gap of pending) {
      gap.impact = "medium";
      gap.decision = {
        kind: "workaround",
        decided_by: "human",
        version: result.final_version,
      };
    }
  }

  const waitingForTask = result.schema_gaps.some(
    ({ decision, resolved }) => decision?.kind === "wait_for" && !resolved,
  );
  result.status = waitingForTask
    ? "waiting_schema"
    : unresolvedHighGaps(result).length
      ? "waiting_decision"
      : result.final_version
        ? "ready_for_review"
        : "stopped";
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    values["wait-for"]
      ? `Human decision: wait for task ${values["wait-for"]} for ${values.field}.`
      : `Human decision: accept workaround for ${values.field}; impact lowered to medium.`,
  );
  return { ok: true, result };
}

async function evaluate(workspace, ids) {
  if (!ids.length) {
    ids = (await readdir(workspace, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isWorkspaceId(entry.name))
      .map((entry) => entry.name)
      .sort();
  }
  const runs = await Promise.all(
    [...new Set(ids)].map(async (id) => {
      const result = await readJson(join(workspace, id, "result.json"));
      return {
        id,
        status: result.status,
        iterations: result.iterations,
        final_version: result.final_version,
        models: result.models ?? { builder: null, critic: null },
      };
    }),
  );
  return { ok: true, runs };
}

const rejectionPath = (folder) => join(folder, "rejection.json");
const readRejection = (folder) => loadReport(rejectionPath(folder));

async function localImage(directory, path) {
  try {
    if (!(await stat(path)).isFile())
      throw new Error(`Not an image file: ${path}`);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  return relative(directory, path).split(sep).map(encodeURIComponent).join("/");
}

async function gallery(workspace, ids) {
  const directory = join(dirname(workspace), "gallery");
  if (!ids.length) {
    ids = (await readdir(workspace, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isWorkspaceId(entry.name))
      .map((entry) => entry.name)
      .sort();
  }
  ids = [...new Set(ids)];
  const cards = await Promise.all(
    ids.map(async (id) => {
      const folder = join(workspace, id);
      const result = await readJson(join(folder, "result.json"));
      const manifest = await readJson(join(folder, "input", "source.json"));
      const bundle = await loadReport(join(folder, "input", "bundle.json"));
      const notesHints =
        bundle && (await loadReport(join(folder, "notes-hints.json")));
      const shape =
        manifest.shape && (await loadReport(join(folder, "shape.json")));
      const file = manifest.images?.[0]?.file;
      if (
        !(file === undefined && bundle) &&
        (typeof file !== "string" ||
          !file ||
          file === "." ||
          file === ".." ||
          /[/\\:]/.test(file))
      ) {
        throw new CliError(
          "INVALID_REFERENCE",
          `Invalid primary reference filename for ${id}.`,
        );
      }
      const original = file
        ? await localImage(directory, join(folder, "input", file))
        : null;
      const rejection = (await readRejection(folder))?.remark;
      const version = result.final_version;
      if (version === null)
        return {
          id,
          result,
          original,
          renders: {},
          rejection,
          bundle,
          notesHints,
          shape,
        };
      if (!Number.isSafeInteger(version) || version < 1) {
        throw new CliError(
          "INVALID_VERSION",
          `Invalid final version for ${id}.`,
        );
      }
      const name = `v${version}`;
      const rendersFolder = join(folder, "renders", name);
      const visual = await currentVisual(folder, version);
      const visualRenders =
        visual &&
        Object.fromEntries(
          await Promise.all(
            visualViews.map(async (view) => [
              view,
              await localImage(
                directory,
                join(visual.directory, `${view}.png`),
              ),
            ]),
          ),
        );
      const [description, camera, currentCritic, validator, renders] =
        await Promise.all([
          readJson(join(folder, `desc_${name}.json`)),
          loadReport(join(rendersFolder, "camera.json")),
          loadReport(join(folder, "critic", `${name}.json`)),
          loadReport(join(folder, "validate", `${name}.json`)),
          Promise.all(
            ["ref", "night", "n", "e", "s", "w", "lod1", "lod2", "far"].map(
              async (view) => [
                view,
                await localImage(directory, join(rendersFolder, `${view}.png`)),
              ],
            ),
          ),
        ]);
      return {
        id,
        result,
        original,
        description,
        camera,
        validator,
        rejection,
        bundle,
        notesHints,
        shape,
        visualRenders,
        critic: currentCritic
          ? { ...currentCritic, version }
          : result.critic_last,
        renders: Object.fromEntries(renders),
      };
    }),
  );
  const path = join(directory, "index.html");
  await mkdir(directory, { recursive: true });
  await writeFile(path, galleryHtml(cards));
  return { ok: true, path, ids };
}

function descriptionDiff(before, after, path = "") {
  if (isDeepStrictEqual(before, after)) return [];
  if (
    Array.isArray(before) &&
    Array.isArray(after) &&
    before.length === after.length
  ) {
    return before.flatMap((item, index) =>
      descriptionDiff(item, after[index], `${path}/${index}`),
    );
  }
  if (isRecord(before) && isRecord(after)) {
    return [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].flatMap((key) =>
      descriptionDiff(
        Object.hasOwn(before, key) ? before[key] : undefined,
        Object.hasOwn(after, key) ? after[key] : undefined,
        `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`,
      ),
    );
  }
  return [
    `    @@ ${JSON.stringify(path)} @@`,
    ...(before === undefined ? [] : [`    - ${JSON.stringify(before)}`]),
    ...(after === undefined ? [] : [`    + ${JSON.stringify(after)}`]),
  ];
}

async function archiveReferenceBundle(input, archivedInput) {
  const bundle = await loadReport(join(input, "bundle.json"));
  if (!bundle) return;
  for (const record of bundle.files) {
    const { file, size, sha256 } = record;
    if (
      !bundleFiles.includes(file) ||
      (file === "visual.glb" &&
        size > GAME_CONSTANTS.building.bundleVisualArchiveMaxBytes)
    ) {
      continue;
    }
    const bytes = await readFile(join(input, "bundle", file));
    if (bytes.length !== size || digest(bytes) !== sha256) {
      throw new CliError("REFERENCE_CHANGED", `Bundle file changed: ${file}.`);
    }
    const existing = (await readdir(archivedInput)).find(
      (name) => name.toLowerCase() === file,
    );
    if (
      existing &&
      digest(await readFile(join(archivedInput, existing))) === sha256
    ) {
      record.archived_file = existing;
    } else if (existing) {
      const subfolder = join(archivedInput, "bundle");
      await mkdir(subfolder, { recursive: true });
      await writeFile(join(subfolder, file), bytes);
      record.archived_file = `bundle/${file}`;
    } else {
      await writeFile(join(archivedInput, file), bytes);
      record.archived_file = file;
    }
  }
  await writeJson(join(archivedInput, "bundle.json"), bundle);
}

async function accept(folder, id, result, assets, examples) {
  const version = result.final_version;
  if (
    result.status !== "ready_for_review" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    result.schema_gaps.some(({ impact, resolved }) => impact === "high" && !resolved)
  ) {
    throw new CliError(
      "REVIEW_STATE",
      "Only a ready_for_review version without blocking gaps can be accepted.",
    );
  }
  const name = `v${version}`;
  const report = await readJson(join(folder, "validate", `${name}.json`));
  if (report.errors.length) {
    throw new CliError(
      "ASSET_VALIDATION_FAILED",
      "Resolve the current version's validation errors before approval.",
      report.errors,
    );
  }
  const build = join(folder, "build", name);
  const published = join(assets, id);
  const catalog = join(assets, "catalog.json");
  const text = await readFile(join(folder, `desc_${name}.json`), "utf8");
  const description = JSON.parse(text);
  const before = await readJson(join(build, "description.json"));
  if (description.id !== before.id) {
    throw new CliError(
      "REVIEW_IDENTITY_CHANGED",
      "Approval edits must preserve the building id.",
    );
  }
  if (
    existsSync(published) ||
    (await catalogList(catalog)).some((entry) => entry.id === description.id)
  ) {
    throw new CliError(
      "ASSET_EXISTS",
      `An approved asset already exists for ${id} or ${description.id}.`,
    );
  }
  const assetMetadata = await loadReport(join(build, "asset.json"));
  if (!assetMetadata) {
    throw new CliError(
      "ASSET_METADATA_MISSING",
      `Add current asset.json metadata to build/${name} before approval.`,
    );
  }
  const edits = descriptionDiff(before, description);
  await mkdir(assets, { recursive: true });
  const staging = await mkdtemp(join(assets, ".review-"));
  try {
    const asset = join(staging, id);
    const output = join(asset, "build");
    await mkdir(output, { recursive: true });
    await writeFile(join(asset, "description.json"), text);
    const gameplayDraft = await readJson(join(folder, "gameplay.json"));
    const classification = description.class?.type;
    const approvedCategory =
      classification === "civic"
        ? "civic/education/school"
        : classification === "commercial"
          ? "commercial"
          : classification === "industrial"
            ? "industrial"
            : "residential";
    const approvedGameplay =
      gameplayDraft ??
      {
        schema: "building-gameplay/1",
        id: description.id,
        name: {
          en: id.replaceAll("_", " ").replace(/(^|[ -])([a-z])/g, (_, prefix, letter) => `${prefix}${letter.toUpperCase()}`),
        },
        status: "approved",
        category: approvedCategory,
        tags:
          classification === "civic"
            ? ["civic", "education"]
            : classification === "commercial"
              ? ["commercial"]
              : classification === "industrial"
                ? ["industrial"]
                : ["residential"],
      };
    approvedGameplay.id = description.id;
    approvedGameplay.status = "approved";
    if (!approvedGameplay.category) approvedGameplay.category = approvedCategory;
    await writeJson(
      join(asset, "gameplay.json"),
      orderGameplayKeys(approvedGameplay),
    );
    const input = join(folder, "input");
    const manifest = await readJson(join(input, "source.json"));
    const archivedInput = join(asset, "input");
    await mkdir(archivedInput);
    for (const { file, sha256 } of manifest.images) {
      if (file !== basename(file) || !/\.(png|jpe?g)$/i.test(file)) {
        throw argumentError(`Invalid reference filename: ${file}.`);
      }
      const bytes = await readFile(join(input, file));
      if (digest(bytes) !== sha256) {
        throw new CliError(
          "REFERENCE_CHANGED",
          `Reference hash changed: ${file}.`,
        );
      }
      await writeFile(join(archivedInput, file), bytes);
    }
    if (manifest.shape) {
      const bytes = await readFile(join(input, manifest.shape.file));
      if (digest(bytes) !== manifest.shape.sha256) {
        throw new CliError(
          "REFERENCE_CHANGED",
          `Shape sketch hash changed: ${manifest.shape.file}.`,
        );
      }
      await writeFile(join(archivedInput, manifest.shape.file), bytes);
    }
    await writeJson(join(archivedInput, "source.json"), manifest);
    await archiveReferenceBundle(input, archivedInput);
    const builtEvidence = await loadReport(join(build, "evidence.json"));
    const evidence =
      (await loadReport(join(folder, `evidence_${name}.json`))) ??
      builtEvidence ??
      (await loadReport(join(folder, "evidence.json")));
    if (evidence) await writeJson(join(asset, "evidence.json"), evidence);
    if (edits.length || !isDeepStrictEqual(evidence, builtEvidence)) {
      const { runCli } = await import("./cli.mjs");
      let diagnostics = "";
      const code = await runCli(
        ["build", join(asset, "description.json"), output],
        {
          stdout: { write() {} },
          stderr: {
            write: (line) => {
              diagnostics += line;
            },
          },
        },
      );
      if (code !== 0)
        throw new CliError("APPROVAL_BUILD_FAILED", diagnostics.trim());
      await rename(join(output, "asset.json"), join(asset, "asset.json"));
    } else {
      await writeJson(join(asset, "asset.json"), assetMetadata);
      await cp(build, output, {
        recursive: true,
        filter: (path) =>
          path === build ||
          !["asset.json", "description.json", "evidence.json"].includes(
            basename(path),
          ),
      });
    }
    const validation = await validateAsset(asset);
    if (!validation.ok) {
      throw new CliError(
        "ASSET_VALIDATION_FAILED",
        "Asset validation failed.",
        validation.errors,
      );
    }
    await rename(asset, published);
    let entry;
    try {
      entry = await catalogAdd(published, catalog);
    } catch (error) {
      await rename(published, asset);
      throw error;
    }
    if (edits.length) {
      await mkdir(examples, { recursive: true });
      await writeFile(
        join(examples, `${id}.md`),
        `# ${id} — правки при утверждении v${version}\n\n${edits.join("\n")}\n`,
      );
    }
    result.status = "accepted";
    result.validator = { ...validation, asset: published };
    result.skipped = result.skipped.filter(
      ({ step }) =>
        !["asset_validate", "gallery", "catalog_add"].includes(step),
    );
    await writeJson(join(folder, "result.json"), result);
    await workspaceLog(
      folder,
      `${name}: accepted${edits.length ? " with human edits" : ""}.`,
    );
    return { ok: true, asset: published, entry, result };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function reject(folder, remark, result) {
  if (
    !["ready_for_review", "stopped", "rejected"].includes(result.status) ||
    !result.final_version
  ) {
    throw new CliError(
      "REVIEW_STATE",
      "Only an unapproved rendered version can be rejected.",
    );
  }
  const rejection = { version: result.final_version, remark: remark.trim() };
  await writeJson(rejectionPath(folder), rejection);
  result.status = "rejected";
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `v${rejection.version}: rejected; see rejection.json.`,
  );
  return { ok: true, rejection, result };
}

/** Regenerates the game copies and tools-panel thumbnails of approved buildings. */
async function publishGameAssets() {
  await promisify(execFile)(
    process.execPath,
    [join(root, "tools", "render-headless", "game-assets.mjs")],
    { cwd: root, maxBuffer: 16 * 1024 * 1024 },
  );
}

export async function runReconstructionCli(
  args,
  io,
  {
    workspace = join(root, "workspace", "buildings"),
    taskRoot = root,
    render = renderBuilding,
    renderSheet = renderCameraSheetBuilding,
    renderPreset = renderCameraPresetBuilding,
    assets = join(root, "assets", "buildings"),
    publishGame = assets === join(root, "assets", "buildings")
      ? publishGameAssets
      : undefined,
    examples = join(
      root,
      ".claude",
      "skills",
      "building-from-reference",
      "examples",
    ),
    bakeFacades: bakeFacadesImpl = bakeFacadeBundle,
  } = {},
) {
  try {
    const { action, id, presetNumber, values } = parseCommand(args);
    if (action === "eval") {
      io.stdout.write(
        `${JSON.stringify(await evaluate(workspace, values.ids), null, 2)}\n`,
      );
      return 0;
    }
    if (action === "gallery") {
      io.stdout.write(
        `${JSON.stringify(await gallery(workspace, values.ids), null, 2)}\n`,
      );
      return 0;
    }
    const folder = join(workspace, id);
    let response;
    if (action === "init") {
      response = await init(folder, values);
    } else {
      const lockPath = join(folder, ".lock");
      const lock = await open(lockPath, "wx");
      try {
        const result = await readJson(join(folder, "result.json"));
        if (
          result.status === "accepted" &&
          [
            "step",
            "shape",
            "bundle",
            "gap",
            "gap-decide",
            "camera-select",
            "critic-save",
          ].includes(action)
        ) {
          throw new CliError(
            "REVIEW_STATE",
            "An accepted reconstruction cannot be changed.",
          );
        }
        if (action === "step") {
          response = await step(
            folder,
            values,
            result,
            render,
            taskRoot,
            bakeFacadesImpl,
          );
        } else if (action === "shape") {
          response = await attachShape(folder, values);
        } else if (action === "bundle") {
          response = await attachBundle(folder, values, result);
        } else if (action === "gap") {
          response = await gap(folder, values, result, taskRoot);
        } else if (action === "gap-decide") {
          response = await gapDecide(folder, values, result, taskRoot);
        } else if (action === "camera-sheet") {
          response = await cameraSheet(folder, result, renderSheet);
        } else if (action === "camera-select") {
          response = await selectCamera(
            folder,
            presetNumber,
            result,
            renderPreset,
          );
        } else if (action === "critic-input") {
          response = await criticInput(folder, result);
        } else if (action === "critic-save") {
          response = await criticSave(folder, values, result);
        } else if (action === "accept") {
          response = await accept(folder, id, result, assets, examples);
          if (response.ok && publishGame) {
            try {
              await publishGame();
              response.game_assets = { ok: true };
            } catch (error) {
              response.game_assets = {
                ok: false,
                message: `Run pnpm building:game-assets: ${error.message}`,
              };
            }
          }
        } else if (action === "reject") {
          response = await reject(folder, values.remark, result);
        }
      } finally {
        await lock.close();
        await unlink(lockPath);
      }
    }
    io.stdout.write(`${JSON.stringify({ id, ...response }, null, 2)}\n`);
    return response.ok ? 0 : 1;
  } catch (error) {
    const code =
      error instanceof CliError
        ? error.code
        : error.code?.startsWith("ERR_PARSE_ARGS")
          ? "ARGUMENT_ERROR"
          : (error.code ?? "RECONSTRUCTION_ERROR");
    io.stdout.write(
      `${JSON.stringify({ ok: false, errors: [{ code, message: error.message }], issues: error.issues }, null, 2)}\n`,
    );
    return code === "ARGUMENT_ERROR" ? 2 : 1;
  }
}
