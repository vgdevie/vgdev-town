import { describe, expect, it } from "vitest";
import { brushArea } from "./terrain-tools";

describe("brushArea", () => {
  const bounds = { minX: -16, minZ: -16, maxX: 15, maxZ: 15 };

  it("handles negative coordinates and even brush sizes", () => {
    expect(brushArea(-1, -2, 4, bounds)).toEqual({
      minX: -2,
      minZ: -3,
      maxX: 1,
      maxZ: 0,
    });
  });

  it("clips the brush at map boundaries and rejects invalid input", () => {
    expect(brushArea(15, -16, 8, bounds)).toEqual({
      minX: 12,
      minZ: -16,
      maxX: 15,
      maxZ: -12,
    });
    expect(() => brushArea(16, 0, 1, bounds)).toThrow();
    expect(() => brushArea(0, 0, 9, bounds)).toThrow();
  });
});
