/** Gameplay fields of the building catalog used by zone growth in the simulation worker. */
import catalog from "../../../../assets/buildings/catalog.json";

interface CatalogBuilding {
  id: string;
  category: string;
  footprint: number[];
  status?: string;
  capacity?: { students?: number };
  growable?: boolean;
  influence?: { kind: string; radius_tiles?: number; strength?: number }[];
  income?: string[];
  residents?: { low?: number; medium?: number; high?: number };
  workers?: { low?: number; medium?: number; high?: number };
  trip_profile?: {
    residents?: number;
    jobs?: number;
    visitors?: number;
    freight?: number;
    vehicle_mix?: Record<string, number>;
  };
}

function byIncome(people?: { low?: number; medium?: number; high?: number }) {
  return [people?.low ?? 0, people?.medium ?? 0, people?.high ?? 0];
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
    homesByIncome: byIncome(building.residents),
    jobsByIncome: byIncome(building.workers),
    students: building.capacity?.students,
    decor: building.influence?.find((item) => item.kind === "decor"),
    tripProfile: building.trip_profile,
  }));
}

export const GROWTH_CATALOG_JSON = JSON.stringify(
  growthAssets(catalog.buildings),
);
