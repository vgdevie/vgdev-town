import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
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

async function main(args) {
  const [command, ...tail] = args;
  const usage =
    "Usage: pnpm blender doctor | check <bundle-dir> | views <glb|blend> --out <dir> [--preset <n>]";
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
