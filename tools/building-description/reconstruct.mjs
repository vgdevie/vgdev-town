import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { PNG } from "pngjs";
import {
  decodeImage,
  makeCliIssue,
  validateBuildingDescription,
  validateBuildingSource,
} from "./validate.mjs";
import { validateAsset } from "../asset-validator/validate.mjs";
import { nearestPaletteIndex } from "../../packages/shared/color.ts";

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
  ["critic", "C-22"],
  ["silhouette_iou", "Not in MVP"],
  ["asset_validate", "C-25"],
  ["catalog_search", "Not in MVP"],
  ["gallery", "C-24"],
  ["catalog_add", "Only after human approval; C-25"],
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

function parseCommand(args) {
  const [command, subcommand, ...tail] = args;
  const action = command === "gap" ? "gap" : subcommand;
  const stringOption = { type: "string" };
  const options = {
    init: {
      image: { type: "string", multiple: true },
      source: stringOption,
      hint: stringOption,
    },
    step: { desc: stringOption, bbox: stringOption },
    gap: {
      field: stringOption,
      observed: stringOption,
      workaround: stringOption,
      impact: stringOption,
    },
  };
  if (
    !Object.hasOwn(options, action) ||
    (command === "reconstruct" && action === "gap")
  ) {
    throw argumentError("Expected reconstruct init, reconstruct step or gap.");
  }
  const { values, positionals, tokens } = parseArgs({
    args: command === "gap" ? args.slice(1) : tail,
    options: { ...options[action], json: { type: "boolean" } },
    allowPositionals: true,
    tokens: true,
  });
  const [id] = positionals;
  if (
    positionals.length !== 1 ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(id) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id)
  )
    throw argumentError(
      "Expected one workspace id using lowercase letters, digits, _ or -.",
    );
  const singleOptions = tokens.filter(
    (token) => token.kind === "option" && token.name !== "image",
  );
  if (
    new Set(singleOptions.map(({ name }) => name)).size !== singleOptions.length
  ) {
    throw argumentError("Options may only appear once except --image.");
  }
  return { action, id, values };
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
  if (paths.length < 1 || paths.length > 3)
    throw argumentError("Provide 1 to 3 --image arguments.");
  const sourceValue = values.source ?? join(dirname(paths[0]), "source.json");
  const source = ["own_photo", "own_drawing"].includes(sourceValue)
    ? { type: sourceValue, rights: "owned" }
    : await objectOption(sourceValue, "--source");
  const sourceIssues = validateBuildingSource(source);
  if (sourceIssues.length)
    throw new CliError(
      "INVALID_SOURCE",
      "Invalid source or rights.",
      sourceIssues,
    );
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

  await mkdir(dirname(folder), { recursive: true });
  await mkdir(folder);
  const input = join(folder, "input");
  await mkdir(input);
  for (const { file, bytes } of images)
    await writeFile(join(input, file), bytes);
  const manifest = {
    images: images.map(({ file, sha256 }) => ({ file, sha256 })),
    source,
    hints,
    bbox: {},
  };
  await writeJson(join(input, "source.json"), manifest);
  if (source.type === "game_screenshot_reference") {
    await writeJson(join(folder, "asset.json"), { release_blocked: true });
  }
  const result = {
    status: "stopped",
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
    critic_last: null,
    validator: null,
    timings: [],
    model_calls: [],
  };
  await writeJson(join(folder, "result.json"), result);
  await writeFile(join(folder, "log.md"), "# Reconstruction log\n\n");
  await workspaceLog(
    folder,
    `Initialized with ${images.length} reference(s); waiting for a description.`,
  );
  for (const { step, reason } of result.skipped) {
    await workspaceLog(folder, `Skipped ${step}: ${reason}.`);
  }
  return { ok: true, source: manifest, result };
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

async function logColorSamples(folder, name, result) {
  let evidence;
  try {
    evidence = await readJson(join(folder, `evidence_${name}.json`));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    try {
      evidence = await readJson(join(folder, "evidence.json"));
    } catch (fallbackError) {
      if (fallbackError.code !== "ENOENT") throw fallbackError;
      return;
    }
  }
  const palette = PNG.sync.read(
    await readFile(join(root, "assets", "palette", "core.png")),
  ).data;
  const paletteGapThreshold = 10;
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
          workaround: "Use the nearest palette entry while palette expansion is reviewed",
          impact: "medium",
        });
        await workspaceLog(
          folder,
          `${name}: palette schema_gap candidate for ${sampleName}: DeltaE2000=${match.deltaE.toFixed(6)}.`,
        );
      }
    }
  }
  result.skipped = result.skipped.filter(({ step }) => step !== "sample_colors");
}

async function step(folder, values, result, render) {
  if (!values.desc) throw argumentError("Provide --desc <description.json>.");
  if (result.schema_gaps.some(({ impact }) => impact === "high")) {
    throw new CliError(
      "SCHEMA_GAP",
      "Reconstruction is stopped by a high-impact schema gap.",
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
  await updateBboxes(folder, manifest, values.bbox);
  const text = await readFile(values.desc, "utf8");
  await mkdir(dirname(reportPath), { recursive: true });

  const started = performance.now();
  let description;
  let validation;
  try {
    description = JSON.parse(text);
  } catch (error) {
    validation = {
      errors: [makeCliIssue("JSON_PARSE_ERROR", "", error.message)],
      warnings: [],
    };
  }
  if (!validation) {
    let evidence;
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
    if (
      !validation.errors.length &&
      !isDeepStrictEqual(description.source, manifest.source)
    ) {
      validation.errors.push(
        makeCliIssue(
          "INVALID_SOURCE",
          "/source",
          "Must match the source recorded at init.",
        ),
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
  const reference = manifest.images[0].file;
  const box = Object.hasOwn(manifest.bbox, reference)
    ? manifest.bbox[reference]
    : undefined;
  const proportionsSkipped = {
    step: "proportions",
    reason: `No bbox for primary reference (${reference})`,
  };
  result.skipped = box ? deferredSteps : [...deferredSteps, proportionsSkipped];
  await logColorSamples(folder, name, result);
  if (!box)
    await workspaceLog(
      folder,
      `Skipped ${name} proportions: ${proportionsSkipped.reason}.`,
    );
  try {
    const asset = join(folder, "build", name);
    const { buildMs, renderMs, silhouetteAspect } = await render(
      descPath,
      join(folder, "renders", name),
      asset,
      Boolean(box),
    );
    timing.build_ms = buildMs;
    timing.render_ms = renderMs;
    await writeFile(join(asset, "description.json"), text);
    const hasBuildArtifacts =
      existsSync(join(asset, "model.glb")) &&
      existsSync(join(asset, "albedo.png")) &&
      existsSync(join(asset, "emissive.png"));
    if (hasBuildArtifacts) {
      const assetValidation = await validateAsset(asset);
      report.errors.push(...assetValidation.errors);
      report.warnings.push(...assetValidation.warnings);
      result.validator = assetValidation;
      result.skipped = result.skipped.filter(
        ({ step }) => step !== "asset_validate",
      );
    }
    if (manifest.source.type === "game_screenshot_reference") {
      await writeJson(join(asset, "asset.json"), { release_blocked: true });
    }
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
    `${name}: built and rendered ref, n, e, s, w, top; ${report.proportions ? `proportions ${report.proportions.ok ? "passed" : "failed"}; ` : ""}${result.status}.`,
  );
  return {
    ok: !report.errors.length,
    version,
    ...report,
    retry: Boolean(report.errors.length && version < maxIterations),
    result,
  };
}

async function gap(folder, values, result) {
  const { field, observed, workaround, impact } = values;
  if (
    ![field, observed, workaround].every((value) => value?.trim()) ||
    !["high", "medium", "low"].includes(impact)
  ) {
    throw argumentError(
      "Provide --field, --observed, --workaround and --impact high|medium|low.",
    );
  }
  result.schema_gaps.push({ field, observed, workaround, impact });
  if (impact === "high") result.status = "stopped";
  await writeJson(join(folder, "result.json"), result);
  await workspaceLog(
    folder,
    `Schema gap (${impact}): ${field} — ${observed}. Workaround: ${workaround}.${impact === "high" ? " Stopped." : ""}`,
  );
  return { ok: true, result };
}

export async function runReconstructionCli(
  args,
  io,
  {
    workspace = join(root, "workspace", "buildings"),
    render = renderBuilding,
  } = {},
) {
  try {
    const { action, id, values } = parseCommand(args);
    const folder = join(workspace, id);
    let response;
    if (action === "init") {
      response = await init(folder, values);
    } else {
      const lockPath = join(folder, ".lock");
      const lock = await open(lockPath, "wx");
      try {
        const result = await readJson(join(folder, "result.json"));
        response =
          action === "step"
            ? await step(folder, values, result, render)
            : await gap(folder, values, result);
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
