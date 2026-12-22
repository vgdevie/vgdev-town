// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  createNewGameMenu,
  generateRandomSeed,
  MAP_PRESETS,
  validateSeed,
} from "./new-game-menu";
import { AUTOSAVE_GENERATOR_FINGERPRINT, type SavedCitySlot } from "./autosave";

function citySlot(id: string, name: string): SavedCitySlot {
  return {
    id,
    name,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    thumbnail: "data:image/webp;base64,AA==",
    metadata: {
      generatorFingerprint: AUTOSAVE_GENERATOR_FINGERPRINT,
      worldJson: {
        version: 1,
        type: "finite",
        bounds: { min_x: 0, min_z: 0, max_x: 127, max_z: 127 },
        sea_level: 0,
        source: { kind: "generated", seed: "42", preset: "coast" },
        planet: { lat: 10, lon: 20 },
      },
      chunks: [],
    },
  };
}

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
    const vehicles = menu.root.querySelector<HTMLSelectElement>(
      "#traffic-bench-vehicles",
    );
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

  it("lists cities, selects one, and lets a new city keep its own name", () => {
    let selectedId = "";
    let createdName = "";
    const menu = createNewGameMenu(
      document.body,
      (options) => {
        createdName = options.cityName ?? "";
      },
      () => {},
      true,
    );
    const cities = [citySlot("coast-city", "Coast City")];
    menu.setCities(
      cities,
      (id) => {
        selectedId = id;
      },
      "coast-city",
    );
    const city = menu.root.querySelector<HTMLButtonElement>(
      '[data-city-id="coast-city"]',
    );
    expect(city?.getAttribute("aria-pressed")).toBe("true");
    expect(city?.querySelector("img")?.src).toContain(
      "data:image/webp;base64,AA==",
    );
    city?.click();
    expect(selectedId).toBe("coast-city");

    menu.root.querySelector<HTMLButtonElement>("#new-map")?.click();
    const name = menu.root.querySelector<HTMLInputElement>(
      'input[name="city-name"]',
    );
    if (name) name.value = "Hilltown";
    menu.root
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(createdName).toBe("Hilltown");
    menu.dispose();
  });
});
