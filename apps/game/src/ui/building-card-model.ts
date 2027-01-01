/** buildingCardModel: what the card of a building shows, from a registry of rows. */
// spec: 39#состав
import {
  sum,
  educationCounts,
  splitTotal,
  distribution,
} from "../population-display";
import { GAME_CONSTANTS, type BuildingInfo } from "@vgdev/shared";

import catalog from "../../../../assets/buildings/catalog.json";
import { buildingCatalogEntry } from "../render/building-catalog";
import { infoLayer } from "../render/info-layers/registry";
import type { UI_STRINGS } from "./strings";

export type BuildingCardStrings = (typeof UI_STRINGS)[
  "en" | "ru"]["buildingCard"];

export type BuildingCardBlockId =
  "general" | "housing" | "business" | "service";

/** Catalog numbers of a building; a missing one hides its row. */
interface BuildingData {
  floors?: number;
  utilities?: {
    power_kw?: number;
    water_m3_day?: number;
    waste_kg_day?: number;
  };
  residents?: Readonly<Record<string, number>>;
  workers?: Readonly<Record<string, number>>;
  capacity?: { students?: number };
}

interface RowContext {
  info: BuildingInfo;
  category: string;
  data: BuildingData;
  strings: BuildingCardStrings;
  placement?: boolean;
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

type People = NonNullable<BuildingInfo["population"]>;
type Reason = People["ratings"][number]["reasons"][number];

function reasons(p: People, counts: number[], strings: BuildingCardStrings) {
  // Use only populated income groups. A shared factor gets one line, ranked by
  // its weighted loss, preserving the core's order for ties.
  const byFactor = new Map<
    Reason["factor"],
    {
      loss: number;
      weight: number;
      value: number;
      coverage: number;
      estimated: boolean;
    }
  >();
  p.ratings.forEach((rating, i) => {
    if (!counts[i]) return;
    for (const r of rating.reasons) {
      const item = byFactor.get(r.factor) ?? {
        loss: 0,
        weight: 0,
        value: 0,
        coverage: 0,
        estimated: false,
      };
      item.loss += counts[i] * r.loss;
      item.weight += counts[i];
      item.value += counts[i] * r.value;
      item.coverage += counts[i] * r.coverage;
      item.estimated ||= r.estimated;
      byFactor.set(r.factor, item);
    }
  });
  return [...byFactor]
    .sort((a, b) => b[1].loss - a[1].loss)
    .slice(0, 3)
    .map(([factor, r]) => {
      const value = r.value / r.weight;
      const minutes =
        (r.estimated ? "≈" : "") + Math.round(value) + " " + strings.minutes;
      const percent = Math.round((r.coverage / r.weight) * 100);
      let detail: string;
      switch (factor) {
        case "street":
        case "employment":
          detail = Math.round(value * 100) + "%";
          break;
        case "commute":
          detail = value ? minutes : strings.noTrip;
          break;
        case "shopping":
        case "education":
          detail =
            (percent ? minutes + " · " : "") +
            strings.covered +
            " " +
            percent +
            "%";
          break;
        case "decor":
          detail = String(Math.round(value * 10) / 10);
          break;
      }
      return {
        id: "reason-" + factor,
        label: strings.reason[factor],
        value: detail,
        layerId:
          factor === "commute" || factor === "street"
            ? "traffic"
            : factor === "education"
              ? "schools"
              : "satisfaction",
      };
    });
}

function liveRows(
  { info, strings: s, data }: RowContext,
  block: BuildingCardBlockId,
): BuildingCardRow[] {
  const p = info.population;
  if (!p) return [];
  const w = p.work;
  const rows: BuildingCardRow[] = [];
  if (block === "housing" && data.residents) {
    const counts = p.residents.map(sum);
    const units = sum(counts);
    const total = Math.round(units / GAME_CONSTANTS.population.fixedPointScale);
    const detail = distribution(
      [s.income.low, s.income.medium, s.income.high],
      splitTotal(counts, total),
    );
    rows.push({
      id: "residents",
      label: s.residents,
      value:
        total +
        " / " +
        sum(Object.values(data.residents)) +
        (detail ? " · " + detail : ""),
      layerId: "income",
    });
    if (total) {
      const rating = sum(p.ratings.map((r, i) => r.shown * counts[i])) / units;
      rows.push(
        {
          id: "education",
          label: s.schooling,
          value: distribution(
            s.qualifications,
            splitTotal(educationCounts(p.residents), 100),
            "%",
          ),
          layerId: "education",
        },
        {
          id: "satisfaction",
          label: s.satisfaction,
          value: Math.round(rating) + "/100",
          layerId: "satisfaction",
        },
        ...reasons(p, counts, s),
      );
    }
  }
  if (block === "business" && w && sum(p.jobs)) {
    rows.push({
      id: "jobs",
      label: s.jobs,
      value: sum(w.occupied) + " / " + sum(p.jobs),
    });
    const missing = s.qualifications.map(() => 0);
    w.short.forEach((short, i) => {
      if (short)
        missing[p.required[i]] += Math.max(0, p.jobs[i] - w.occupied[i]);
    });
    if (sum(missing))
      rows.push({
        id: "shortage",
        label: s.shortage,
        value: distribution([s.any, ...s.qualifications.slice(1)], missing),
        layerId: "education",
      });
  }
  if (
    block === "service" &&
    p.school !== null &&
    w &&
    data.capacity?.students
  ) {
    const layerId = p.school === 0 ? "schools" : "higher-education";
    rows.push(
      {
        id: "students",
        label: s.studentCapacity,
        value: w.enrolled + " / " + data.capacity.students,
        layerId,
      },
      { id: "waiting", label: s.waiting, value: String(w.waiting), layerId },
    );
    if (w.enrolled)
      rows.push({
        id: "study-time",
        label: s.trip,
        value:
          (w.estimated ? "≈" : "") + Math.round(w.minutes) + " " + s.minutes,
        layerId,
      });
  }
  return rows;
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
    id: "utilities",
    block: "general",
    label: (s) => s.resources,
    value: ({ data }) => {
      const v = data.utilities;
      if (!v) return undefined;
      return (
        [
          v.power_kw != null ? v.power_kw + " kW" : null,
          v.water_m3_day != null ? v.water_m3_day + " m³/d" : null,
          v.waste_kg_day != null ? v.waste_kg_day + " kg/d" : null,
        ]
          .filter(Boolean)
          .join(" · ") || undefined
      );
    },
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
    value: ({ category, data, strings, info, placement }) =>
      info.population?.work || (!placement && category.startsWith("civic/"))
        ? undefined
        : breakdown(data.workers, strings.education),
  },
  {
    id: "student-capacity",
    block: "service",
    label: (strings) => strings.studentCapacity,
    value: ({ data, info }) =>
      !info.population?.work && data.capacity?.students
        ? String(data.capacity.students)
        : undefined,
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
  placement = false,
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
    placement,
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
    rows.push(...liveRows(context, id));
    if (rows.length === 0) return [];
    return [{ id, ...(id === "general" ? {} : { title: strings[id] }), rows }];
  });
  return { name, thumbnail: entry?.thumbnail, blocks, confirmDemolish };
}
