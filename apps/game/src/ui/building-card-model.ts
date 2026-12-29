/** buildingCardModel: what the card of a building shows, from a registry of rows. */
// spec: 39#состав
import type { BuildingInfo } from "@vgdev/shared";

import catalog from "../../../../assets/buildings/catalog.json";
import { buildingCatalogEntry } from "../render/building-catalog";
import { infoLayer } from "../render/info-layers/registry";
import type { UI_STRINGS } from "./strings";

export type BuildingCardStrings = (typeof UI_STRINGS)[
  | "en"
  | "ru"]["buildingCard"];

export type BuildingCardBlockId =
  "general" | "housing" | "business" | "service";

/** Catalog numbers of a building; a missing one hides its row. */
interface BuildingData {
  floors?: number;
  residents?: Readonly<Record<string, number>>;
  workers?: Readonly<Record<string, number>>;
  capacity?: { students?: number };
}

interface RowContext {
  info: BuildingInfo;
  category: string;
  data: BuildingData;
  strings: BuildingCardStrings;
}

interface RowDefinition {
  id: string;
  block: BuildingCardBlockId;
  /** Information layer the row opens; ignored while the layer does not exist. */
  layerId?: string;
  label(strings: BuildingCardStrings): string;
  /** `undefined` hides the row: unknown values are never shown as zeros. */
  value(context: RowContext): string | undefined;
}

export interface BuildingCardRow {
  id: string;
  label: string;
  value: string;
  layerId?: string;
}

export interface BuildingCardModel {
  name: string;
  thumbnail?: string;
  explanation?: string;
  blocks: readonly {
    id: BuildingCardBlockId;
    title?: string;
    rows: readonly BuildingCardRow[];
  }[];
  /** A building placed by hand or a city service is demolished after a question. */
  confirmDemolish: boolean;
}

/** `total: first 10, second 5`, or `undefined` without a positive number. */
function breakdown(
  values: Readonly<Record<string, number>> | undefined,
  names: Readonly<Record<string, string>>,
): string | undefined {
  const parts = Object.entries(values ?? {}).filter(([, count]) => count > 0);
  if (parts.length === 0) return undefined;
  const total = parts.reduce((sum, [, count]) => sum + count, 0);
  const detail = parts
    .map(([key, count]) => `${names[key] ?? key} ${count}`)
    .join(", ");
  return `${total}: ${detail}`;
}

/** Later mechanics add a row here. */
const ROWS: readonly RowDefinition[] = [
  {
    id: "category",
    block: "general",
    label: (strings) => strings.category,
    value: ({ category, strings }) => {
      const [group, level] = category.split("/");
      const name = (strings.categories as Record<string, string>)[group];
      const detail = (strings.levels as Record<string, string>)[level];
      return name && detail ? `${name} · ${detail}` : name;
    },
  },
  {
    id: "floors",
    block: "general",
    label: (strings) => strings.floors,
    value: ({ data }) => (data.floors ? String(data.floors) : undefined),
  },
  {
    id: "origin",
    block: "general",
    layerId: "zones",
    label: (strings) => strings.origin,
    value: ({ info, strings }) => (info.auto ? strings.grown : strings.manual),
  },
  {
    id: "residents-capacity",
    block: "housing",
    label: (strings) => strings.capacity,
    value: ({ data, strings }) => breakdown(data.residents, strings.income),
  },
  {
    id: "job-capacity",
    block: "business",
    label: (strings) => strings.jobCapacity,
    value: ({ category, data, strings }) =>
      category.startsWith("civic/")
        ? undefined
        : breakdown(data.workers, strings.education),
  },
  {
    id: "student-capacity",
    block: "service",
    label: (strings) => strings.studentCapacity,
    value: ({ data }) =>
      data.capacity?.students ? String(data.capacity.students) : undefined,
  },
];

const BLOCKS: readonly BuildingCardBlockId[] = [
  "general",
  "housing",
  "business",
  "service",
];

const DATA = new Map(
  (catalog.buildings as (BuildingData & { id: string })[]).map((building) => [
    building.id,
    building,
  ]),
);

export function buildingCardModel(
  info: BuildingInfo,
  strings: BuildingCardStrings,
): BuildingCardModel {
  const entry = buildingCatalogEntry(info.assetId);
  const category: string = entry?.category ?? "";
  // The catalog has no Russian names yet (52, Q111).
  const name = entry?.name?.en ?? info.assetId;
  const confirmDemolish = !info.auto || category.startsWith("civic/");
  if (category.startsWith("filler/")) {
    return { name, explanation: strings.filler, blocks: [], confirmDemolish };
  }
  const context: RowContext = {
    info,
    category,
    data: DATA.get(info.assetId) ?? {},
    strings,
  };
  const blocks = BLOCKS.flatMap((id) => {
    const rows = ROWS.filter((row) => row.block === id).flatMap(
      (row): BuildingCardRow[] => {
        const value = row.value(context);
        if (value === undefined) return [];
        return [
          {
            id: row.id,
            label: row.label(strings),
            value,
            ...(row.layerId && infoLayer(row.layerId)
              ? { layerId: row.layerId }
              : {}),
          },
        ];
      },
    );
    if (rows.length === 0) return [];
    return [{ id, ...(id === "general" ? {} : { title: strings[id] }), rows }];
  });
  return { name, thumbnail: entry?.thumbnail, blocks, confirmDemolish };
}
