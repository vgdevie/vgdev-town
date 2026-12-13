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

test("validates diagonal half-tile footprints", () => {
  const piece = structuredClone(
    catalog.pieces.find((candidate) => candidate.id === "core:ramp/straight"),
  );
  piece.shape = "diag";
  piece.connectors = [];
  piece.lanes = [];
  for (const sides of [
    ["n", "e"],
    ["e", "s"],
    ["s", "w"],
    ["w", "n"],
  ]) {
    piece.footprint.triangles = sides.map((side) => [0, 0, side]);
    assert.deepEqual(validateRoadPiece(piece), [], sides.join(""));
  }
  for (const sides of [["n", "s"], ["e", "w"], ["n"], ["n", "e", "s"]]) {
    piece.footprint.triangles = sides.map((side) => [0, 0, side]);
    assert.ok(
      validateRoadPiece(piece).some((message) =>
        message.includes("two adjacent triangles"),
      ),
      sides.join(""),
    );
  }
  piece.shape = "diag_in";
  piece.footprint.triangles = ["n", "e"].map((side) => [0, 0, side]);
  assert.deepEqual(validateRoadPiece(piece), []);
  piece.footprint.triangles = ["n", "s"].map((side) => [0, 0, side]);
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("two adjacent triangles"),
    ),
  );
  piece.footprint.widthTiles = 2;
  piece.footprint.mask = [
    [0, 0],
    [1, 0],
  ];
  piece.footprint.triangles = piece.footprint.mask.flatMap(([x, z]) =>
    ["n", "e", "s", "w"].map((side) => [x, z, side]),
  );
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("must occupy one tile"),
    ),
  );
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
    "dirt",
    "highway",
    "ramp",
    "regional",
    "street",
    "street_oneway",
    "transit",
    "transit_oneway",
  ]);
  assert.deepEqual([...shapes].sort(), [
    "dead_end",
    "diag",
    "diag_in",
    "diag_t",
    "diag_x",
    "end_join",
    "ramp_junction",
    "side_join",
    "slope",
    "straight",
    "t",
    "turn_90",
    "x",
  ]);
  for (const [profile, data] of Object.entries(config.profiles)) {
    const turn = catalog.pieces.find(
      (piece) => piece.id === `core:${profile}/turn_90`,
    );
    assert.ok(turn, profile);
    for (const shape of ["diag", "diag_in"]) {
      const piece = catalog.pieces.find(
        (candidate) =>
          candidate.profile === profile && candidate.shape === shape,
      );
      assert.ok(piece, `${profile}/${shape}`);
      assert.equal(piece.footprint.widthTiles, 1, `${profile}/${shape}`);
      assert.equal(piece.footprint.heightTiles, 1, `${profile}/${shape}`);
      assert.equal(piece.footprint.triangles.length, 2, `${profile}/${shape}`);
      assert.equal(
        piece.mesh_hints.diagonalWidthPixels,
        22,
        `${profile}/${shape}`,
      );
      assert.equal(
        piece.mesh_hints.diagonalTurnSpeedPenalty,
        false,
        `${profile}/${shape}`,
      );
    }
    for (const shape of ["diag_t", "diag_x"]) {
      const junctions = catalog.pieces.filter(
        (piece) =>
          piece.shape === shape &&
          (piece.mesh_hints.junction?.mainProfile === profile ||
            piece.mesh_hints.junction?.minorProfile === profile),
      );
      assert.ok(junctions.length > 0, `${profile}/${shape}`);
      for (const piece of junctions) {
        assert.equal(piece.footprint.widthTiles, 2, piece.id);
        assert.equal(piece.footprint.heightTiles, 1, piece.id);
        assert.equal(piece.footprint.mask.length, 2, piece.id);
        assert.equal(piece.footprint.triangles.length, 8, piece.id);
      }
    }
    assert.equal(turn.shape, "turn_90");
    assert.equal(turn.footprint.widthTiles, data.widthTiles);
    assert.equal(turn.footprint.heightTiles, data.widthTiles);
    assert.equal(turn.footprint.mask.length, data.widthTiles ** 2);
    if (profile === "highway") {
      assert.equal(
        catalog.pieces.some(
          (piece) =>
            piece.profile === profile &&
            ["dead_end", "t", "x"].includes(piece.shape),
        ),
        true,
      );
    } else {
      for (const shape of ["dead_end", "t", "x"]) {
        assert.ok(
          catalog.pieces.some(
            (piece) => piece.profile === profile && piece.shape === shape,
          ),
        );
      }
    }
  }
  const intersectionProfiles = Object.keys(config.profiles);
  for (let first = 0; first < intersectionProfiles.length; first += 1) {
    for (
      let second = first + 1;
      second < intersectionProfiles.length;
      second += 1
    ) {
      const firstProfile = intersectionProfiles[first];
      const secondProfile = intersectionProfiles[second];
      const equalPriority =
        config.profiles[firstProfile].priorityClass ===
        config.profiles[secondProfile].priorityClass;
      const mainProfile =
        config.profiles[firstProfile].priorityClass >
          config.profiles[secondProfile].priorityClass ||
        (equalPriority && firstProfile < secondProfile)
          ? firstProfile
          : secondProfile;
      const minorProfile =
        mainProfile === firstProfile ? secondProfile : firstProfile;
      for (const shape of ["t", "x"]) {
        const piece = catalog.pieces.find(
          (candidate) =>
            candidate.shape === shape &&
            candidate.mesh_hints.junction?.mainProfile === mainProfile &&
            candidate.mesh_hints.junction?.minorProfile === minorProfile,
        );
        assert.ok(piece, `${mainProfile}/${minorProfile}/${shape}`);
        assert.equal(piece.profile, mainProfile);
        assert.equal(piece.mesh_hints.junction.equalPriority, equalPriority);
        assert.equal(
          piece.mesh_hints.junction.stopLines.length,
          equalPriority ? 0 : shape === "x" ? 2 : 1,
        );
      }
      for (const shape of ["diag_t", "diag_x"]) {
        for (const straightProfile of [mainProfile, minorProfile]) {
          if (
            shape === "diag_t" &&
            straightProfile === "highway" &&
            mainProfile !== minorProfile
          )
            continue;
          const piece = catalog.pieces.find(
            (candidate) =>
              candidate.shape === shape &&
              candidate.mesh_hints.junction?.mainProfile === mainProfile &&
              candidate.mesh_hints.junction?.minorProfile === minorProfile &&
              candidate.mesh_hints.junction?.straightProfile ===
                straightProfile,
          );
          assert.ok(
            piece,
            `${mainProfile}/${minorProfile}/${shape}/${straightProfile}`,
          );
          assert.equal(piece.profile, mainProfile);
          assert.equal(piece.mesh_hints.junction.equalPriority, equalPriority);
          assert.equal(
            piece.mesh_hints.junction.stopLines.length,
            equalPriority
              ? 0
              : piece.mesh_hints.junction.minorProfile === straightProfile
                ? 2
                : shape === "diag_x"
                  ? 2
                  : 1,
          );
        }
      }
    }
    const profile = intersectionProfiles[first];
    assert.ok(
      catalog.pieces.some(
        (piece) =>
          piece.shape === "side_join" &&
          piece.mesh_hints.junction?.mainProfile === "highway" &&
          piece.mesh_hints.junction?.minorProfile === profile,
      ),
      `highway side_join/${profile}`,
    );
    const diagonalHighwayJoin = catalog.pieces.find(
      (piece) =>
        piece.profile === "highway" &&
        piece.shape === "side_join" &&
        piece.mesh_hints.junction?.minorProfile === profile &&
        piece.mesh_hints.junction?.diagonalProfile === profile &&
        piece.connectors.some((connector) => connector.id === "diagonal_south"),
    );
    assert.ok(diagonalHighwayJoin, `diagonal highway side_join/${profile}`);
    assert.equal(diagonalHighwayJoin.footprint.widthTiles, 2);
    assert.equal(diagonalHighwayJoin.footprint.heightTiles, 1);
  }
  const endJoinPairs = new Set(
    catalog.pieces
      .filter((piece) => piece.shape === "end_join")
      .map((piece) => {
        const { fromProfile, toProfile } = piece.mesh_hints.transition;
        return [fromProfile, toProfile].sort().join(":");
      }),
  );
  for (let first = 0; first < Object.keys(config.profiles).length; first += 1) {
    const profileIds = Object.keys(config.profiles).sort();
    for (let second = first + 1; second < profileIds.length; second += 1) {
      assert.ok(
        endJoinPairs.has([profileIds[first], profileIds[second]].join(":")),
        `end_join ${profileIds[first]}/${profileIds[second]}`,
      );
    }
  }
  for (const piece of catalog.pieces) {
    assert.ok(!piece.id.includes("curve_"));
    assert.equal(
      piece.footprint.triangles.length,
      piece.footprint.mask.length *
        (["diag", "diag_in"].includes(piece.shape) ? 2 : 4) -
        // The ramp junction keeps only half of the tile beside the highway end.
        (piece.shape === "ramp_junction" ? 2 : 0),
    );
    for (const lane of piece.lanes) {
      assert.ok(lane.segments.every((segment) => segment.type === "line"));
      if (
        !["turn_90", "t", "x", "diag_t", "diag_x", "side_join"].includes(
          piece.shape,
        )
      ) {
        continue;
      }
      const from = piece.connectors.find(
        (connector) => connector.id === lane.from,
      );
      const to = piece.connectors.find((connector) => connector.id === lane.to);
      const vertical = (side) => side === "north" || side === "south";
      if (vertical(from.side) === vertical(to.side)) continue;
      const highwayRampT =
        piece.shape === "t" &&
        [from.signature.profile, to.signature.profile].includes("highway") &&
        [from.signature.profile, to.signature.profile].includes("ramp");
      if (highwayRampT) {
        assert.ok(
          lane.segments.length > 2,
          `${piece.id} ${lane.id} should use a smooth branch path`,
        );
        for (let index = 1; index < lane.segments.length; index++)
          assert.deepEqual(
            lane.segments[index].start,
            lane.segments[index - 1].end,
            `${piece.id} ${lane.id} segment continuity`,
          );
        continue;
      }
      assert.equal(lane.segments.length, 2, `${piece.id} ${lane.id}`);
      const [a, b] = lane.segments;
      assert.deepEqual(a.end, b.start);
      if (from.id.startsWith("diagonal_") || to.id.startsWith("diagonal_")) {
        assert.ok(
          lane.segments.some(
            (segment) =>
              segment.start.x !== segment.end.x &&
              segment.start.z !== segment.end.z,
          ),
          `${piece.id} ${lane.id} requires a diagonal turn segment`,
        );
        continue;
      }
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
    catalog.pieces.find((candidate) => candidate.shape === "turn_90"),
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
  piece.footprint.widthTiles += 1;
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
    catalog.pieces.find((candidate) => candidate.id === "core:street/straight"),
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

test("one-way dead ends terminate without a drive turnaround", () => {
  const piece = structuredClone(
    catalog.pieces.find(
      (candidate) => candidate.id === "core:street_oneway/dead_end",
    ),
  );
  assert.deepEqual(piece.lanes, []);
  assert.deepEqual(validateRoadPiece(piece), []);

  const twoWayDeadEnd = catalog.pieces.find(
    (candidate) => candidate.id === "core:street/dead_end",
  );
  piece.lanes = [
    structuredClone(twoWayDeadEnd.lanes.find((lane) => lane.type === "drive")),
  ];
  assert.ok(
    validateRoadPiece(piece).some((message) =>
      message.includes("one-way dead_end cannot contain a drive curve"),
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
