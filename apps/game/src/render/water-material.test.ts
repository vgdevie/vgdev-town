import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { waterPaletteColors } from "./water-material";

describe("water palette selection", () => {
  it("uses the dedicated water row rather than the last palette row", () => {
    const palette = new Uint8Array(GAME_CONSTANTS.palette.coreColorCount * 4);
    for (
      let index = 0;
      index < GAME_CONSTANTS.palette.coreColorCount;
      index++
    ) {
      palette.set([index, 0, 0, 255], index * 4);
    }

    const colors = waterPaletteColors(palette);
    const paletteWidth =
      GAME_CONSTANTS.palette.coreColorCount /
      GAME_CONSTANTS.palette.coreRampCount;
    const start = GAME_CONSTANTS.palette.waterRampIndex * paletteWidth;

    expect(colors[0]).toBe(start);
    expect(colors.length).toBe(paletteWidth * 4);
  });

  it("rejects a palette with an unexpected size", () => {
    expect(() => waterPaletteColors(new Uint8Array(4))).toThrow(
      "Invalid water palette.",
    );
  });
});
