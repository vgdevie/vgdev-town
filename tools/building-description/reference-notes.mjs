import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import { PNG } from "pngjs";
import {
  ciede2000,
  nearestPaletteIndex,
  srgbToLab,
} from "../../packages/shared/color.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";
import notesSchema from "../../packages/shared/schemas/building-ref-notes.schema.json" with { type: "json" };

const validateNotes = new Ajv2020({ ownProperties: true }).compile(notesSchema);
const { building, grid } = GAME_CONSTANTS;
const sides = ["n", "e", "s", "w"];
const directionWords =
  /\b(north|east|south|west)\b|(?<!\p{L})(северн|восточн|южн|западн)\p{L}*/giu;
const directionSides = new Map([
  ["north", "n"],
  ["east", "e"],
  ["south", "s"],
  ["west", "w"],
  ["северн", "n"],
  ["восточн", "e"],
  ["южн", "s"],
  ["западн", "w"],
]);
const detailFields = new Map([
  ["awning", "details.awning"],
  ["canopy", "details.awning"],
  ["козырёк", "details.awning"],
  ["козырек", "details.awning"],
  ["навес", "details.awning"],
  ["roof_unit", "details.roof_unit"],
  ["sign", "details.sign"],
  ["pylon", "facades.ground_floor.pilasters"],
  ["pilaster", "facades.ground_floor.pilasters"],
  ["пилон", "facades.ground_floor.pilasters"],
  ["пилястра", "facades.ground_floor.pilasters"],
  ["parapet", "masses.roof.parapet_px"],
  ["парапет", "masses.roof.parapet_px"],
  ["balcony", "facades.balconies"],
  ["балкон", "facades.balconies"],
]);

export function parseReferenceNotes(bytes, warnings = []) {
  if (!bytes) return undefined;
  let notes;
  try {
    notes = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError))
      throw error;
    warnings.push(`Ignored invalid notes.json: ${error.message}`);
    return undefined;
  }
  if (notes && typeof notes === "object" && !Array.isArray(notes)) {
    for (const [index, mass] of (Array.isArray(notes.masses)
      ? notes.masses
      : []
    ).entries()) {
      if (!mass || typeof mass !== "object" || Array.isArray(mass)) continue;
      for (const field of ["real_floor_height_m", "ground_floor_height_m"]) {
        if (mass[field] !== null) continue;
        delete mass[field];
        warnings.push(
          `Ignored null optional numeric note at /masses/${index}/${field}.`,
        );
      }
    }
    for (const [index, detail] of (Array.isArray(notes.details)
      ? notes.details
      : []
    ).entries()) {
      if (
        !detail ||
        typeof detail !== "object" ||
        Array.isArray(detail) ||
        !Object.hasOwn(detail, "side") ||
        sides.includes(detail.side)
      ) {
        continue;
      }
      const side = detail.side;
      delete detail.side;
      warnings.push(
        `Ignored unknown note side at /details/${index}/side: ${JSON.stringify(side)}.`,
      );
    }
  }
  let valid = validateNotes(notes);
  // A bad gameplay suggestion must not discard the geometry notes.
  if (!valid && validateNotes.errors[0].instancePath.startsWith("/gameplay")) {
    const { instancePath, message } = validateNotes.errors[0];
    warnings.push(
      `Ignored invalid gameplay suggestion: ${instancePath} ${message}.`,
    );
    delete notes.gameplay;
    valid = validateNotes(notes);
  }
  if (!valid) {
    const { instancePath, message } = validateNotes.errors[0];
    warnings.push(
      `Ignored invalid notes.json: ${instancePath || "/"} ${message}.`,
    );
    return undefined;
  }
  return notes;
}

function inferredSides(assumptions) {
  return [
    ...new Set(
      assumptions.flatMap((text) => {
        const explicit = /(?:\bfacades?[.\s]+|фасад[.\s]+)([nesw])\b/iu.exec(
          text,
        );
        if (explicit) return [explicit[1].toLowerCase()];
        if (!/facade|façade|фасад/iu.test(text)) return [];
        // The first direction is the assumed facade, not the one it copies.
        const match = [...text.matchAll(directionWords)][0];
        return match
          ? [directionSides.get((match[1] ?? match[2]).toLowerCase())]
          : [];
      }),
    ),
  ];
}

function intersectionOverUnion([ax, az, aw, ad], [bx, bz, bw, bd]) {
  const width = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const depth = Math.max(0, Math.min(az + ad, bz + bd) - Math.max(az, bz));
  const overlap = width * depth;
  return overlap / (aw * ad + bw * bd - overlap);
}

function closestHeight(meters, heights) {
  const px = meters / grid.metersPerPixel;
  return heights.reduce((best, height) =>
    Math.abs(px - height) < Math.abs(px - best) ? height : best,
  );
}

function applyMassNotes(description, masses, warnings) {
  const candidates = masses.map((mass) => ({
    mass,
    rect: mass.bbox_m.map((meters) => meters / grid.metersPerPixel),
  }));
  const matched = new Set();
  for (const draft of description.masses) {
    let best;
    let score = 0;
    for (const { mass, rect } of candidates) {
      const overlap = intersectionOverUnion(draft.rect_px, rect);
      if (overlap > score) {
        best = mass;
        score = overlap;
      }
    }
    if (!best) continue;
    matched.add(best);
    if (best.floors !== draft.floors || best.roof.type !== draft.roof.type) {
      warnings.push(
        `Mass ${JSON.stringify(best.name)} vs ${draft.id}: notes ${best.floors} floor(s), ${best.roof.type}; shape ${draft.floors} floor(s), ${draft.roof.type}. Kept shape.`,
      );
    }
    if (best.real_floor_height_m !== undefined) {
      draft.floor_height_px = closestHeight(
        best.real_floor_height_m,
        building.allowedFloorHeightPixels,
      );
    }
    if (best.ground_floor_height_m !== undefined) {
      draft.ground_floor_height_px = closestHeight(
        best.ground_floor_height_m,
        building.allowedGroundFloorHeightPixels,
      );
    } else if (best.real_floor_height_m !== undefined) {
      draft.ground_floor_height_px = draft.floor_height_px;
    }
  }
  if (description.masses.length) {
    for (const mass of masses) {
      if (!matched.has(mass))
        warnings.push(
          `Notes mass ${JSON.stringify(mass.name)} did not match a shape mass.`,
        );
    }
  }
}

export function rgbOf(hex) {
  return hex
    .slice(1)
    .match(/../g)
    .map((part) => parseInt(part, 16));
}

export async function makeNotesOutputs(notes, description, warnings) {
  if (!notes) return {};
  const { main_facade, approximations = [], assumptions = [] } = notes;
  const inferred = inferredSides(assumptions);
  for (const side of inferred) description.facades[side].inferred = true;
  applyMassNotes(description, notes.masses ?? [], warnings);
  const facades = Object.fromEntries(
    sides.flatMap((side) => {
      if (!Object.hasOwn(notes.facades ?? {}, side)) return [];
      const { bays, ground_floor, notes: text } = notes.facades[side];
      return [[side, { bays, ground_floor, notes: text }]];
    }),
  );
  const details = (notes.details ?? []).map(
    ({ kind, mass, side, position_m, size_m, material }) => ({
      kind,
      mass,
      side,
      position_m,
      size_m,
      material,
      description_field: detailFields.get(kind.toLowerCase()),
    }),
  );
  const palette = PNG.sync.read(
    await readFile(new URL("../../assets/palette/core.png", import.meta.url)),
  ).data;
  const colorsByRole = new Map();
  for (const { role, hex, where } of notes.materials ?? []) {
    const { index, deltaE } = nearestPaletteIndex(palette, rgbOf(hex));
    const color = {
      hex,
      where,
      palette: index,
      deltaE2000: Number(deltaE.toFixed(6)),
    };
    const first = colorsByRole.get(role);
    if (first) (first.alternates ??= []).push(color);
    else colorsByRole.set(role, color);
  }
  return {
    notesHints: {
      main_facade,
      facades,
      details,
      inferred,
      approximations,
      assumptions,
    },
    notesColors: Object.fromEntries(colorsByRole),
  };
}

export function referenceColorWarning(role, rgb, notesColors) {
  if (!Object.hasOwn(notesColors ?? {}, role)) return undefined;
  const first = notesColors[role];
  const lab = srgbToLab(rgb);
  let closestHex;
  let closestDistance = Infinity;
  for (const { hex } of [first, ...(first.alternates ?? [])]) {
    const distance = ciede2000(lab, srgbToLab(rgbOf(hex)));
    if (distance <= building.bundleColorWarnDeltaE) return undefined;
    if (distance < closestDistance) {
      closestHex = hex;
      closestDistance = distance;
    }
  }
  return `Color ${role}: reference RGB [${rgb.join(",")}] differs from notes ${closestHex} by ${closestDistance.toFixed(6)} DeltaE2000. Kept reference sample.`;
}
