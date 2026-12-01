#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILDING_VALIDATION_CODES,
  makeCliIssue,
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
