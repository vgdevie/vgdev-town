import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PROP_CATALOG } from "../../assets/props/catalog.mts";

test("standalone Blender prompt lists the current prop catalog", async () => {
  const prompt = await readFile(
    new URL(
      "../../docs/agents/blender-building-and-lot-prompt.md",
      import.meta.url,
    ),
    "utf8",
  );
  const table = prompt
    .split("<!-- PROP_CATALOG_START -->")[1]
    ?.split("<!-- PROP_CATALOG_END -->")[0];
  assert.ok(table, "Prompt prop catalog markers are required");
  const rows = table
    .trim()
    .split(/\r?\n/)
    .slice(2)
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  assert.deepEqual(
    rows,
    PROP_CATALOG.map(({ id, footprint, roof }) => [
      `\`${id.slice("core:prop/".length)}\``,
      footprint.join("×"),
      roof ? "крыша" : "участок",
    ]),
  );
});
