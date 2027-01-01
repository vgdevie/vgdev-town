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

it("explains a mixed home and persistent vacancies in both languages", () => {
  const info: BuildingInfo = {
    origin: [0, 0],
    assetId: "core:building/urlovska_tower_22",
    size: [6, 4],
    rotation: 0,
    baseHeight: 0,
    auto: true,
    population: {
      residents: [
        [0, 0, 0, 0],
        [0, 256, 0, 0],
        [0, 0, 256, 256],
      ],
      ratings: [
        { shown: 0, reasons: [] },
        {
          shown: 40,
          reasons: [
            {
              factor: "street",
              loss: 4,
              value: 0.6,
              coverage: 1,
              estimated: false,
            },
          ],
        },
        {
          shown: 70,
          reasons: [
            {
              factor: "commute",
              loss: 15,
              value: 24,
              coverage: 1,
              estimated: true,
            },
            {
              factor: "education",
              loss: 9,
              value: 17,
              coverage: 0.5,
              estimated: false,
            },
            {
              factor: "shopping",
              loss: 1,
              value: 8,
              coverage: 1,
              estimated: false,
            },
          ],
        },
      ],
      jobs: [2, 5, 6],
      required: [0, 1, 3],
      school: null,
      work: {
        occupied: [1, 5, 1],
        short: [false, false, true],
        enrolled: 0,
        waiting: 0,
        minutes: 0,
        estimated: false,
      },
    },
  };
  for (const s of [strings, UI_STRINGS.en.buildingCard]) {
    const list = rows(buildingCardModel(info, s));
    expect(
      list.filter((r) => r.id.startsWith("reason-")).map((r) => r.label),
    ).toEqual([s.reason.commute, s.reason.education, s.reason.street]);
    expect(list.find((r) => r.id === "reason-commute")?.value).toContain("≈24");
    expect(list.find((r) => r.id === "satisfaction")?.value).toBe("60/100");
    expect(list.find((r) => r.id === "shortage")?.value).toBe(
      s.qualifications[3] + " 5",
    );
    expect(
      list
        .find((r) => r.id === "education")
        ?.value.match(/\d+/g)
        ?.map(Number),
    ).toEqual([33, 34, 33]);
  }
});
