import { isAutosaveGeneratorCompatible, type SavedCitySlot } from "../autosave";

export interface CitySelection {
  cities: readonly SavedCitySlot[];
  selected?: SavedCitySlot;
  previousId?: string;
  nextId?: string;
}

export function createCitySelection() {
  let cities: readonly SavedCitySlot[] = [];
  let selectedCityId: string | undefined;

  return {
    get snapshot(): CitySelection {
      const index = cities.findIndex((city) => city.id === selectedCityId);
      return {
        cities,
        selected: cities[index],
        previousId: cities[index - 1]?.id,
        nextId: cities[index + 1]?.id,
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
      if (cities.some((city) => city.id === selectedCityId)) return;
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
      selectedCityId = fallback?.id;
    },
    select(id: string) {
      const city = cities.find((candidate) => candidate.id === id);
      if (city) selectedCityId = id;
      return city;
    },
  };
}
