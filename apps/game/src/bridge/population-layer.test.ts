import { expect, it } from "vitest";
import {
  populationValue,
  populationSummary,
  type LayerPeople,
} from "./population-layer";
import {
  QUALITY_PALETTE,
  QUANTITY_PALETTE,
  infoLayer,
} from "../render/info-layers/registry";
import { layerTileColors } from "../render/info-layers/mini-map-field";

const home: LayerPeople = {
  origin: [-16, 0],
  residents: [
    [1, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 3],
  ],
  ratings: [0, 50, 100],
  school: null,
  capacity: 0,
  levels: [true, false, false],
  coverage: [0.5, 0, 0],
  waiting: 0,
  enrolled: 0,
};

it("uses residents, not capacity, and leaves unavailable levels white", () => {
  expect(populationValue("satisfaction", home)).toBe(65);
  expect(populationValue("income", home)).toBe(192);
  expect(populationValue("education", home)).toBe(192);
  expect(populationValue("schools", home)).toBe(128);
  expect(populationValue("higher-education", home)).toBe(0);
  expect(
    populationValue("higher-education", {
      ...home,
      levels: [true, true, true],
      coverage: [0, 1, 0.5],
    }),
  ).toBe(65);
  expect(
    populationValue("schools", {
      ...home,
      school: 0,
      capacity: 20,
      enrolled: 20,
      waiting: 4,
    }),
  ).toBe(255);
  expect(populationValue("schools", { ...home, coverage: null })).toBe(0);
  expect(
    populationValue("income", { ...home, residents: [[0, 0, 0, 0]] }),
  ).toBe(0);
  const colors = layerTileColors(infoLayer("income")!, {
    cx: -1,
    cz: 0,
    buildings: Int32Array.of(-16, 0, 192).buffer,
  });
  expect(colors?.[3]).toBe(255);
  expect(colors?.[7]).toBe(0);
});

it("uses city-wide counts even when the camera sees no homes", () => {
  const data = new Float64Array(44);
  data.set([1, 2, 3, 4, 0, 0, 0, 0, 8, 10, 20, 1, 2, 3, 40, 50, 10], 27);
  expect(populationSummary("education", data)).toEqual([70]);
  expect(populationSummary("income", data)).toEqual([40, 10]);
  expect(populationSummary("schools", data)).toEqual([8, 1]);
  expect(populationSummary("higher-education", data)).toEqual([30, 5]);
});

// Machado et al. (2009), severity 1.0 in linear RGB. Check all pairs, not
// only neighbours: the endpoints also need to remain distinct.
it("keeps both five-step palettes distinct under protanopia and deuteranopia", () => {
  const matrices = [
    [
      [0.152286, 1.052583, -0.204868],
      [0.114503, 0.786281, 0.099216],
      [-0.003882, -0.048116, 1.051998],
    ],
    [
      [0.367322, 0.860646, -0.227968],
      [0.280085, 0.672501, 0.047413],
      [-0.01182, 0.04294, 0.968881],
    ],
  ];
  const simulate = (hex: string, m: number[][]) => {
    const lin = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
    return m
      .map((row) => row.reduce((v, c, i) => v + c * lin[i], 0))
      .map((n) =>
        Math.round(
          255 *
            Math.min(
              1,
              Math.max(
                0,
                n <= 0.0031308 ? 12.92 * n : 1.055 * n ** (1 / 2.4) - 0.055,
              ),
            ),
        ),
      );
  };
  for (const palette of [QUALITY_PALETTE, QUANTITY_PALETTE]) {
    for (const matrix of matrices) {
      const rgb = palette.map((hex) => simulate(hex, matrix));
      for (const [i, a] of rgb.entries())
        for (const b of rgb.slice(i + 1)) {
          expect(Math.hypot(...a.map((v, j) => v - b[j]))).toBeGreaterThan(30);
        }
    }
  }
});
