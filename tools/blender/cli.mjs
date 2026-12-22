import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import {
  modelMassOutline,
  simplifyModelOutline,
} from "../../packages/building-gen/model-prism.ts";
import { nearestPaletteIndex } from "../../packages/shared/color.ts";
import {
  parseReferenceNotes,
  rgbOf,
} from "../building-description/reference-notes.mjs";
import { decodeImage } from "../building-description/validate.mjs";
import { encodeIndexedPng } from "../building-description/indexed-png.mjs";
import { getCameraPreset } from "../render-headless/camera-presets.mjs";
import { readReferenceModel } from "../render-headless/reference-model.mjs";
import { stylizePixel } from "./stylize.mjs";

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
  const declaredRoles = [...new Set(notes?.materials?.map(({ role }) => role))];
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
      .map(({ name, bbox_m, polygon_m, floors, roof: { type, pitch, ridge, slope_down } }) => ({
        name,
        bbox_m,
        polygon_m,
        floors,
        roof: { type, pitch, ridge, slope_down },
      })),
    detailsExpected: Boolean(notes?.details?.length),
    roles: declaredRoles.filter((role) => materialRoles.includes(role)),
    rules: {
      step: grid.metersPerPixel,
      tile: grid.metersPerTile,
      floor: building.defaultFloorHeightMeters,
      minSide: building.minMassSidePixels * grid.metersPerPixel,
      maxTiles: building.maxFootprintTiles,
      maxTriangles: building.referenceModelMaxTriangles,
      epsilon: building.blenderEpsilonMeters,
      snapTolerance: building.blenderSnapToleranceMeters,
      minWall: building.modelMinWallMeters,
      minWallAngleDeg: building.modelMinWallAngleDeg,
      maxPolygonVertices: building.modelMaxPolygonVertices,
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

const workspaceRoot = resolve(import.meta.dirname, "../../workspace/buildings");
const lastCharacters = (text) =>
  (text ?? "").trim().slice(-building.blenderRunLogTailCharacters);

// Agent scripts run only from workspace/buildings/<id>/blender/ and every run is journaled there.
export async function runScript(
  scriptPath,
  args = [],
  { workspace = workspaceRoot } = {},
) {
  const outside = () =>
    new BlenderError(
      "BLENDER_SCRIPT_LOCATION",
      "Agent scripts must be .py files inside workspace/buildings/<id>/blender/.",
    );
  let root;
  let script;
  try {
    root = await realpath(resolve(workspace));
    script = await realpath(resolve(scriptPath));
  } catch (error) {
    if (error.code === "ENOENT") throw outside();
    throw error;
  }
  const parts = relative(root, script).split(sep);
  if (
    parts.length < 3 ||
    isAbsolute(relative(root, script)) ||
    parts[0] === ".." ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(parts[0]) ||
    parts[1] !== "blender" ||
    extname(script).toLowerCase() !== ".py" ||
    !(await stat(script)).isFile()
  ) {
    throw outside();
  }
  const directory = join(root, parts[0], "blender");
  const executable = process.env.BLENDER_PATH || "blender";
  const started = performance.now();
  let exit = 0;
  let stdout = "";
  let stderr = "";
  let failure = null;
  try {
    ({ stdout, stderr } = await exec(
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
        ...args,
      ],
      {
        cwd: directory,
        shell: false,
        windowsHide: true,
        timeout: building.blenderTimeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: building.bundleMaxBytes,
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
    ({ stdout = "", stderr = "" } = error);
    exit = Number.isInteger(error.code) ? error.code : 1;
    failure = error.killed
      ? issue(
          "BLENDER_TIMEOUT",
          `Blender exceeded ${building.blenderTimeoutMs} ms.`,
        )
      : issue(
          "BLENDER_SCRIPT_FAILED",
          lastCharacters(stderr) || lastCharacters(stdout) || error.message,
        );
  }
  const entry = {
    at: new Date().toISOString(),
    script: relative(directory, script).split(sep).join("/"),
    sha256: createHash("sha256")
      .update(await readFile(script))
      .digest("hex"),
    args,
    exit,
    duration_ms: Math.round(performance.now() - started),
    stdout: lastCharacters(stdout),
    stderr: lastCharacters(stderr),
  };
  const journal = join(directory, "runs.jsonl");
  await appendFile(journal, `${JSON.stringify(entry)}\n`);
  return {
    ok: failure === null,
    ...entry,
    journal,
    issues: failure ? [failure] : [],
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
      `Description footprint ${description.footprint_tiles.join("×")} does not match the declared model footprint ${notes.footprint_tiles.join("×")}.`,
    );
  }
  const meters = grid.metersPerPixel;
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
    const glassColors = (notes.materials ?? [])
      .filter(({ role }) => role === "glass")
      .map(({ hex }) => rgbOf(hex));
    const outlines = notes.masses.map(modelMassOutline);
    const prisms = outlines.map((outline, index) => {
      try {
        return simplifyModelOutline(outline);
      } catch (error) {
        throw new BlenderError(
          "MODEL_LOD2_OUTLINE",
          `${notes.masses[index].name}: ${error.message}`,
          error,
        );
      }
    });
    const baked = await bakeModel(
      directoryForBake,
      palette,
      glassColors,
      outlines,
    );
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
      meshes: {
        ...baked.meshes,
        outlines,
        prisms: prisms.map((outline, index) => ({
          outline,
          height: baked.roofHeights[index],
        })),
      },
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

export async function bakeFacades(directory, massesFile, destination) {
  const root = resolve(directory);
  const checked = await checkBundle(root, { exportsOnly: true });
  if (!checked.ok) return checked;
  const shape = JSON.parse(await readFile(massesFile, "utf8"));
  if (
    !Array.isArray(shape.bounds_px) ||
    shape.bounds_px.length !== 4 ||
    !Array.isArray(shape.masses) ||
    shape.masses.length === 0
  ) {
    throw new BlenderError(
      "MODEL_INPUT",
      "Provide a shape.json containing bounds_px and masses.",
    );
  }
  const temporary = await mkdtemp(join(tmpdir(), "vgdev-bake-facades-"));
  try {
    const extracted = await invoke("bake_facades", {
      input: join(root, "visual.glb"),
      masses: resolve(massesFile),
      out: temporary,
      step: grid.metersPerPixel,
      background: building.blenderBackground,
    });
    if (!extracted.ok) return extracted;

    const paletteImage = await decodeImage(
      "core.png",
      await readFile(
        resolve(import.meta.dirname, "../../assets/palette/core.png"),
      ),
    );
    const palette = new Uint8Array(paletteImage.data);
    const quantize = (rgb) => nearestPaletteIndex(palette, rgb).index;
    const output = resolve(destination);
    const facadeDirectory = join(output, "facades");
    await mkdir(facadeDirectory, { recursive: true });
    let totalPixels = 0;
    const facades = [];
    for (const entry of extracted.facades) {
      const mass = shape.masses.find(({ id }) => id === entry.mass);
      if (!mass) {
        throw new BlenderError(
          "MODEL_INPUT",
          `Blender returned an unknown mass "${entry.mass}".`,
        );
      }
      const [, , width, depth] = mass.rect_px;
      const expectedWidth =
        entry.side === "n" || entry.side === "s" ? width : depth;
      const expectedHeight =
        (mass.ground_floor_height_px ?? mass.floor_height_px) +
        (mass.floors - 1) * mass.floor_height_px;
      if (
        entry.width_px !== expectedWidth ||
        entry.height_px !== expectedHeight
      ) {
        throw new BlenderError(
          "MODEL_FACADE_DIMENSIONS",
          `Baked ${entry.mass}:${entry.side} is ${entry.width_px}×${entry.height_px}; expected ${expectedWidth}×${expectedHeight}.`,
        );
      }
      const image = await decodeImage(
        entry.file,
        await readFile(entry.file),
      );
      if (!image) {
        throw new BlenderError(
          "MODEL_FACADE_IMAGE",
          `Blender returned an unsupported image for ${entry.mass}:${entry.side}.`,
        );
      }
      if (image.width !== expectedWidth || image.height !== expectedHeight) {
        throw new BlenderError(
          "MODEL_FACADE_DIMENSIONS",
          `Rendered ${entry.mass}:${entry.side} has an unexpected PNG size.`,
        );
      }
      totalPixels += image.width * image.height;
      if (totalPixels * 4 > building.bundleMaxBytes) {
        throw new BlenderError(
          "MODEL_ATLAS_BUDGET",
          "Baked facade textures exceed the image budget.",
        );
      }
      const counts = new Uint32Array(palette.length / 4);
      const sourceIndices = new Uint8Array(image.width * image.height);
      for (let index = 0; index < sourceIndices.length; index += 1) {
        const offset = index * 4;
        if (image.data[offset + 3] < 128) continue;
        const color = quantize([
          image.data[offset],
          image.data[offset + 1],
          image.data[offset + 2],
        ]);
        sourceIndices[index] = color;
        counts[color] += 1;
      }
      let background = 0;
      for (let index = 1; index < counts.length; index += 1) {
        if (counts[index] > counts[background]) background = index;
      }
      if (counts[background] === 0) {
        throw new BlenderError(
          "MODEL_FACADE_EMPTY",
          `Baked ${entry.mass}:${entry.side} has no visible pixels.`,
        );
      }
      const pixels = new Uint8Array(image.width * image.height);
      for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
          const index = y * image.width + x;
          const sourceOffset = index * 4;
          const color =
            image.data[sourceOffset + 3] < 128
              ? background
              : sourceIndices[index];
          pixels[index] = stylizePixel(color, x, y);
        }
      }
      const relativePath = `facades/${entry.mass}_${entry.side}.png`;
      await writeFile(
        join(output, relativePath),
        encodeIndexedPng(image.width, image.height, pixels, palette),
      );
      facades.push({
        mass: entry.mass,
        side: entry.side,
        file: relativePath,
        width_px: image.width,
        height_px: image.height,
      });
    }
    await writeFile(
      join(output, "facades.json"),
      `${JSON.stringify({ schema: "baked-facades/1", facades }, null, 2)}\n`,
    );
    return { ok: true, output, facades, issues: [] };
  } finally {
    await rm(temporary, { recursive: true, force: true });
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
    warnings: validation.warnings,
    lods: validation.lods,
  };
}

async function main(args) {
  const [command, ...tail] = args;
  const usage =
    "Usage: pnpm blender doctor | check <bundle-dir> | adapt <bundle-dir> --out <dir> | bake-facades <bundle-dir> --masses <shape.json> --out <dir> | views <glb|blend> --out <dir> [--preset <n>] | props [--blend] | run <workspace/buildings/<id>/blender/script.py> [-- args…]";
  if (command === "doctor" && tail.length === 0) {
    return invoke(command, {
      pixels: building.blenderDoctorPixels,
      background: building.blenderBackground,
      padding: building.blenderViewPadding,
    });
  }
  if (command === "run" && tail.length > 0 && !tail[0].startsWith("--")) {
    const [file, ...rest] = tail;
    return runScript(file, rest[0] === "--" ? rest.slice(1) : rest);
  }
  if (
    command === "props" &&
    (tail.length === 0 || (tail.length === 1 && tail[0] === "--blend"))
  ) {
    return invoke(command, {
      output: resolve(import.meta.dirname, "../../assets/props"),
      step: grid.metersPerPixel,
      blend: tail[0] === "--blend",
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
  if (command === "bake-facades") {
    const { values, positionals } = parseArgs({
      args: tail,
      options: {
        masses: { type: "string" },
        out: { type: "string" },
      },
      allowPositionals: true,
    });
    if (
      positionals.length !== 1 ||
      !values.masses?.trim() ||
      !values.out?.trim()
    ) {
      throw new BlenderError("ARGUMENT_ERROR", usage);
    }
    return bakeFacades(
      resolve(positionals[0]),
      resolve(values.masses),
      resolve(values.out),
    );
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
