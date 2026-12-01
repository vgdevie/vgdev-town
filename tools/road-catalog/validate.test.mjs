import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateRoadCatalog, validateRoadPiece } from "./validate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const catalog = JSON.parse(
  await readFile(resolve(root, "assets/roads/catalog.json"), "utf8"),
);
const config = JSON.parse(
  await readFile(resolve(root, "assets/roads/profiles.json"), "utf8"),
);

test("validates the generated road catalog", () => {
  assert.deepEqual(validateRoadCatalog(catalog), []);
});

test("keeps bidirectional sidewalks on their own side of a straight road", () => {
  for (const [profile, data] of Object.entries(config.profiles)) {
    if (data.sidewalkPixelsPerSide === 0) continue;
    const piece = catalog.pieces.find(
      (candidate) => candidate.id === `core:${profile}/straight`,
    );
    const sidewalks = piece.lanes.filter((lane) => lane.type === "sidewalk");
    assert.equal(sidewalks.length, 4, profile);
    for (const lane of sidewalks) {
      assert.equal(lane.segments[0].start.x, lane.segments[0].end.x, profile);
      assert.ok(
        sidewalks.some(
          (other) =>
            other.from === lane.to &&
            other.to === lane.from &&
            other.segments[0].start.x === lane.segments[0].start.x,
        ),
        `${profile} sidewalk must work in both directions`,
      );
    }
  }
});

test("generates every required profile and piece family", () => {
  const profiles = new Set(catalog.pieces.map((piece) => piece.profile));
  const shapes = new Set(catalog.pieces.map((piece) => piece.shape));
  assert.deepEqual([...profiles].sort(), [
    "avenue_4",
    "highway_4",
    "highway_6",
    "local_2",
    "local_2_oneway",
    "ramp_1",
  ]);
  assert.deepEqual([...shapes].sort(), [
    "aux",
    "aux_end",
    "aux_start",
    "dead_end",
    "diverge",
    "merge",
    "ramp_junction",
    "slope",
    "straight",
    "t",
    "transition",
    "turn",
    "x",
  ]);
  for (const [profile, data] of Object.entries(config.profiles)) {
    const turn = catalog.pieces.find(
      (piece) => piece.id === `core:${profile}/turn_90`,
    );
    assert.ok(turn, profile);
    assert.equal(turn.shape, "turn");
    assert.equal(turn.footprint.widthTiles, data.widthTiles);
    assert.equal(turn.footprint.heightTiles, data.widthTiles);
    assert.equal(turn.footprint.mask.length, data.widthTiles ** 2);
  }
  for (const piece of catalog.pieces) {
    assert.ok(!piece.id.includes("curve_"));
    for (const lane of piece.lanes) {
      assert.ok(lane.segments.every((segment) => segment.type === "line"));
      if (!["turn", "t", "x"].includes(piece.shape)) continue;
      const from = piece.connectors.find(
        (connector) => connector.id === lane.from,
      );
      const to = piece.connectors.find((connector) => connector.id === lane.to);
      const vertical = (side) => side === "north" || side === "south";
      if (vertical(from.side) === vertical(to.side)) continue;
      assert.equal(lane.segments.length, 2, `${piece.id} ${lane.id}`);
      const [a, b] = lane.segments;
      assert.deepEqual(a.end, b.start);
      assert.equal(
        Math.abs(
          (a.end.x - a.start.x) * (b.end.x - b.start.x) +
            (a.end.z - a.start.z) * (b.end.z - b.start.z),
        ),
        0,
        `${piece.id} ${lane.id}`,
      );
    }
  }
});

test("rejects curved segments and incomplete turn footprints", () => {
  const piece = structuredClone(
    catalog.pieces.find((candidate) => candidate.shape === "turn"),
  );
  for (const type of ["cubic", "arc"]) {
    const invalid = structuredClone(piece);
    invalid.lanes[0].segments[0].type = type;
    assert.ok(
      validateRoadPiece(invalid).some((message) =>
        message.includes("unsupported curve segment"),
      ),
    );
  }
  piece.footprint.mask.pop();
  assert.ok(
    validateRoadPiece(piece).some((message) => message.includes("full W×W")),
  );
});

test("rejects connectors outside the footprint boundary", () => {
  const piece = structuredClone(catalog.pieces[0]);
  piece.connectors[0].offsetPx = Number.MAX_SAFE_INTEGER;
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("offsetPx: must lie on the footprint boundary"),
    ),
  );
});

test("rejects disconnected lane curve segments", () => {
  const piece = structuredClone(
    catalog.pieces.find((candidate) =>
      candidate.lanes.some((lane) => lane.segments.length > 0),
    ),
  );
  const lane = piece.lanes[0];
  lane.segments.push({
    type: "line",
    start: { ...lane.segments[0].end, x: lane.segments[0].end.x + 1 },
    end: { ...lane.segments[0].end, x: lane.segments[0].end.x + 2 },
  });
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("curve gap exceeds 1 mm"),
    ),
  );
});

test("validates the whole lane against occupied triangles", () => {
  const piece = structuredClone(
    catalog.pieces.find(
      (candidate) => candidate.id === "core:local_2/straight",
    ),
  );
  piece.footprint.triangles = ["n", "e", "s", "w"].map((side) => [0, 0, side]);
  assert.deepEqual(validateRoadPiece(piece), []);

  // Both ends are on occupied triangles, but the middle crosses a gap.
  piece.footprint.triangles = [
    [0, 0, "n"],
    [0, 0, "s"],
  ];
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("lies outside the occupied triangles"),
    ),
  );
});

test("rejects invalid and duplicate footprint triangles", () => {
  const piece = structuredClone(catalog.pieces[0]);
  const [x, z] = piece.footprint.mask[0];
  piece.footprint.triangles = [
    [x, z, "n"],
    [x, z, "n"],
    [x + piece.footprint.widthTiles, z, "e"],
    [x, z, "invalid"],
  ];
  const errors = validateRoadPiece(piece);
  assert.ok(errors.some((message) => message.includes("duplicate triangle")));
  assert.ok(
    errors.some((message) =>
      message.includes("triangle must belong to a masked tile"),
    ),
  );
});
