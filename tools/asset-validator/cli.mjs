#!/usr/bin/env node
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAsset } from "./validate.mjs";

export async function runAssetValidatorCli(args, io = process) {
  let json = false;
  let fix = false;
  const paths = [];
  for (const argument of args) {
    if (argument === "--json") json = true;
    else if (argument === "--fix") fix = true;
    else if (argument.startsWith("-")) {
      io.stderr.write(`unknown option: ${argument}\n`);
      return 2;
    } else {
      paths.push(argument);
    }
  }
  if (paths.length === 0) {
    io.stderr.write("Usage: asset-validator <path> [--fix] [--json]\n");
    return 2;
  }

  const reports = [];
  for (const path of paths) {
    reports.push(await validateAsset(resolve(path)));
  }
  if (json) {
    io.stdout.write(
      `${JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2)}\n`,
    );
  } else {
    for (const report of reports) {
      io.stdout.write(`${report.asset}: ${report.ok ? "valid" : "invalid"}\n`);
      for (const warning of report.warnings) {
        io.stderr.write(
          `warning [${warning.code}] ${warning.path}: ${warning.message}\n`,
        );
      }
      for (const error of report.errors) {
        io.stderr.write(
          `error [${error.code}] ${error.path}: ${error.message}\n`,
        );
      }
    }
  }
  if (fix) io.stderr.write("--fix is not supported by the minimal validator\n");
  return reports.some((report) => !report.ok) ? 1 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  process.exitCode = await runAssetValidatorCli(process.argv.slice(2));
}
