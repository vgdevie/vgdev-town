import { expect, test } from "vitest";
import type { SavedCitySlot } from "../autosave";
import { AUTOSAVE_GENERATOR_FINGERPRINT } from "../autosave";
import { createCitySelection, NEW_CITY_SITE_ID } from "./city-selection";

const city = (id: string, updatedAt: string) =>
  ({
    id,
    name: id,
    updatedAt,
    metadata: { generatorFingerprint: AUTOSAVE_GENERATOR_FINGERPRINT },
  }) as unknown as SavedCitySlot;

test("without saved cities the new-city site is selected", () => {
  const selection = createCitySelection();
  selection.update([]);
  expect(selection.snapshot).toMatchObject({
    selectedId: NEW_CITY_SITE_ID,
    siteSelected: true,
    previousId: undefined,
    nextId: undefined,
  });
});

test("the site follows the last city in arrow order and keeps its selection", () => {
  const selection = createCitySelection();
  selection.update([city("a", "2026-01-02"), city("b", "2026-01-01")]);
  expect(selection.snapshot.selectedId).toBe("a");
  selection.select("b");
  expect(selection.snapshot.nextId).toBe(NEW_CITY_SITE_ID);
  selection.select(NEW_CITY_SITE_ID);
  expect(selection.snapshot).toMatchObject({
    selected: undefined,
    siteSelected: true,
    previousId: "b",
    nextId: undefined,
  });
  selection.update([city("a", "2026-01-02"), city("b", "2026-01-03")]);
  expect(selection.snapshot.siteSelected).toBe(true);
});
