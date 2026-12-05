import { describe, expect, it } from "vitest";
import { brushArea } from "./terrain-tools";

describe("brushArea", () => {
  const bounds = { minX: -16, minZ: -16, maxX: 15, maxZ: 15 };

  it("centers odd brush sizes on negative coordinates", () => {
    expect(brushArea(-1, -2, 3, bounds)).toEqual({
      minX: -2,
      minZ: -3,
      maxX: 0,
      maxZ: -1,
    });
  });

  it("clips the brush at map boundaries and rejects invalid input", () => {
    expect(brushArea(15, -16, 9, bounds)).toEqual({
      minX: 11,
      minZ: -16,
      maxX: 15,
      maxZ: -12,
    });
    expect(() => brushArea(16, 0, 1, bounds)).toThrow();
    expect(() => brushArea(0, 0, 4, bounds)).toThrow();
  });
});
