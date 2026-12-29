#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import {
  BUILDING_LOD_BUDGETS,
  GAME_CONSTANTS,
} from "../../packages/shared/constants.ts";
import {
  buildFacadeAtlas,
  downsampleFacadeAtlas,
} from "../../packages/building-gen/facades.ts";
import { assetLotProps } from "../../packages/building-gen/lot.ts";
import {
  decodeIndexedPng,
  encodeGrayscalePng,
  encodeIndexedPng,
} from "./indexed-png.mjs";
import { loadFacadeLibrary } from "./facade-library.mjs";
import {
  BUILDING_VALIDATION_CODES,
  makeCliIssue,
  validateLod1MaterialBudget,
  validateBuildingDescription,
  withLotOnlyDefaults,
} from "./validate.mjs";

const usage = "Usage: building validate-description <file...|-> [--json]";

function parseArguments(args) {
  let json = false;
  const files = [];
  for (const argument of args) {
    if (argument === "--json") {
      if (json) throw new Error("--json may only be specified once");
      json = true;
    } else if (argument.startsWith("-") && argument !== "-") {
      throw new Error(`unknown option: ${argument}`);
    } else {
      files.push(argument);
    }
  }
  if (files.length === 0)
    throw new Error("at least one description file is required");
  if (files.filter((file) => file === "-").length > 1) {
    throw new Error("stdin may only be specified once");
  }
  return { files, json };
}

async function readInput(file) {
  if (file === "-") {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    return { text: input, assetDirectory: undefined };
  }
  const absolutePath = resolve(file);
  return {
    text: await readFile(absolutePath, "utf8"),
    assetDirectory: dirname(absolutePath),
  };
}

function printHuman(results) {
  for (const result of results) {
    console.log(`${result.file}: ${result.ok ? "valid" : "invalid"}`);
    for (const issue of result.errors) {
      console.error(
        `${result.file}${issue.path}: error [${issue.code}] ${issue.message}`,
      );
    }
    for (const warning of result.warnings) {
      console.warn(
        `${result.file}${warning.path}: warning [${warning.code}] ${warning.message}`,
      );
    }
  }
}

async function loadBakedFacades(description, assetDirectory, palette) {
  const expected = new Set(
    (description.masses ?? []).flatMap((mass) =>
      Object.entries(mass.facades ?? {})
        .filter(([, facade]) => facade.source === "baked")
        .map(([side]) => `${mass.id}:${side}`),
    ),
  );
  if (expected.size === 0) return undefined;

  const bakedDirectory = resolve(assetDirectory, "input", "baked-facades");
  const manifest = JSON.parse(
    await readFile(resolve(bakedDirectory, "facades.json"), "utf8"),
  );
  if (
    manifest.schema !== "baked-facades/1" ||
    !Array.isArray(manifest.facades)
  ) {
    throw new Error("Baked facade manifest has an unsupported schema.");
  }
  const images = {};
  for (const entry of manifest.facades) {
    const key = `${entry.mass}:${entry.side}`;
    if (!expected.has(key)) continue;
    if (Object.hasOwn(images, key)) {
      throw new Error(`Baked facade manifest repeats ${key}.`);
    }
    const imagePath = resolve(bakedDirectory, entry.file);
    if (!imagePath.startsWith(`${bakedDirectory}${sep}`)) {
      throw new Error(
        `Baked facade path escapes its output directory: ${key}.`,
      );
    }
    const image = decodeIndexedPng(await readFile(imagePath));
    if (
      image.width !== entry.width_px ||
      image.height !== entry.height_px ||
      image.palette.length !== (palette.length / 4) * 3
    ) {
      throw new Error(
        `Baked facade PNG dimensions disagree with its manifest: ${key}.`,
      );
    }
    if (image.pixels.some((index) => index >= palette.length / 4)) {
      throw new Error(
        `Baked facade PNG uses an invalid palette index: ${key}.`,
      );
    }
    images[key] = {
      width: image.width,
      height: image.height,
      pixels: image.pixels,
      emissive: new Uint8Array(image.pixels.length),
    };
  }
  const missing = [...expected].filter((key) => !Object.hasOwn(images, key));
  if (missing.length) {
    throw new Error(
      `Baked facade texture(s) missing: ${missing.join(", ")}. Run pnpm blender bake-facades for this bundle.`,
    );
  }
  return images;
}

export async function runCli(args, io = process) {
  if (args[0] === "colors") {
    const [id, ...tail] = args.slice(1);
    if (!id || /[^a-z0-9_-]/.test(id)) {
      io.stderr.write(
        "Usage: building colors <id> --region name:x,y,w,h [--region ...] [--json]\n",
      );
      return 2;
    }
    const regionValues = [];
    let json = false;
    for (let index = 0; index < tail.length; index += 1) {
      const argument = tail[index];
      if (argument === "--json") {
        if (json) {
          io.stderr.write(
            "[ARGUMENT_ERROR] --json may only be specified once\n",
          );
          return 2;
        }
        json = true;
      } else if (argument === "--region") {
        const value = tail[index + 1];
        if (!value) {
          io.stderr.write("[ARGUMENT_ERROR] Provide a value after --region\n");
          return 2;
        }
        regionValues.push(value);
        index += 1;
      } else {
        io.stderr.write(`[ARGUMENT_ERROR] Unknown option: ${argument}\n`);
        return 2;
      }
    }
    try {
      const { parseRegions, sampleReferenceColors } =
        await import("./color-sampling.mjs");
      const regions = parseRegions(regionValues);
      const workspaceRoot = resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../workspace/buildings",
      );
      const folder = resolve(workspaceRoot, id);
      const result = JSON.parse(
        await readFile(resolve(folder, "result.json"), "utf8"),
      );
      if (!result.final_version) {
        throw new Error("The reconstruction has no rendered version.");
      }
      const evidenceVersion = `v${result.final_version}`;
      const assetsRoot = resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../assets",
      );
      const sampled = await sampleReferenceColors({
        folder,
        regions,
        palettePath: resolve(assetsRoot, "palette/core.png"),
        evidenceVersion,
      });
      const descPath = resolve(folder, `desc_${evidenceVersion}.json`);
      const description = JSON.parse(await readFile(descPath, "utf8"));
      description.colors ??= {};
      for (const { name } of regions) {
        description.colors[name] = { sample: name };
      }
      await writeFile(descPath, `${JSON.stringify(description, null, 2)}\n`);

      const response = {
        ok: true,
        id,
        evidence: `${evidenceVersion}`,
        samples: sampled.samples.map((sample) => ({
          name: sample.name,
          rgb: sample.rgb,
          paletteIndex: sample.paletteIndex,
          deltaE2000: Number(sample.deltaE.toFixed(6)),
        })),
      };
      if (json) {
        io.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
      } else {
        io.stdout.write(
          `Sampled ${response.samples.length} region(s) in ${evidenceVersion}.\n`,
        );
      }
      return 0;
    } catch (error) {
      const code =
        error.code === "ENOENT" ? "WORKSPACE_NOT_FOUND" : "COLOR_SAMPLE_ERROR";
      const response = {
        ok: false,
        errors: [{ code, message: error.message }],
      };
      io.stdout.write(
        `${json ? JSON.stringify(response, null, 2) : `[${code}] ${error.message}\n`}\n`,
      );
      return 1;
    }
  }
  if (
    args[0] === "reconstruct" ||
    args[0] === "gap" ||
    args[0] === "gap-decide" ||
    args[0] === "camera-sheet" ||
    args[0] === "camera-select" ||
    args[0] === "critic-input" ||
    args[0] === "critic-save" ||
    args[0] === "gallery" ||
    args[0] === "accept" ||
    args[0] === "reject" ||
    args[0] === "eval"
  ) {
    const { runReconstructionCli } = await import("./reconstruct.mjs");
    return runReconstructionCli(args, io);
  }
  if (args[0] === "fill-parking") {
    const [lotPropsFile, seedFlag, seedValue] = args.slice(1);
    const seed = Number(seedValue);
    if (
      !lotPropsFile ||
      seedFlag !== "--seed" ||
      args.length !== 4 ||
      !/^\d+$/.test(seedValue ?? "") ||
      seed > 0xffffffff
    ) {
      io.stderr.write(
        "Usage: building fill-parking <lot_props.json> --seed <uint32>\n",
      );
      return 2;
    }
    const { fillParking } =
      await import("../../packages/building-gen/index.ts");
    const lotProps = JSON.parse(await readFile(resolve(lotPropsFile), "utf8"));
    io.stdout.write(
      `${JSON.stringify(fillParking(lotProps.parking, seed), null, 2)}\n`,
    );
    return 0;
  }
  if (args[0] === "build") {
    const [descriptionFile, outputDirectory] = args.slice(1);
    if (!descriptionFile || args.length > 3) {
      io.stderr.write(
        "Usage: building build <description.json> [output-directory]\n",
      );
      return 2;
    }
    let input;
    try {
      input = JSON.parse(await readFile(resolve(descriptionFile), "utf8"));
    } catch (error) {
      io.stderr.write(
        `[INPUT_ERROR] could not read or parse description: ${error.message}\n`,
      );
      return 2;
    }
    const descriptionPath = resolve(descriptionFile);
    const assetDirectory = dirname(descriptionPath);
    let evidence;
    try {
      evidence = JSON.parse(
        await readFile(resolve(assetDirectory, "evidence.json"), "utf8"),
      );
    } catch (error) {
      if (error.code !== "ENOENT") {
        io.stderr.write(
          `[INPUT_ERROR] could not read evidence.json: ${error.message}\n`,
        );
        return 2;
      }
    }
    const validation = await validateBuildingDescription(input, {
      evidence,
      assetDirectory,
    });
    if (validation.errors.length > 0) {
      for (const issue of validation.errors) {
        io.stderr.write(
          `${descriptionFile}${issue.path}: error [${issue.code}] ${issue.message}\n`,
        );
      }
      return 1;
    }
    input = withLotOnlyDefaults(input);
    const { buildBuildingGeometry, encodeGlb, glbLodMetrics } =
      await import("../../packages/building-gen/index.ts");
    const assetsRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../assets",
    );
    const paletteImage = PNG.sync.read(
      await readFile(resolve(assetsRoot, "palette/core.png")),
    );
    const expectedPaletteWidth =
      GAME_CONSTANTS.palette.coreColorCount /
      GAME_CONSTANTS.palette.coreRampCount;
    if (
      paletteImage.width !== expectedPaletteWidth ||
      paletteImage.height !== GAME_CONSTANTS.palette.coreRampCount
    ) {
      throw new Error("Core palette dimensions do not match shared constants");
    }
    const palette = new Uint8Array(paletteImage.data);
    const bakedFacades = await loadBakedFacades(input, assetDirectory, palette);
    const moduleLibrary = await loadFacadeLibrary(
      resolve(assetsRoot, "facade-modules"),
      palette,
    );
    let adapted;
    if (input.geometry?.source === "model") {
      const { adaptGeometry, blenderFailure } =
        await import("../blender/cli.mjs");
      const bundle = existsSync(resolve(assetDirectory, input.geometry.model))
        ? resolve(assetDirectory, "input")
        : resolve(assetDirectory, "input", "bundle");
      try {
        adapted = await adaptGeometry(bundle, input, palette);
      } catch (error) {
        for (const { code, message } of blenderFailure(error).issues)
          io.stderr.write(`[${code}] ${message}\n`);
        return 1;
      }
      const modelValidation = await validateBuildingDescription(input, {
        evidence,
        assetDirectory,
        modelMasses: adapted.description.masses,
        modelOutlines: adapted.meshes.outlines,
      });
      if (modelValidation.errors.length) {
        for (const { code, path, message } of modelValidation.errors)
          io.stderr.write(
            `${descriptionFile}${path}: error [${code}] ${message}\n`,
          );
        return 1;
      }
    }
    const facadeAtlas =
      adapted?.atlas ??
      buildFacadeAtlas(
        input,
        moduleLibrary.modules,
        palette,
        evidence,
        bakedFacades,
      );
    const lod1FacadeAtlas = downsampleFacadeAtlas(
      adapted ? { ...facadeAtlas, pixels: adapted.distantPixels } : facadeAtlas,
      BUILDING_LOD_BUDGETS.lod1TextureDivisor,
    );
    const destination =
      outputDirectory ?? resolve(dirname(resolve(descriptionFile)), "build");
    const outputPath = resolve(destination, "model.glb");
    const geometry = buildBuildingGeometry(
      adapted?.description ?? input,
      adapted ? undefined : facadeAtlas,
      palette,
      evidence,
      adapted?.meshes,
    );
    const lod1Issues = validateLod1MaterialBudget(
      geometry.lods.find(({ name }) => name === "LOD1")?.meshes,
    );
    if (lod1Issues.length > 0) {
      for (const issue of lod1Issues) {
        io.stderr.write(
          `${descriptionFile}${issue.path}: error [${issue.code}] ${issue.message}\n`,
        );
      }
      return 1;
    }
    await mkdir(destination, { recursive: true });
    if (adapted) {
      await writeFile(
        resolve(destination, "model-notes.json"),
        `${JSON.stringify(adapted.notes)}\n`,
      );
      await writeFile(
        resolve(destination, "model-adaptation.json"),
        `${JSON.stringify({ uv_reprojected: adapted.reprojected })}\n`,
      );
      if (adapted.reprojected)
        io.stderr.write(
          "[MODEL_UV_REPROJECTED] Source textures were resampled onto the local face grid.\n",
        );
    }
    const glb = encodeGlb(geometry);
    await writeFile(outputPath, glb);
    if (input.lot || geometry.lot.props?.length) {
      await writeFile(
        resolve(destination, "lot_props.json"),
        `${JSON.stringify({ schema: "lot-props/1", ...geometry.lot }, null, 2)}\n`,
      );
    }
    await writeFile(
      resolve(destination, "albedo.png"),
      encodeIndexedPng(
        facadeAtlas.width,
        facadeAtlas.height,
        facadeAtlas.pixels,
        palette,
      ),
    );
    await writeFile(
      resolve(destination, "lod1_facade.png"),
      encodeIndexedPng(
        lod1FacadeAtlas.width,
        lod1FacadeAtlas.height,
        lod1FacadeAtlas.pixels,
        palette,
      ),
    );
    await writeFile(
      resolve(destination, "emissive.png"),
      encodeGrayscalePng(
        facadeAtlas.width,
        facadeAtlas.height,
        facadeAtlas.emissive,
      ),
    );
    await writeFile(
      resolve(destination, "facade_atlas.json"),
      `${JSON.stringify(
        {
          schema: "facade-atlas/1",
          modules_version: moduleLibrary.modulesVersion,
          padding_px: GAME_CONSTANTS.buildingTextures.atlasPaddingPixels,
          width_px: facadeAtlas.width,
          height_px: facadeAtlas.height,
          regions: facadeAtlas.regions,
        },
        null,
        2,
      )}\n`,
    );
    const lods = glbLodMetrics(glb, {
      LOD0: {
        albedo: [facadeAtlas.width, facadeAtlas.height],
        emissive: [facadeAtlas.width, facadeAtlas.height],
      },
      LOD1: {
        facade: [lod1FacadeAtlas.width, lod1FacadeAtlas.height],
      },
      LOD2: {},
    });
    const packageMetadata = JSON.parse(
      await readFile(
        resolve(
          dirname(fileURLToPath(import.meta.url)),
          "../../packages/building-gen/package.json",
        ),
        "utf8",
      ),
    );
    const assetMetadata = {
      id: input.id,
      version: 1,
      category: "building",
      footprint_tiles: input.footprint_tiles,
      size_px: geometry.size_px,
      description_hash: createHash("sha256")
        .update(await readFile(descriptionPath))
        .digest("hex"),
      generator_version: packageMetadata.version,
      geometry_source: adapted ? "model" : "description",
      modules_version: moduleLibrary.modulesVersion,
      facades: ["n", "e", "s", "w", "roof"],
      slope_shape: null,
      tags: Object.values(input.class ?? {}).filter(
        (value) => typeof value === "string",
      ),
      lods,
      lot_props: assetLotProps(input),
      sockets: geometry.sockets,
      palette: "core",
    };
    await writeFile(
      resolve(destination, "asset.json"),
      `${JSON.stringify(assetMetadata, null, 2)}\n`,
    );
    io.stdout.write(`${outputPath}\n`);
    return 0;
  }
  if (args[0] !== "validate-description") {
    io.stderr.write(`[ARGUMENT_ERROR] ${usage}\n`);
    return 2;
  }
  let parsed;
  try {
    parsed = parseArguments(args.slice(1));
  } catch (argumentError) {
    io.stderr.write(`[ARGUMENT_ERROR] ${usage}\n${argumentError.message}\n`);
    return 2;
  }

  const results = [];
  let hasReadError = false;
  for (const file of parsed.files) {
    let input;
    try {
      input = await readInput(file);
    } catch (readError) {
      hasReadError = true;
      results.push({
        file,
        ok: false,
        errors: [
          makeCliIssue(
            "FILE_READ_ERROR",
            "",
            `could not read input: ${readError.message}`,
          ),
        ],
        warnings: [],
      });
      continue;
    }
    let description;
    try {
      description = JSON.parse(input.text);
    } catch (parseError) {
      results.push({
        file,
        ok: false,
        errors: [
          makeCliIssue(
            "JSON_PARSE_ERROR",
            "",
            `invalid JSON: ${parseError.message}`,
          ),
        ],
        warnings: [],
      });
      continue;
    }

    let evidence;
    if (input.assetDirectory) {
      try {
        evidence = JSON.parse(
          await readFile(
            resolve(input.assetDirectory, "evidence.json"),
            "utf8",
          ),
        );
      } catch (evidenceError) {
        if (evidenceError.code !== "ENOENT") {
          results.push({
            file,
            ok: false,
            errors: [
              makeCliIssue(
                "EVIDENCE_PARSE_ERROR",
                "",
                `could not read evidence.json: ${evidenceError.message}`,
              ),
            ],
            warnings: [],
          });
          continue;
        }
      }
    }
    const validation = await validateBuildingDescription(description, {
      evidence,
      assetDirectory: input.assetDirectory,
    });
    results.push({
      file,
      ok: validation.errors.length === 0,
      errors: validation.errors,
      warnings: validation.warnings,
    });
  }

  if (parsed.json) {
    io.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
  } else {
    printHuman(results);
  }
  if (hasReadError) return 2;
  return results.some((result) => !result.ok) ? 1 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const exitCode = await runCli(process.argv.slice(2));
  if (!BUILDING_VALIDATION_CODES.length) {
    throw new Error("Building validation error-code list must not be empty");
  }
  process.exitCode = exitCode;
}
