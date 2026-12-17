import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import { parseReferenceNotes } from "../building-description/reference-notes.mjs";
import { getCameraPreset } from "../render-headless/camera-presets.mjs";
import { readReferenceModel } from "../render-headless/reference-model.mjs";

const exec = promisify(execFile);
const { building, grid } = GAME_CONSTANTS;
const script = join(import.meta.dirname, "scripts", "main.py");
const prefix = "VGDEV_BLENDER_RESULT ";
const materialRoles = [
  "wall_main",
  "wall_accent",
  "glass",
  "frame",
  "plinth",
  "roof",
  "parapet",
  "canopy",
  "door",
  "roof_unit",
];
const issue = (code, message) => ({ code, message });

class BlenderError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.code = code;
  }
}

async function invoke(command, parameters = {}) {
  const executable = process.env.BLENDER_PATH || "blender";
  let stdout;
  try {
    ({ stdout } = await exec(
      executable,
      [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        "1",
        "--python",
        script,
        "--",
        command,
        JSON.stringify(parameters),
      ],
      {
        shell: false,
        windowsHide: true,
        timeout: building.blenderTimeoutMs,
        killSignal: "SIGKILL",
      },
    ));
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new BlenderError(
        "BLENDER_NOT_FOUND",
        "Blender was not found. Set BLENDER_PATH to blender.exe or add blender to PATH, then run pnpm blender doctor.",
        error,
      );
    }
    if (error.killed) {
      throw new BlenderError(
        "BLENDER_TIMEOUT",
        `Blender exceeded ${building.blenderTimeoutMs} ms.`,
        error,
      );
    }
    throw new BlenderError(
      "BLENDER_FAILED",
      (error.stderr?.trim() || error.stdout?.trim() || error.message).slice(
        -4096,
      ),
      error,
    );
  }
  const responses = stdout
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(prefix));
  if (responses.length !== 1) {
    throw new BlenderError(
      "BLENDER_OUTPUT",
      "Expected one JSON report from Blender.",
    );
  }
  try {
    return JSON.parse(responses[0].slice(prefix.length));
  } catch (error) {
    throw new BlenderError(
      "BLENDER_OUTPUT",
      "Blender returned invalid JSON.",
      error,
    );
  }
}

async function bundleFile(directory, name) {
  const file = join(directory, name);
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!info.isFile() || info.size > building.bundleMaxBytes) {
    throw new BlenderError(
      "MODEL_INPUT",
      `${name} is not a file within the bundle size limit.`,
    );
  }
  return file;
}

export async function checkBundle(directory, { exportsOnly = false } = {}) {
  const root = resolve(directory);
  if (!(await stat(root)).isDirectory()) {
    throw new BlenderError(
      "MODEL_INPUT",
      "Provide a directory containing the reference bundle.",
    );
  }
  const [obj, visual, notesPath, blend] = await Promise.all([
    bundleFile(root, "shape.obj"),
    bundleFile(root, "visual.glb"),
    bundleFile(root, "notes.json"),
    exportsOnly ? null : bundleFile(root, "building_ref.blend"),
  ]);
  const issues = [];
  const notesWarnings = [];
  const notes =
    notesPath && parseReferenceNotes(await readFile(notesPath), notesWarnings);
  if (!notes?.footprint_tiles || !notes?.masses?.length) {
    issues.push(
      issue(
        "MODEL_NOTES",
        notesWarnings[0] ??
          "notes.json must declare footprint_tiles and masses.",
      ),
    );
  }
  if (notes?.masses?.length > building.shapeSketchMaxMasses) {
    issues.push(
      issue(
        "MODEL_MASS_COUNT",
        `At most ${building.shapeSketchMaxMasses} masses are allowed.`,
      ),
    );
  }
  const declaredRoles = notes?.materials?.map(({ role }) => role) ?? [];
  if (declaredRoles.some((role) => !materialRoles.includes(role))) {
    issues.push(
      issue(
        "MODEL_MATERIAL_ROLE",
        "notes.json declares unrecognized material roles.",
      ),
    );
  }
  if (!obj) issues.push(issue("MODEL_SHAPE_MISSING", "shape.obj is missing."));
  let glb = visual;
  if (visual) {
    try {
      await readReferenceModel(visual);
    } catch (error) {
      issues.push(issue("MODEL_GLB", error.message));
      glb = null;
    }
  } else {
    issues.push(issue("MODEL_GLB_MISSING", "visual.glb is missing."));
  }
  const result = await invoke("check", {
    obj,
    glb,
    blend,
    footprint: notes?.footprint_tiles,
    masses: notes?.masses
      ?.slice(0, building.shapeSketchMaxMasses)
      .map(({ bbox_m, floors, roof: { type, pitch, ridge, slope_down } }) => ({
        bbox_m,
        floors,
        roof: { type, pitch, ridge, slope_down },
      })),
    detailsExpected: Boolean(notes?.details?.length),
    roles: declaredRoles.filter((role) => materialRoles.includes(role)),
    checkRoleNotes: Boolean(notes),
    rules: {
      step: grid.metersPerPixel,
      tile: grid.metersPerTile,
      floor: building.defaultFloorHeightMeters,
      minSide: building.minMassSidePixels * grid.metersPerPixel,
      maxTiles: building.maxFootprintTiles,
      maxTriangles: building.referenceModelMaxTriangles,
      epsilon: building.blenderEpsilonMeters,
      materialRoles,
      pitches: building.shapeRoofPitchRatios,
    },
  });
  return {
    ...result,
    ok: result.ok && issues.length === 0,
    issues: [...issues, ...result.issues],
  };
}

export function blenderFailure(error) {
  return {
    ok: false,
    issues: [issue(error.code ?? "BLENDER_FAILED", error.message)],
  };
}

export async function adaptGeometry(directory, description, palette) {
  const checked = await checkBundle(directory);
  if (!checked.ok) {
    const first = checked.issues[0];
    throw new BlenderError(
      first.code,
      checked.issues.map(({ message }) => message).join("; "),
    );
  }
  const notes = parseReferenceNotes(
    await readFile(join(directory, "notes.json")),
  );
  if (
    notes.footprint_tiles.some(
      (size, axis) => size !== description.footprint_tiles[axis],
    )
  ) {
    throw new BlenderError(
      "MODEL_FOOTPRINT",
      "Description footprint must match the model bundle.",
    );
  }
  const meters = grid.metersPerPixel;
  const origin = checked.files["visual.glb"].shapeBoundsMeters[0]
    .slice(0, 2)
    .map((low, axis) =>
      Math.round(
        (low - Math.min(...notes.masses.map(({ bbox_m }) => bbox_m[axis]))) /
          meters,
      ),
    );
  const directoryForBake = await mkdtemp(join(tmpdir(), "vgdev-adapt-"));
  try {
    const extracted = await invoke("adapt", {
      input: join(directory, "visual.glb"),
      out: directoryForBake,
      step: meters,
      snapTolerance: building.blenderSnapToleranceMeters,
    });
    if (!extracted.ok) {
      const { code, message } = extracted.issues[0];
      throw new BlenderError(code, message);
    }
    const { bakeModel } = await import("./adapt.mjs");
    const baked = await bakeModel(directoryForBake, origin, palette);
    const roofMaterial = "x_model_roof";
    const wallMaterial = "x_model_wall";
    const masses = notes.masses.map(({ name, bbox_m, floors, roof }) => ({
      id: name,
      rect_px: bbox_m.map((size) => Math.round(size / meters)),
      floors,
      floor_height_px: building.defaultFloorHeightPixels,
      roof: {
        type: roof.type,
        material: roofMaterial,
        pitch: { "1:4": "low", "1:2": "medium", "1:1": "steep" }[roof.pitch],
        ridge_axis: { x: "x", y: "z" }[roof.ridge],
        slope_dir: roof.slope_down,
      },
    }));
    return {
      ...baked,
      notes,
      description: {
        ...description,
        masses,
        details: [],
        facades: Object.fromEntries(
          ["n", "e", "s", "w"].map((side) => [
            side,
            { material: wallMaterial },
          ]),
        ),
        colors: {
          ...description.colors,
          [roofMaterial]: { palette: baked.colors.roof },
          [wallMaterial]: { palette: baked.colors.wall },
        },
      },
    };
  } finally {
    await rm(directoryForBake, { recursive: true, force: true });
  }
}

async function adaptAsset(directory, destination) {
  const checked = await checkBundle(directory);
  if (!checked.ok) return checked;
  const notes = parseReferenceNotes(
    await readFile(join(directory, "notes.json")),
  );
  const input = join(destination, "input");
  await mkdir(input, { recursive: true });
  for (const file of ["notes.json", "shape.obj", "visual.glb"])
    await copyFile(join(directory, file), join(input, file));
  const description = join(destination, "description.json");
  const id = basename(directory)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_");
  await writeFile(
    description,
    `${JSON.stringify(
      {
        schema: "building-description/1",
        id: `local:building/${id}`,
        class: {
          type: "building",
          subtype: "other",
          era: "unknown",
          region_style: "unknown",
        },
        footprint_tiles: notes.footprint_tiles,
        geometry: { source: "model", model: "input/visual.glb" },
        colors: {},
        sockets: [],
        confidence: {},
      },
      null,
      2,
    )}\n`,
  );
  try {
    await exec(
      process.execPath,
      [
        join(import.meta.dirname, "..", "building-description", "cli.mjs"),
        "build",
        description,
        destination,
      ],
      { windowsHide: true },
    );
  } catch (error) {
    throw new BlenderError(
      "MODEL_BUILD",
      error.stderr?.trim() || error.message,
      error,
    );
  }
  const { validateAsset } = await import("../asset-validator/validate.mjs");
  const validation = await validateAsset(destination);
  return {
    ok: validation.ok,
    asset: destination,
    issues: validation.errors,
    lods: validation.lods,
  };
}

async function main(args) {
  const [command, ...tail] = args;
  const usage =
    "Usage: pnpm blender doctor | check <bundle-dir> | adapt <bundle-dir> --out <dir> | views <glb|blend> --out <dir> [--preset <n>]";
  if (command === "doctor" && tail.length === 0) {
    return invoke(command, {
      pixels: building.blenderDoctorPixels,
      background: building.blenderBackground,
      padding: building.blenderViewPadding,
    });
  }
  if (command === "check" && tail.length === 1 && !tail[0].startsWith("--")) {
    return checkBundle(tail[0]);
  }
  if (command === "adapt") {
    const { values, positionals } = parseArgs({
      args: tail,
      options: { out: { type: "string" } },
      allowPositionals: true,
    });
    if (positionals.length !== 1 || !values.out?.trim())
      throw new BlenderError("ARGUMENT_ERROR", usage);
    return adaptAsset(resolve(positionals[0]), resolve(values.out));
  }
  if (command === "views") {
    const { values, positionals } = parseArgs({
      args: tail,
      options: { out: { type: "string" }, preset: { type: "string" } },
      allowPositionals: true,
    });
    const [file] = positionals;
    if (
      positionals.length !== 1 ||
      !values.out?.trim() ||
      ![".blend", ".glb"].includes(extname(file).toLowerCase())
    ) {
      throw new BlenderError("ARGUMENT_ERROR", usage);
    }
    const preset = getCameraPreset(
      Number(values.preset ?? building.blenderDefaultPreset),
    );
    if (!preset)
      throw new BlenderError(
        "ARGUMENT_ERROR",
        "Select an existing building camera preset.",
      );
    const input = resolve(file);
    if (extname(input).toLowerCase() === ".glb")
      await readReferenceModel(input);
    return invoke(command, {
      input,
      out: resolve(values.out),
      preset,
      pixels: building.blenderViewPixels,
      background: building.blenderBackground,
      padding: building.blenderViewPadding,
    });
  }
  throw new BlenderError("ARGUMENT_ERROR", usage);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = await main(process.argv.slice(2)).catch(blenderFailure);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
