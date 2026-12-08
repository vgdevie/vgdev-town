import assert from "node:assert/strict";
import { test } from "node:test";
import { editedFilePath } from "./hook-input.mjs";

test("the PostToolUse hook reads the edited path from supported tool inputs", () => {
  assert.equal(
    editedFilePath({ tool_input: { file_path: "apps/game/src/main.ts" } }),
    "apps/game/src/main.ts",
  );
  assert.equal(
    editedFilePath({ tool_input: { path: "docs/specs/README.md" } }),
    "docs/specs/README.md",
  );
  assert.throws(() => editedFilePath({ tool_input: {} }), /edited file path/);
});
