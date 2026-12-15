#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogAdd, catalogList } from "./catalog.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const defaultCatalog = resolve(root, "assets/buildings/catalog.json");

export async function runCatalogCli(args, io = process) {
  const [command, ...tail] = args;
  let json = false;
  let catalogPath = defaultCatalog;
  const positionals = [];
  for (let index = 0; index < tail.length; index += 1) {
    const argument = tail[index];
    if (argument === "--json") json = true;
    else if (argument === "--catalog") {
      catalogPath = resolve(tail[++index] ?? "");
    } else if (argument.startsWith("-")) {
      io.stderr.write(`unknown option: ${argument}\n`);
      return 2;
    } else {
      positionals.push(argument);
    }
  }
  try {
    if (command === "add") {
      if (positionals.length !== 1) {
        io.stderr.write(
          "Usage: catalog add <asset-path> [--catalog <path>] [--json]\n",
        );
        return 2;
      }
      const entry = await catalogAdd(positionals[0], catalogPath);
      io.stdout.write(
        `${JSON.stringify(json ? entry : `added ${entry.id}`, null, 2)}\n`,
      );
      return 0;
    }
    if (command === "list") {
      if (positionals.length) {
        io.stderr.write("Usage: catalog list [--catalog <path>] [--json]\n");
        return 2;
      }
      const entries = await catalogList(catalogPath);
      io.stdout.write(
        `${json ? JSON.stringify(entries, null, 2) : entries.map((entry) => entry.id).join("\n")}\n`,
      );
      return 0;
    }
  } catch (error) {
    io.stderr.write(`${error.message}\n`);
    return 1;
  }
  io.stderr.write("Usage: catalog <add|list> ...\n");
  return 2;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  process.exitCode = await runCatalogCli(process.argv.slice(2));
}
