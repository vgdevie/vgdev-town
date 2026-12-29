import { describe, expect, it } from "vitest";
import type { BuildingInfo } from "@vgdev/shared";

import { buildingCardModel } from "./building-card-model";
import { UI_STRINGS } from "./strings";

const strings = UI_STRINGS.ru.buildingCard;

function model(assetId: string, auto = true) {
  const info: BuildingInfo = {
    origin: [3, 4],
    assetId,
    size: [1, 1],
    rotation: 0,
    baseHeight: 0,
    auto,
  };
  return buildingCardModel(info, strings);
}

const blocks = (value: ReturnType<typeof model>) =>
  value.blocks.map((block) => block.id);
const rows = (value: ReturnType<typeof model>) =>
  value.blocks.flatMap((block) => block.rows);

describe("buildingCardModel", () => {
  it("shows both blocks of a mixed building with capacity, not residents", () => {
    const card = model("core:building/urlovska_tower_22");
    expect(blocks(card)).toEqual(["general", "housing", "business"]);
    const capacity = rows(card).find((row) => row.id === "residents-capacity");
    expect(capacity).toMatchObject({
      label: "Вместимость",
      value: "600: средний доход 400, высокий доход 200",
    });
    expect(card.confirmDemolish).toBe(false);
  });

  it("asks before demolishing a building placed by hand or a service", () => {
    expect(model("core:building/urlovska_tower_22", false)).toMatchObject({
      confirmDemolish: true,
    });
    const school = model("core:building/school_large");
    expect(school.confirmDemolish).toBe(true);
    expect(blocks(school)).toEqual(["general", "service"]);
  });

  it("links only the origin row to a layer and hides unknown values", () => {
    const card = model("core:building/urlovska_tower_22");
    expect(rows(card).filter((row) => row.layerId)).toEqual([
      expect.objectContaining({ id: "origin", layerId: "zones" }),
    ]);
    for (const row of rows(card)) expect(row.value).not.toMatch(/^(0|—|-)$/);
  });

  it("shows a filler as a name and an explanation", () => {
    const card = model("core:filler/commercial_parking");
    expect(card).toMatchObject({ explanation: strings.filler, blocks: [] });
    expect(card.thumbnail).toBeUndefined();
  });

  it("keeps only the known rows of an unknown asset", () => {
    const card = model("core:building/unknown");
    expect(rows(card).map((row) => row.id)).toEqual(["origin"]);
  });
});
