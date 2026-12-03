import { expect, it } from "vitest";
import { ROAD_CATALOG } from "@vgdev/shared";
import { BUILT_IN_ROAD_TEMPLATES, expandRoadTemplate } from "./road-templates";

it("loads both built-in interchange templates as unique dry-terrain pieces", () => {
  expect(BUILT_IN_ROAD_TEMPLATES.map((template) => template.id)).toEqual([
    "cloverleaf",
    "diamond",
  ]);
  for (const template of BUILT_IN_ROAD_TEMPLATES) {
    expect(template.requiredTerrain.kind).toBe("flat_dry");
    expect(template.pieces.length).toBeGreaterThan(0);
    const positions = template.pieces.map(({ position }) => position.join(","));
    expect(new Set(positions).size).toBe(positions.length);
    expect(template.attachmentPoints).toHaveLength(4);
    for (const piece of template.pieces) {
      expect(ROAD_CATALOG.some(({ id }) => id === piece.id)).toBe(true);
      expect(piece.rotation).toBeGreaterThanOrEqual(0);
      expect(piece.rotation).toBeLessThan(4);
    }
  }
});

it("rotates template positions and piece orientations around its declared anchor", () => {
  const diamond = BUILT_IN_ROAD_TEMPLATES.find(
    (template) => template.id === "diamond",
  );
  if (!diamond) throw new Error("Missing diamond template.");

  const north = expandRoadTemplate(diamond, [10, 10], 0);
  const east = expandRoadTemplate(diamond, [10, 10], 90);
  expect(east).toHaveLength(north.length);
  expect(east[0]).toMatchObject({ x: 12, z: 12, rotMirror: 1 });
  expect(east.map(({ baseHeight }) => baseHeight)).toEqual(
    north.map(({ baseHeight }) => baseHeight),
  );
});
