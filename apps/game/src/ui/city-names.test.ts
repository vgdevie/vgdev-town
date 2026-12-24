import { MENU_PLANET } from "@vgdev/shared";
import { expect, test } from "vitest";
import { generateCityName } from "./city-names";

function sequence(...values: number[]) {
  let index = 0;
  return () => values[index++ % values.length]!;
}

test("names are deterministic for a given random source in both languages", () => {
  expect(generateCityName("ru", [], sequence(0, 0, 0))).toBe("Новоборск");
  expect(generateCityName("en", [], sequence(0, 0, 0))).toBe("New Ashford");
  expect(generateCityName("en", [], sequence(0.99, 0.2, 0.5))).toBe(
    "Stonebury",
  );
});

test("existing names are avoided and every name fits the input", () => {
  const random = sequence(0, 0, 0, 0.5, 0.5, 0.5);
  const name = generateCityName("ru", ["новоборск"], random);
  expect(name).not.toBe("Новоборск");

  let state = 7;
  const seeded = () =>
    (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  for (let index = 0; index < 500; index++) {
    for (const language of ["ru", "en"] as const) {
      const generated = generateCityName(language, [], seeded);
      expect(generated.length).toBeGreaterThan(2);
      expect(generated.length).toBeLessThanOrEqual(
        MENU_PLANET.cityNameMaxLength,
      );
      expect(generated).toBe(generated.trim());
    }
  }
});
