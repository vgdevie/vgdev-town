import { expect, it } from "vitest";
import { needsFullPrecision } from "./engine";

it.each([
  [10, 10, true],
  [10, 23, true],
  [23, 10, true],
  [23, 23, false],
])("checks mediump in both stages (%i, %i)", (vertex, fragment, expected) => {
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    MEDIUM_FLOAT: 3,
    HIGH_FLOAT: 4,
    getShaderPrecisionFormat(stage: number, format: number) {
      return { precision: format === 4 ? 23 : stage === 1 ? vertex : fragment };
    },
  };
  expect(needsFullPrecision(gl)).toBe(expected);
});
