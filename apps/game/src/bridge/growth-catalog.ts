/** Gameplay fields of the building catalog used by zone growth in the simulation worker. */
import catalog from "../../../../assets/buildings/catalog.json";

interface CatalogBuilding {
  id: string;
  category: string;
  footprint: number[];
  status?: string;
  growable?: boolean;
  income?: string[];
  residents?: { medium?: number };
  workers?: { medium?: number };
  trip_profile?: {
    residents?: number;
    jobs?: number;
    visitors?: number;
    freight?: number;
    vehicle_mix?: Record<string, number>;
  };
}

export function growthAssets(buildings: readonly CatalogBuilding[]) {
  return buildings.map((building) => ({
    id: building.id,
    category: building.category,
    footprint: building.footprint,
    growable: building.growable ?? true,
    approved: building.status === "approved",
    income: building.income ?? [],
    residents: building.residents?.medium ?? 0,
    jobs: building.workers?.medium ?? building.trip_profile?.jobs ?? 0,
    tripProfile: building.trip_profile,
  }));
}

export const GROWTH_CATALOG_JSON = JSON.stringify(
  growthAssets(catalog.buildings),
);
