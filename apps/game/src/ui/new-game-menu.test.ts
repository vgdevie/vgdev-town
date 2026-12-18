// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  createNewGameMenu,
  generateRandomSeed,
  MAP_PRESETS,
  validateSeed,
} from "./new-game-menu";

describe("new game seed", () => {
  it("accepts only unsigned decimal u64 values", () => {
    expect(validateSeed("0")).toBe(true);
    expect(validateSeed("18446744073709551615")).toBe(true);
    expect(validateSeed("")).toBe(false);
    expect(validateSeed("-1")).toBe(false);
    expect(validateSeed("01")).toBe(false);
    expect(validateSeed("+42")).toBe(false);
    expect(validateSeed("18446744073709551616")).toBe(false);
  });

  it("generates a valid u64 decimal seed", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(validateSeed(generateRandomSeed())).toBe(true);
    }
  });

  it("exposes the visible presets", () => {
    expect(MAP_PRESETS).toEqual(["plain", "coast", "river-valley"]);
    const menu = createNewGameMenu(
      document.body,
      () => {},
      () => {},
    );
    expect(menu.root.querySelector('input[value="islands"]')).toBeNull();
    menu.dispose();
  });

  it("offers the temporary traffic benchmark controls", () => {
    const menu = createNewGameMenu(
      document.body,
      () => {},
      () => {},
    );
    const bench = menu.root.querySelector<HTMLInputElement>("#traffic-bench");
    const vehicles =
      menu.root.querySelector<HTMLSelectElement>("#traffic-bench-vehicles");
    expect(bench).not.toBeNull();
    expect(vehicles).not.toBeNull();
    expect(vehicles?.disabled).toBe(true);
    expect(
      Array.from(vehicles?.options ?? []).map((option) => option.value),
    ).toEqual(["2000", "5000", "10000", "20000"]);
    if (bench) {
      bench.checked = true;
      bench.dispatchEvent(new Event("change"));
    }
    expect(vehicles?.disabled).toBe(false);
    menu.dispose();
  });
});
