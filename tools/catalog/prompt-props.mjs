/** Writes the prop table of the standalone Blender prompt from the prop catalog. */
import fs from "node:fs";
import { PROP_CATALOG } from "../../assets/props/catalog.mts";

const promptUrl = new URL(
  "../../docs/agents/blender-building-and-lot-prompt.md",
  import.meta.url,
);
const START = "<!-- PROP_CATALOG_START -->";
const END = "<!-- PROP_CATALOG_END -->";

const prompt = fs.readFileSync(promptUrl, "utf8");
const [head, rest] = prompt.split(START);
const tail = rest?.split(END)[1];
if (tail === undefined)
  throw new Error("Prompt prop catalog markers are required.");

const eol = prompt.includes("\r\n") ? "\r\n" : "\n";
const table = [
  "| Имя ID | Клеток | Место |",
  "|---|---|---|",
  ...PROP_CATALOG.map(
    ({ id, footprint, roof }) =>
      `| \`${id.slice("core:prop/".length)}\` | ${footprint.join("×")} | ${roof ? "крыша" : "участок"} |`,
  ),
];
const output = `${head}${START}${eol}${table.join(eol)}${eol}${END}${tail}`;

if (output !== prompt) {
  if (process.argv.includes("--check")) {
    console.error(
      "The prop table in the Blender prompt is stale; run `pnpm prompt-props`.",
    );
    process.exit(1);
  }
  fs.writeFileSync(promptUrl, output);
}
