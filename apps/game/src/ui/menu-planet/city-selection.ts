/** createCitySelection: ordered saved cities plus the new-city site and the current choice. */
import { isAutosaveGeneratorCompatible, type SavedCitySlot } from "../autosave";

/** Selection id of the green planet point that creates a new city. */
export const NEW_CITY_SITE_ID = "new-city-site";

export interface CitySelection {
  cities: readonly SavedCitySlot[];
  selected?: SavedCitySlot;
  /** Saved city id or {@link NEW_CITY_SITE_ID}. */
  selectedId?: string;
  siteSelected: boolean;
  previousId?: string;
  nextId?: string;
}

export function createCitySelection() {
  let cities: readonly SavedCitySlot[] = [];
  let selectedId: string | undefined;

  return {
    get snapshot(): CitySelection {
      const order = [...cities.map((city) => city.id), NEW_CITY_SITE_ID];
      const index = selectedId ? order.indexOf(selectedId) : -1;
      return {
        cities,
        selected: cities[index],
        selectedId,
        siteSelected: selectedId === NEW_CITY_SITE_ID,
        previousId: index > 0 ? order[index - 1] : undefined,
        nextId: index >= 0 ? order[index + 1] : undefined,
      };
    },
    update(next: readonly SavedCitySlot[], lastEnteredId?: string) {
      const remaining = new Map(next.map((city) => [city.id, city]));
      cities = [
        ...cities.flatMap(({ id }) => {
          const city = remaining.get(id);
          remaining.delete(id);
          return city ? [city] : [];
        }),
        ...remaining.values(),
      ];
      if (
        selectedId === NEW_CITY_SITE_ID ||
        cities.some((city) => city.id === selectedId)
      )
        return;
      const compatible = next.filter((city) =>
        isAutosaveGeneratorCompatible(city.metadata),
      );
      const fallback =
        compatible.find((city) => city.id === lastEnteredId) ??
        compatible.reduce<SavedCitySlot | undefined>(
          (latest, city) =>
            !latest || city.updatedAt > latest.updatedAt ? city : latest,
          undefined,
        );
      selectedId = fallback?.id ?? NEW_CITY_SITE_ID;
    },
    select(id: string) {
      if (id === NEW_CITY_SITE_ID) {
        selectedId = id;
        return undefined;
      }
      const city = cities.find((candidate) => candidate.id === id);
      if (city) selectedId = id;
      return city;
    },
  };
}
