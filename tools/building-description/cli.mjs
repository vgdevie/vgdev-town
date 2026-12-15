#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import { buildFacadeAtlas } from "../../packages/building-gen/facades.ts";
import { encodeGrayscalePng, encodeIndexedPng } from "./indexed-png.mjs";
import { loadFacadeLibrary } from "./facade-library.mjs";
import {
  BUILDING_VALIDATION_CODES,
  makeCliIssue,
  validateLod1MaterialBudget,
  validateBuildingDescription,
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

export async function runCli(args, io = process) {
  if (args[0] === "reconstruct" || args[0] === "gap") {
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
    const { buildBuildingGeometry, encodeGlb } =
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
    const moduleLibrary = await loadFacadeLibrary(
      resolve(assetsRoot, "facade-modules"),
      palette,
    );
    const facadeAtlas = buildFacadeAtlas(
      input,
      moduleLibrary.modules,
      palette,
      evidence,
    );
    const destination =
      outputDirectory ?? resolve(dirname(resolve(descriptionFile)), "build");
    const outputPath = resolve(destination, "model.glb");
    const geometry = buildBuildingGeometry(input, facadeAtlas);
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
    await writeFile(outputPath, encodeGlb(geometry));
    if (input.lot) {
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
