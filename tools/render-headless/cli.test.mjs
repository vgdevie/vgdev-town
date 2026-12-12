import assert from "node:assert/strict";
import test from "node:test";
import { parseRenderArguments } from "./cli.mjs";

test("renders all standard building views by default", () => {
  const parsed = parseRenderArguments(["views", "building.json"]);
  assert.deepEqual(parsed.views, [
    "iso",
    "north",
    "east",
    "south",
    "west",
    "top",
  ]);
  assert.equal(parsed.customCamera, undefined);
});

test("accepts selected views and arbitrary camera angles", () => {
  assert.deepEqual(
    parseRenderArguments(["views", "building.json", "--views", "iso,top"])
      .views,
    ["iso", "top"],
  );
  assert.deepEqual(
    parseRenderArguments(["views", "building.json", "--camera", "45,30"])
      .customCamera,
    { alpha: 45, beta: 30 },
  );
  assert.equal(
    parseRenderArguments([
      "views",
      "building.json",
      "--views",
      "north",
      "--png",
      "north.png",
      "--rotate",
      "90",
    ]).rotation,
    "90",
  );
});

test("parses the lot fill seed", () => {
  assert.equal(parseRenderArguments(["views", "b.json"]).seed, 1);
  assert.equal(
    parseRenderArguments(["views", "b.json", "--seed", "4294967295"]).seed,
    4294967295,
  );
  for (const value of ["-1", "1.5", "4294967296"]) {
    assert.throws(
      () => parseRenderArguments(["views", "b.json", "--seed", value]),
      /--seed must be/,
    );
  }
});

test("rejects unsupported, repeated, and conflicting view options", () => {
  assert.throws(
    () => parseRenderArguments(["views", "building.json", "--views", "near"]),
    /--views must be/,
  );
  assert.throws(
    () =>
      parseRenderArguments([
        "views",
        "building.json",
        "--views",
        "iso",
        "--camera",
        "0,30",
      ]),
    /cannot be used together/,
  );
  assert.throws(
    () => parseRenderArguments(["views", "building.json", "--camera", "0,91"]),
    /between 0 and 90/,
  );
  assert.throws(
    () =>
      parseRenderArguments([
        "views",
        "building.json",
        "--views",
        "north,east",
        "--png",
        "north.png",
      ]),
    /requires exactly one view/,
  );
});
