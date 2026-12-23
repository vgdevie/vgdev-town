// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { UI_STRINGS } from "./strings";
import {
  createNewGameMenu,
  generateRandomSeed,
  MAP_PRESETS,
  validateSeed,
} from "./new-game-menu";
import { AUTOSAVE_GENERATOR_FINGERPRINT, type SavedCitySlot } from "./autosave";
import { createCitySelection } from "./menu-planet/city-selection";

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

  it("shows a create action without inventing a city and keeps menu options available", () => {
    const menu = createNewGameMenu(
      document.body,
      () => {},
      () => {},
    );
    menu.show();
    const sign = menu.root.querySelector<HTMLButtonElement>("#selected-city");
    const options = menu.root.querySelector<HTMLButtonElement>("#menu-options");
    const music = menu.root.querySelector<HTMLButtonElement>("#menu-music");
    const panel = menu.root.querySelector<HTMLElement>("#menu-options-panel");
    expect(sign?.textContent).toContain(UI_STRINGS.en.createCity);
    expect(menu.root.querySelectorAll(".new-game-menu__city")).toHaveLength(0);
    expect(
      menu.root.querySelector("#previous-city")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      menu.root.querySelector("#next-city")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(music?.getAttribute("aria-pressed")).toBe("false");
    expect(panel?.hidden).toBe(true);

    options?.click();
    expect(panel?.hidden).toBe(false);
    expect(options?.getAttribute("aria-expanded")).toBe("true");
    menu.root.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(panel?.hidden).toBe(true);
    options?.click();
    menu.root.querySelector<HTMLButtonElement>("#settings")?.click();
    expect(
      menu.root.querySelector("#settings-menu")?.hasAttribute("hidden"),
    ).toBe(false);
    menu.dispose();
  });

  it("shows one city without arrows and navigates the provided order with multiple cities", () => {
    let selectedId = "";
    let continued = 0;
    const menu = createNewGameMenu(
      document.body,
      () => {},
      () => {
        continued += 1;
      },
      true,
    );
    const cities = [
      citySlot("a", "Alpha"),
      citySlot("b", "Beta"),
      citySlot("c", "Gamma"),
    ];
    const selection = createCitySelection();
    const onSelect = (id: string) => (selectedId = id);
    selection.update(cities.slice(0, 1), "a");
    menu.setCities(selection.snapshot, onSelect);
    expect(
      menu.root.querySelector("#previous-city")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      menu.root.querySelector("#next-city")?.getAttribute("aria-hidden"),
    ).toBe("true");
    menu.root.querySelector<HTMLButtonElement>("#selected-city")?.click();
    expect(continued).toBe(1);

    selection.update(cities);
    menu.setCities(selection.snapshot, onSelect);
    const previous =
      menu.root.querySelector<HTMLButtonElement>("#previous-city");
    const next = menu.root.querySelector<HTMLButtonElement>("#next-city");
    expect(previous?.disabled).toBe(true);
    expect(next?.disabled).toBe(false);
    next?.click();
    expect(selectedId).toBe("b");
    expect(previous?.disabled).toBe(true);
    expect(next?.disabled).toBe(false);
    selection.select("b");
    menu.setCities(selection.snapshot, onSelect);
    expect(previous?.disabled).toBe(false);
    expect(next?.disabled).toBe(false);
    previous?.click();
    expect(selectedId).toBe("a");
    menu.root.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(selectedId).toBe("c");
    menu.root
      .querySelector<HTMLInputElement>("#seed-input")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    expect(selectedId).toBe("c");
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
    const selection = createCitySelection();
    selection.update([citySlot("coast-city", "Coast City")]);
    menu.setCities(selection.snapshot, (id) => {
      selectedId = id;
    });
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

  describe("city selection", () => {
    it("keeps the opened order when ten cities with identical names and dates are refreshed", () => {
      const selection = createCitySelection();
      const cities = Array.from({ length: 10 }, (_, i) =>
        citySlot(`city-${i}`, "Same name"),
      );
      selection.update(cities, "city-3");
      selection.select("city-4");
      selection.update(
        [...cities].reverse().map((city) => ({ ...city })),
        "city-3",
      );
      expect(selection.snapshot.selected?.id).toBe("city-4");
      expect(selection.snapshot.previousId).toBe("city-3");
      expect(selection.snapshot.nextId).toBe("city-5");
      expect(selection.select("missing")).toBeUndefined();
      expect(selection.snapshot.selected?.id).toBe("city-4");
    });

    it("falls back to the last entered compatible city, then the newest compatible city or none", () => {
      const selection = createCitySelection();
      const entered = citySlot("entered", "Entered");
      const newest = {
        ...citySlot("newest", "Newest"),
        updatedAt: "2026-12-24T00:00:00.000Z",
      };
      const unsupported = citySlot("unsupported", "Unsupported");
      unsupported.metadata.generatorFingerprint = "unsupported";
      selection.update([newest, unsupported, entered], entered.id);
      selection.select(unsupported.id);
      selection.update([newest, entered], entered.id);
      expect(selection.snapshot.selected?.id).toBe(entered.id);
      selection.update([unsupported, newest], entered.id);
      expect(selection.snapshot.selected?.id).toBe(newest.id);
      selection.update([unsupported], entered.id);
      expect(selection.snapshot.selected).toBeUndefined();
    });
  });
});
