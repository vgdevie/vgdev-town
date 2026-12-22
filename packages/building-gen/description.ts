import type { PropHeading } from "../../assets/props/catalog.mts";
import type { MassDimensions } from "./mass.js";

export type Pitch = "low" | "medium" | "steep";
export type Roof =
  | {
      readonly type: "flat";
      readonly material: string;
      readonly parapet_px?: number;
    }
  | {
      readonly type: "gable";
      readonly material: string;
      readonly ridge_axis: "x" | "z";
      readonly pitch: Pitch;
      readonly overhang_px?: number;
    }
  | {
      readonly type: "shed";
      readonly material: string;
      readonly slope_dir: "n" | "e" | "s" | "w";
      readonly pitch: Pitch;
      readonly overhang_px?: number;
    }
  | {
      readonly type: "hip";
      readonly material: string;
      readonly pitch: Pitch;
      readonly overhang_px?: number;
    }
  | {
      readonly type: "pyramid";
      readonly material: string;
      readonly pitch: Pitch;
      readonly overhang_px?: number;
    }
  | {
      readonly type: "mansard";
      readonly material: string;
      readonly pitch: Pitch;
      readonly overhang_px?: number;
    }
  | {
      readonly type: "sawtooth";
      readonly material: string;
      readonly ridge_axis: "x" | "z";
      readonly pitch: Pitch;
      readonly count: number;
    };

export type FacadeSide = "n" | "e" | "s" | "w";

export interface BuildingMass extends MassDimensions {
  readonly id: string;
  readonly roof: Roof;
  /** Per-side facades of this mass; sides not listed use the building facades. */
  readonly facades?: Readonly<Partial<Record<FacadeSide, Facade>>>;
}

export interface Facade {
  readonly source?: "baked";
  readonly material?: string;
  readonly pattern?: string;
  /** Extra pattern letters mapped to facade module ids. */
  readonly modules?: Readonly<Record<string, string>>;
  readonly bay_width_px?: number;
  readonly ground_floor?: {
    readonly kind: "plain" | "entrance" | "shopfront" | "garage" | "arcade";
    readonly pattern?: string;
    readonly recess_px?: number;
    readonly belt_height_px?: number;
    readonly pilasters?: {
      readonly material: string;
      readonly width_px: number;
      readonly projection_px: number;
      readonly spacing_px: number;
    };
  };
  readonly window_module?: string;
  readonly door_module?: string;
  readonly cornice?: string;
  readonly copy_of?: "n" | "e" | "s" | "w";
  readonly mirror_of?: "n" | "e" | "s" | "w";
  readonly simplify?: boolean;
  readonly balconies?: {
    readonly module: string;
    readonly floors: readonly number[];
    readonly bays: readonly number[];
  };
  readonly inferred?: boolean;
}

export interface BuildingSocket {
  readonly id: string;
  readonly mass: string;
  readonly on:
    "roof" | "facade_n" | "facade_e" | "facade_s" | "facade_w" | "ground";
  readonly tags: readonly string[];
  readonly prop?: {
    readonly asset: string;
    readonly at_px?: readonly [x: number, z: number];
    readonly heading?: PropHeading;
    readonly height_px?: number;
  };
}

export interface BuildingAwning {
  readonly kind: "awning";
  readonly facade: "n" | "e" | "s" | "w";
  readonly bays: readonly number[];
  readonly floor: number;
  readonly material: string;
  /** Limits the awning to one mass; otherwise every mass facing the side gets it. */
  readonly mass?: string;
}

export interface BuildingRoofUnit {
  readonly kind: "roof_unit";
  readonly mass: string;
  readonly rect_px: readonly [
    x: number,
    z: number,
    width: number,
    depth: number,
  ];
  readonly height_px: number;
}

export interface BuildingSign {
  readonly kind: "sign";
  readonly facade: "n" | "e" | "s" | "w";
  readonly bay: number;
  readonly floor: number;
  readonly texture_request: string;
}

export type BuildingDetail = BuildingAwning | BuildingSign | BuildingRoofUnit;

export type ParkingVehicleClass = "car" | "truck" | "bus";

export interface LotSurface {
  readonly material: string;
  readonly rect_px: readonly [
    x: number,
    z: number,
    width: number,
    depth: number,
  ];
}

export interface LotTree {
  readonly kind: "tree";
  readonly id: string;
  readonly cell: readonly [x: number, z: number];
}

export interface LotCatalogProp {
  readonly kind: "prop";
  readonly id: string;
  readonly asset: string;
  readonly cell: readonly [x: number, z: number];
  readonly heading?: PropHeading;
}

export interface LotParking {
  readonly kind: "parking";
  readonly id: string;
  readonly cells: readonly [x: number, z: number, width: number, depth: number];
  readonly vehicle_class: ParkingVehicleClass;
  readonly aisle: "n" | "e" | "s" | "w";
  readonly occupancy?: number;
}

export interface BuildingLot {
  readonly ground: string;
  readonly surfaces: readonly LotSurface[];
  readonly props: readonly (LotTree | LotParking | LotCatalogProp)[];
}

export interface BuildingDescription {
  readonly id: string;
  readonly footprint_tiles: readonly [width: number, depth: number];
  readonly masses: readonly BuildingMass[];
  readonly facades: Readonly<Record<"n" | "e" | "s" | "w", Facade>>;
  readonly details: readonly BuildingDetail[];
  readonly sockets: readonly BuildingSocket[];
  readonly lot?: BuildingLot;
  readonly colors: Readonly<
    Record<string, { readonly palette?: number; readonly sample?: string }>
  >;
}
