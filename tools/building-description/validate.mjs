import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import {
  propCatalogEntry,
  propFootprint,
} from "../../assets/props/catalog.mts";
import { lotSurfaceKind } from "../../packages/building-gen/lot-surface.ts";
import { roofPropPlacement } from "../../packages/building-gen/lot.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const shared = resolve(root, "packages/shared");
const constants = JSON.parse(
  await readFile(
    resolve(shared, "generated/building-validation-constants.json"),
    "utf8",
  ),
);
const codes = new Set(
  Object.keys(
    JSON.parse(
      await readFile(resolve(shared, "building-validation-codes.json"), "utf8"),
    ),
  ),
);
const descriptionSchema = JSON.parse(
  await readFile(
    resolve(shared, "schemas/building-description.schema.json"),
    "utf8",
  ),
);
const evidenceSchema = JSON.parse(
  await readFile(
    resolve(shared, "schemas/building-evidence.schema.json"),
    "utf8",
  ),
);
const criticSchema = JSON.parse(
  await readFile(
    resolve(shared, "schemas/building-critic.schema.json"),
    "utf8",
  ),
);
const ajv = new Ajv2020({
  allErrors: true,
  allowMatchingProperties: true,
  strict: true,
  strictRequired: false,
});
const validateDescriptionSchema = ajv.compile(descriptionSchema);
const validateEvidenceSchema = ajv.compile(evidenceSchema);
const validateCriticSchema = ajv.compile(criticSchema);
const sides = ["n", "e", "s", "w"];
const patternToken = /^([A-Z])(?:@([1-9][0-9]*))?(?:\*([1-9][0-9]*))?$/;
const builtInLetters = ["W", "D", "S", "G", "B", "A"];
const maxTokenWidth = 64;

function pointer(path) {
  return path.replace(/~/g, "~0").replace(/\//g, "~1");
}

function codeForPath(path) {
  if (path === "/id") return "INVALID_ID";
  if (path.startsWith("/masses/")) {
    if (path.endsWith("/id")) return "INVALID_MASS_ID";
    if (path.includes("/roof")) return "INVALID_ROOF";
    return "INVALID_MASS_BOUNDS";
  }
  if (path === "/facades") return "INVALID_FACADE_REFERENCE";
  if (path.startsWith("/facades/")) {
    if (path.includes("/balconies")) return "INVALID_BALCONY";
    return "INVALID_PATTERN";
  }
  if (path.startsWith("/details/")) return "INVALID_DETAIL";
  if (path.startsWith("/sockets/")) return "INVALID_SOCKET";
  if (path === "/lot" || path.startsWith("/lot/")) return "INVALID_LOT";
  if (path.startsWith("/confidence")) return "INVALID_CONFIDENCE";
  if (path.startsWith("/colors")) return "INVALID_COLOR_REFERENCE";
  return "SCHEMA_VALIDATION_FAILED";
}

function schemaIssues(validator, value, rootPath = "") {
  if (validator(value)) return [];
  const errors = validator.errors ?? [];
  const unionPaths = errors
    .filter((error) => error.keyword === "oneOf")
    .map((error) => error.instancePath);
  const issues = [];
  for (const error of errors) {
    if (
      error.keyword !== "oneOf" &&
      unionPaths.some(
        (path) =>
          error.instancePath === path ||
          error.instancePath.startsWith(`${path}/`),
      )
    ) {
      continue;
    }
    let path = error.instancePath;
    const missingProperty =
      error.keyword === "required" ? error.params.missingProperty : undefined;
    if (error.keyword === "required") {
      path += `/${pointer(error.params.missingProperty)}`;
    } else if (error.keyword === "additionalProperties") {
      path += `/${pointer(error.params.additionalProperty)}`;
    }
    path = `${rootPath}${path}`;
    let code = codeForPath(path);
    if (
      path.startsWith("/facades/") &&
      error.keyword === "oneOf" &&
      error.instancePath === path
    ) {
      const facadePath = path.split("/").slice(1);
      const facade = facadePath.reduce(
        (current, part) => current?.[part],
        value,
      );
      if (facade?.copy_of && facade?.mirror_of) {
        code = "INVALID_FACADE_REFERENCE";
      } else if (
        errors.some(
          (branchError) =>
            branchError.instancePath.startsWith(`${path}/balconies/`) ||
            branchError.instancePath === `${path}/balconies`,
        )
      ) {
        code = "INVALID_BALCONY";
      }
    }
    if (
      path.startsWith("/facades/") &&
      error.keyword === "required" &&
      error.instancePath === "/facades" &&
      ["n", "e", "s", "w"].includes(missingProperty)
    ) {
      code = "INVALID_FACADE_REFERENCE";
    }
    const message =
      error.keyword === "oneOf"
        ? "does not match any permitted object variant"
        : (error.message ?? "is invalid");
    issues.push({
      code: codes.has(code) ? code : "SCHEMA_VALIDATION_FAILED",
      path,
      message,
    });
  }
  return issues;
}

function stableIssues(issues) {
  const unique = new Map();
  for (const issue of issues) {
    unique.set(`${issue.path}\0${issue.code}\0${issue.message}`, issue);
  }
  const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  return [...unique.values()].sort(
    (left, right) =>
      compare(left.path, right.path) ||
      compare(left.code, right.code) ||
      compare(left.message, right.message),
  );
}

function parsePattern(pattern, facade, bayWidth) {
  if (typeof pattern !== "string" || pattern.trim() !== pattern) return;
  const tokens = pattern.split(" ");
  if (tokens.some((token) => !token)) return;
  const widths = [];
  for (const token of tokens) {
    const match = patternToken.exec(token);
    if (!match) return;
    const letter = match[1];
    if (!builtInLetters.includes(letter) && !facade.modules?.[letter]) return;
    const width = match[2] === undefined ? bayWidth : Number(match[2]);
    const repeat = match[3] === undefined ? 1 : Number(match[3]);
    if (repeat > 64 || width > maxTokenWidth) return;
    for (let index = 0; index < repeat; index += 1) widths.push(width);
  }
  return widths;
}
function confidencePathExists(description, path) {
  const parts = path.split(".");
  let current = description;
  if (parts[0] === "masses" && parts.length > 1) {
    current = description.masses.find((mass) => mass.id === parts[1]);
    parts.splice(0, 2);
  }
  for (const part of parts) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.hasOwn(current, part)
    ) {
      return false;
    }
    current = current[part];
  }
  return true;
}

function rectsOverlap([ax, az, aw, ad], [bx, bz, bw, bd]) {
  return ax < bx + bw && bx < ax + aw && az < bz + bd && bz < az + ad;
}

export function parkingStallCells(vehicleClass) {
  const building = constants.building;
  if (vehicleClass === "car") return building.parkingCarStallCells;
  if (vehicleClass === "truck") return building.parkingTruckStallCells;
  return building.parkingBusStallCells;
}

function lotIssues(description, error) {
  const lot = description.lot;
  const tilePixels = constants.grid.texturePixelsPerTile;
  const cellPixels = tilePixels / constants.building.lotCellsPerTile;
  const [footprintWidth, footprintDepth] = description.footprint_tiles.map(
    (tiles) => tiles * tilePixels,
  );
  const insideFootprint = ([x, z, width, depth]) =>
    x + width <= footprintWidth && z + depth <= footprintDepth;
  const checkMaterial = (material, path) => {
    if (!Object.hasOwn(description.colors, material)) {
      error("INVALID_LOT", path, `material "${material}" has no colors entry`);
    }
  };
  checkMaterial(lot.ground, "/lot/ground");
  for (const [index, surface] of lot.surfaces.entries()) {
    const path = `/lot/surfaces/${index}`;
    checkMaterial(surface.material, `${path}/material`);
    if (!insideFootprint(surface.rect_px)) {
      error(
        "INVALID_LOT",
        `${path}/rect_px`,
        "surface must lie entirely inside footprint_tiles",
      );
    }
  }
  const occupied = description.masses.map((mass) => ({
    rect: mass.rect_px,
    label: `mass "${mass.id}"`,
  }));
  const propIds = new Set();
  for (const [index, prop] of lot.props.entries()) {
    const path = `/lot/props/${index}`;
    if (propIds.has(prop.id)) {
      error("INVALID_LOT", `${path}/id`, "lot prop id must be unique");
    }
    propIds.add(prop.id);
    let cells;
    if (prop.kind === "prop") {
      const entry = propCatalogEntry(prop.asset);
      if (!entry) {
        error(
          "INVALID_LOT",
          `${path}/asset`,
          `unknown prop asset "${prop.asset}"`,
        );
        continue;
      }
      cells = [...prop.cell, ...propFootprint(entry, prop.heading ?? "n")];
    } else {
      cells = prop.kind === "tree" ? [...prop.cell, 1, 1] : prop.cells;
    }
    const rect = cells.map((value) => value * cellPixels);
    const field = prop.kind === "parking" ? "cells" : "cell";
    if (!insideFootprint(rect)) {
      error(
        "INVALID_LOT",
        `${path}/${field}`,
        "lot prop must lie entirely inside footprint_tiles",
      );
      continue;
    }
    if (prop.kind === "parking") {
      const [stallWidth, stallLength] = parkingStallCells(prop.vehicle_class);
      const alongZ = prop.aisle === "n" || prop.aisle === "s";
      const length = alongZ ? prop.cells[3] : prop.cells[2];
      const width = alongZ ? prop.cells[2] : prop.cells[3];
      if (length !== stallLength || width % stallWidth !== 0) {
        error(
          "INVALID_LOT",
          `${path}/cells`,
          `${prop.vehicle_class} parking needs stalls of ${stallWidth}×${stallLength} cells: length ${stallLength} across the aisle side and width divisible by ${stallWidth}`,
        );
      }
    }
    const conflict = occupied.find((other) => rectsOverlap(rect, other.rect));
    if (conflict) {
      error(
        "INVALID_LOT",
        `${path}/${field}`,
        `lot prop overlaps ${conflict.label}`,
      );
    }
    occupied.push({ rect, label: `lot prop "${prop.id}"` });
  }
  parkingAccessIssues(
    description,
    cellPixels,
    footprintWidth,
    footprintDepth,
    error,
  );
}

function parkingAccessIssues(
  description,
  cellPixels,
  footprintWidth,
  footprintDepth,
  error,
) {
  const lot = description.lot;
  const parkings = lot.props
    .map((prop, index) => ({ prop, index }))
    .filter(({ prop }) => prop.kind === "parking");
  if (parkings.length === 0) return;
  const inside = (x, z) =>
    x >= 0 && z >= 0 && x < footprintWidth && z < footprintDepth;
  if (
    parkings.some(({ prop }) => {
      const [x, z, width, depth] = prop.cells.map((v) => v * cellPixels);
      return !inside(x, z) || !inside(x + width - 1, z + depth - 1);
    })
  ) {
    return;
  }
  const fill = (grid, [x, z, width, depth], value) => {
    for (
      let row = Math.max(0, z);
      row < Math.min(footprintDepth, z + depth);
      row++
    ) {
      grid.fill(
        value,
        row * footprintWidth + Math.max(0, x),
        row * footprintWidth + Math.min(footprintWidth, x + width),
      );
    }
  };
  const drivable = new Uint8Array(footprintWidth * footprintDepth);
  fill(
    drivable,
    [0, 0, footprintWidth, footprintDepth],
    lotSurfaceKind(lot.ground) === "asphalt" ? 1 : 0,
  );
  for (const surface of lot.surfaces) {
    fill(
      drivable,
      surface.rect_px,
      lotSurfaceKind(surface.material) === "asphalt" ? 1 : 0,
    );
  }
  for (const mass of description.masses) fill(drivable, mass.rect_px, 0);
  const propRects = lot.props.map((prop) => {
    if (prop.kind === "parking") return prop.cells;
    if (prop.kind === "tree") return [...prop.cell, 1, 1];
    const entry = propCatalogEntry(prop.asset);
    return (
      entry && [...prop.cell, ...propFootprint(entry, prop.heading ?? "n")]
    );
  });
  for (const rect of propRects) {
    if (rect)
      fill(
        drivable,
        rect.map((v) => v * cellPixels),
        0,
      );
  }
  for (const { prop, index } of parkings) {
    const [x, z, width, depth] = prop.cells.map((v) => v * cellPixels);
    const band = {
      s: [x, z - cellPixels, width, cellPixels],
      n: [x, z + depth, width, cellPixels],
      w: [x - cellPixels, z, cellPixels, depth],
      e: [x + width, z, cellPixels, depth],
    }[prop.aisle];
    if (!inside(band[0], band[1])) continue;
    const path = `/lot/props/${index}/cells`;
    const seeds = [];
    for (let row = band[1]; row < band[1] + band[3]; row++) {
      for (let column = band[0]; column < band[0] + band[2]; column++) {
        seeds.push(row * footprintWidth + column);
      }
    }
    if (seeds.some((pixel) => !drivable[pixel])) {
      error(
        "INVALID_LOT",
        path,
        `parking "${prop.id}" must touch the footprint edge on its aisle side "${prop.aisle}" or have an asphalt aisle ${cellPixels} px wide along that side`,
      );
      continue;
    }
    const seen = new Uint8Array(drivable.length);
    for (const pixel of seeds) seen[pixel] = 1;
    let reachesEdge = false;
    while (seeds.length > 0 && !reachesEdge) {
      const pixel = seeds.pop();
      const column = pixel % footprintWidth;
      const row = (pixel - column) / footprintWidth;
      if (
        column === 0 ||
        row === 0 ||
        column === footprintWidth - 1 ||
        row === footprintDepth - 1
      ) {
        reachesEdge = true;
        break;
      }
      for (const next of [
        pixel - 1,
        pixel + 1,
        pixel - footprintWidth,
        pixel + footprintWidth,
      ]) {
        if (!seen[next] && drivable[next]) {
          seen[next] = 1;
          seeds.push(next);
        }
      }
    }
    if (!reachesEdge) {
      error(
        "INVALID_LOT",
        path,
        `parking "${prop.id}" aisle "${prop.aisle}" has no asphalt driveway to the footprint edge`,
      );
    }
  }
}

function semanticIssues(description, evidence, evidenceIsValid, modelOutlines) {
  const errors = [];
  const warnings = [];
  const error = (code, path, message) => errors.push({ code, path, message });
  const warning = (code, path, message) =>
    warnings.push({ code, path, message });
  const building = constants.building;
  const tilePixels = constants.grid.texturePixelsPerTile;

  const massIds = new Set();
  for (const [index, mass] of description.masses.entries()) {
    const path = `/masses/${index}`;
    if (massIds.has(mass.id)) {
      error("INVALID_MASS_ID", `${path}/id`, "mass id must be unique");
    }
    massIds.add(mass.id);
    const [x, z, width, depth] = mass.rect_px;
    if (
      x + width > description.footprint_tiles[0] * tilePixels ||
      z + depth > description.footprint_tiles[1] * tilePixels
    ) {
      error(
        "INVALID_MASS_BOUNDS",
        `${path}/rect_px`,
        "mass must lie entirely inside footprint_tiles",
      );
    }
    if (
      mass.setback_px !== undefined &&
      mass.setback_px > Math.min(width, depth) / 2
    ) {
      error(
        "INVALID_MASS_BOUNDS",
        `${path}/setback_px`,
        "setback_px must not exceed half the smaller mass side",
      );
    }
    if (mass.roof.type === "sawtooth") {
      const span = mass.roof.ridge_axis === "x" ? depth : width;
      if (mass.roof.count > span) {
        error(
          "INVALID_ROOF",
          `${path}/roof/count`,
          `sawtooth count (${mass.roof.count}) exceeds the span across the ridge axis (${span} px); each tooth requires at least 1 px`,
        );
      }
    }
  }

  // Facade scopes: the building facades and the per-mass overrides.
  const scopes = [
    {
      key: "",
      path: "/facades",
      lookup: (side) => description.facades[side],
      own: (side) => Object.hasOwn(description.facades, side),
      wallLength: (side) => {
        const field = side === "n" || side === "s" ? 2 : 3;
        const users = description.masses.filter(
          (mass) => !mass.facades?.[side],
        );
        return users.length
          ? Math.max(...users.map((mass) => mass.rect_px[field]))
          : undefined;
      },
      maxFloors: Math.max(...description.masses.map((mass) => mass.floors)),
    },
    ...description.masses.flatMap((mass, index) =>
      mass.facades
        ? [
            {
              key: mass.id,
              path: `/masses/${index}/facades`,
              lookup: (side) => mass.facades[side] ?? description.facades[side],
              own: (side) => Object.hasOwn(mass.facades, side),
              wallLength: (side) =>
                mass.rect_px[side === "n" || side === "s" ? 2 : 3],
              maxFloors: mass.floors,
            },
          ]
        : [],
    ),
  ];

  const facadeCounts = new Map();
  for (const scope of scopes) {
    for (const side of sides) {
      if (!scope.own(side)) continue;
      const path = `${scope.path}/${side}`;
      let facade = scope.lookup(side);
      const referenceSide = facade.copy_of ?? facade.mirror_of;
      if (referenceSide) {
        facade = scope.lookup(referenceSide);
        if (facade.source === "baked" || facade.copy_of || facade.mirror_of) {
          error(
            "INVALID_FACADE_REFERENCE",
            path,
            "copy_of and mirror_of must reference a directly defined modular facade",
          );
          continue;
        }
      }
      if (facade.source === "baked" && !scope.key) {
        error(
          "INVALID_FACADE_REFERENCE",
          path,
          "baked facades must be defined on an individual mass",
        );
        continue;
      }
      if (facade.source === "baked") {
        facadeCounts.set(`${scope.key}:${side}`, 0);
        continue;
      }
      const bayWidth = facade.bay_width_px ?? building.defaultFacadeBayPixels;
      const wallLength = scope.wallLength(side);
      const checkPattern = (pattern, patternPath) => {
        const widths = parsePattern(pattern, facade, bayWidth);
        if (widths === undefined) {
          error(
            "INVALID_PATTERN",
            patternPath,
            "pattern must contain space-separated W, D, S, G, B, A or `modules` letters with optional @width and *1..64 repeats",
          );
          return;
        }
        const occupied = widths.reduce((sum, width) => sum + width, 0);
        if (
          wallLength !== undefined &&
          (occupied > wallLength || wallLength - occupied >= bayWidth)
        ) {
          error(
            "FACADE_LENGTH_MISMATCH",
            patternPath,
            `pattern occupies ${occupied}px; the ${side} wall is ${wallLength}px`,
          );
        }
        return widths.length;
      };
      const count = checkPattern(facade.pattern, `${path}/pattern`);
      if (count !== undefined) facadeCounts.set(`${scope.key}:${side}`, count);
      const groundPattern = facade.ground_floor?.pattern ?? facade.pattern;
      checkPattern(groundPattern, `${path}/ground_floor/pattern`);
      const pilasters = facade.ground_floor?.pilasters;
      if (pilasters) {
        if (pilasters.width_px >= pilasters.spacing_px) {
          error(
            "INVALID_PATTERN",
            `${path}/ground_floor/pilasters/width_px`,
            "pilaster width must be less than its spacing",
          );
        }
        if (!Object.hasOwn(description.colors, pilasters.material)) {
          error(
            "INVALID_COLOR_REFERENCE",
            `${path}/ground_floor/pilasters/material`,
            `material "${pilasters.material}" has no colors entry`,
          );
        }
      }
      if (facade.balconies) {
        for (const floor of facade.balconies.floors) {
          if (floor > scope.maxFloors) {
            error(
              "INVALID_BALCONY",
              `${path}/balconies/floors`,
              `floor ${floor} exceeds the building's ${scope.maxFloors} floors`,
            );
            break;
          }
        }
        const maxBays = count ?? 0;
        if (facade.balconies.bays.some((bay) => bay > maxBays)) {
          error(
            "INVALID_BALCONY",
            `${path}/balconies/bays`,
            `bay indices must not exceed ${maxBays}`,
          );
        }
      }
    }
  }

  const maxFloors = Math.max(...description.masses.map((mass) => mass.floors));
  for (const [index, detail] of description.details.entries()) {
    const path = `/details/${index}`;
    if (detail.kind === "roof_unit" || detail.mass !== undefined) {
      const mass = description.masses.find(({ id }) => id === detail.mass);
      if (!mass) {
        error(
          "INVALID_DETAIL",
          `${path}/mass`,
          `mass "${detail.mass}" does not exist`,
        );
        continue;
      }
      if (detail.kind === "roof_unit") {
        const [x, z, width, depth] = detail.rect_px;
        const [mx, mz, mw, md] = mass.rect_px;
        if (mass.roof.type !== "flat") {
          error(
            "INVALID_DETAIL",
            `${path}/mass`,
            "roof units need a flat roof",
          );
        } else if (
          x < mx ||
          z < mz ||
          x + width > mx + mw ||
          z + depth > mz + md
        ) {
          error(
            "INVALID_DETAIL",
            `${path}/rect_px`,
            "roof unit must lie on the roof of its mass",
          );
        }
        continue;
      }
    }
    const scopeKey =
      detail.mass !== undefined &&
      description.masses.find(({ id }) => id === detail.mass)?.facades?.[
        detail.facade
      ]
        ? detail.mass
        : "";
    const count = facadeCounts.get(`${scopeKey}:${detail.facade}`) ?? 0;
    const bays = detail.kind === "sign" ? [detail.bay] : detail.bays;
    if (bays.some((bay) => bay > count)) {
      error(
        "INVALID_DETAIL",
        `${path}/${detail.kind === "sign" ? "bay" : "bays"}`,
        `bay indices must not exceed ${count}`,
      );
    }
    if (detail.floor > maxFloors) {
      error(
        "INVALID_DETAIL",
        `${path}/floor`,
        `floor must not exceed the building's ${maxFloors} floors`,
      );
    }
  }
  const socketIds = new Set();
  const roofMounts = new Map();
  for (const [index, socket] of description.sockets.entries()) {
    const path = `/sockets/${index}`;
    if (socketIds.has(socket.id)) {
      error("INVALID_SOCKET", `${path}/id`, "socket id must be unique");
    }
    socketIds.add(socket.id);
    if (!massIds.has(socket.mass)) {
      error(
        "INVALID_SOCKET",
        `${path}/mass`,
        `mass "${socket.mass}" does not exist`,
      );
      continue;
    }
    if (socket.prop) {
      const massIndex = description.masses.findIndex(
        ({ id }) => id === socket.mass,
      );
      let rect;
      try {
        ({ rect } = roofPropPlacement(
          socket,
          description.masses[massIndex],
          undefined,
          modelOutlines?.[massIndex],
        ));
      } catch (issue) {
        if (!(issue instanceof RangeError)) throw issue;
        error("INVALID_SOCKET", `${path}/prop`, issue.message);
        continue;
      }
      if (!rect[2] || !rect[3]) continue;
      const occupied = roofMounts.get(socket.mass) ?? [];
      const conflict =
        occupied.some((footprint) => rectsOverlap(footprint, rect)) ||
        description.details.some(
          (detail) =>
            detail.kind === "roof_unit" &&
            detail.mass === socket.mass &&
            rectsOverlap(detail.rect_px, rect),
        );
      if (conflict) {
        error(
          "INVALID_SOCKET",
          `${path}/prop`,
          "roof prop overlaps another roof prop or roof unit",
        );
      }
      occupied.push(rect);
      roofMounts.set(socket.mass, occupied);
    }
  }

  if (description.lot) lotIssues(description, error);

  for (const [path, value] of Object.entries(description.confidence)) {
    if (!confidencePathExists(description, path)) {
      warning(
        "CONFIDENCE_PATH_MISSING",
        `/confidence/${pointer(path)}`,
        "confidence refers to a field that does not exist",
      );
    } else if (value < 0.5) {
      warning(
        "LOW_CONFIDENCE",
        `/confidence/${pointer(path)}`,
        "confidence is below 0.5 and should be highlighted in the gallery",
      );
    }
  }

  for (const [name, color] of Object.entries(description.colors)) {
    if (Object.hasOwn(color, "sample")) {
      if (!evidenceIsValid || !evidence?.samples?.[color.sample]) {
        error(
          "INVALID_COLOR_REFERENCE",
          `/colors/${pointer(name)}/sample`,
          `sample "${color.sample}" does not exist in evidence.json`,
        );
      }
    } else if (color.palette >= constants.palette.coreColorCount) {
      error(
        "INVALID_COLOR_REFERENCE",
        `/colors/${pointer(name)}/palette`,
        `palette index must be less than ${constants.palette.coreColorCount}`,
      );
    }
  }

  return { errors, warnings };
}

export async function decodeImage(path, bytes) {
  const extension = path.toLowerCase().split(".").at(-1);
  if (extension === "png") {
    const image = PNG.sync.read(bytes);
    return { data: image.data, width: image.width, height: image.height };
  }
  if (extension === "jpg" || extension === "jpeg") {
    const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    return { data: image.data, width: image.width, height: image.height };
  }
  return undefined;
}

function sampleMean(image, [centerX, centerY], radius) {
  if (centerX >= image.width || centerY >= image.height) return undefined;
  const totals = [0, 0, 0];
  let count = 0;
  for (
    let y = Math.max(0, centerY - radius);
    y <= Math.min(image.height - 1, centerY + radius);
    y += 1
  ) {
    for (
      let x = Math.max(0, centerX - radius);
      x <= Math.min(image.width - 1, centerX + radius);
      x += 1
    ) {
      if ((x - centerX) ** 2 + (y - centerY) ** 2 > radius ** 2) continue;
      const offset = (y * image.width + x) * 4;
      totals[0] += image.data[offset];
      totals[1] += image.data[offset + 1];
      totals[2] += image.data[offset + 2];
      count += 1;
    }
  }
  return totals.map((channel) => Math.round(channel / count));
}

async function validateImageSamples(evidence, assetDirectory) {
  const errors = [];
  const warnings = [];
  const error = (code, path, message) => errors.push({ code, path, message });
  const warning = (code, path, message) =>
    warnings.push({ code, path, message });
  const images = new Map();
  const imageStates = new Map();
  const tolerance = constants.building.colorSampleTolerance;

  for (const [sampleId, sample] of Object.entries(evidence.samples)) {
    const samplePath = `/samples/${pointer(sampleId)}`;
    const imageRecord = evidence.images[sample.image];
    if (!imageRecord) {
      error(
        "INVALID_EVIDENCE",
        `${samplePath}/image`,
        `image "${sample.image}" does not exist in evidence.json`,
      );
      continue;
    }
    let imageState = imageStates.get(sample.image);
    if (!imageState) {
      const imagePath = resolve(assetDirectory, imageRecord.path);
      if (
        isAbsolute(imageRecord.path) ||
        imagePath === resolve(assetDirectory)
      ) {
        error(
          "INVALID_EVIDENCE_PATH",
          `/images/${pointer(sample.image)}/path`,
          "image path must remain inside the asset directory",
        );
        imageStates.set(sample.image, "invalid");
        continue;
      }
      let bytes;
      try {
        const [realAssetDirectory, realImagePath] = await Promise.all([
          realpath(assetDirectory),
          realpath(imagePath),
        ]);
        if (!realImagePath.startsWith(`${realAssetDirectory}${sep}`)) {
          error(
            "INVALID_EVIDENCE_PATH",
            `/images/${pointer(sample.image)}/path`,
            "image path must remain inside the asset directory",
          );
          imageStates.set(sample.image, "invalid");
          continue;
        }
        bytes = await readFile(realImagePath);
      } catch (readError) {
        if (readError.code === "ENOENT") {
          warning(
            "IMAGE_UNAVAILABLE",
            `/images/${pointer(sample.image)}/path`,
            "referenced image is not available; sample color was not checked",
          );
          imageStates.set(sample.image, "missing");
          continue;
        }
        error(
          "INVALID_EVIDENCE",
          `/images/${pointer(sample.image)}/path`,
          `could not read image: ${readError.message}`,
        );
        imageStates.set(sample.image, "invalid");
        continue;
      }
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (hash.toLowerCase() !== imageRecord.sha256.toLowerCase()) {
        error(
          "IMAGE_HASH_MISMATCH",
          `/images/${pointer(sample.image)}/sha256`,
          "image sha256 does not match the evidence record",
        );
        imageStates.set(sample.image, "hash-mismatch");
        continue;
      }
      let image;
      try {
        image = await decodeImage(imageRecord.path, bytes);
      } catch (decodeError) {
        error(
          "INVALID_EVIDENCE",
          `/images/${pointer(sample.image)}/path`,
          `could not decode image: ${decodeError.message}`,
        );
        imageStates.set(sample.image, "invalid");
        continue;
      }
      if (!image) {
        error(
          "IMAGE_UNSUPPORTED_FORMAT",
          `/images/${pointer(sample.image)}/path`,
          "image must be PNG, JPG, or JPEG",
        );
        imageStates.set(sample.image, "unsupported");
        continue;
      }
      imageState = { status: "decoded", image };
      imageStates.set(sample.image, imageState);
      images.set(sample.image, image);
    }
    if (
      imageState !== undefined &&
      imageState !== "decoded" &&
      imageState.status !== "decoded"
    ) {
      continue;
    }
    const image = images.get(sample.image);
    const actual = sampleMean(image, sample.px, sample.radius);
    if (!actual) {
      error(
        "INVALID_EVIDENCE",
        `${samplePath}/px`,
        "sample coordinates are outside the referenced image",
      );
      continue;
    }
    if (
      actual.some(
        (channel, index) => Math.abs(channel - sample.rgb[index]) > tolerance,
      )
    ) {
      error(
        "COLOR_SAMPLE_MISMATCH",
        `${samplePath}/rgb`,
        `sample color [${sample.rgb.join(", ")}] differs from image mean [${actual.join(", ")}] by more than ${tolerance}`,
      );
    }
  }
  return { errors, warnings };
}

export function validateBuildingSource(source) {
  return [];
}

/** Zone fillers may describe only the lot: no masses, facades or details. */
export function withLotOnlyDefaults(description) {
  if (
    !description?.lot ||
    description.masses ||
    description.geometry?.source === "model" ||
    !String(description.id).includes(":filler/")
  )
    return description;
  return { ...description, masses: [], facades: {}, details: [] };
}

export async function validateBuildingDescription(description, options = {}) {
  if (description?.geometry?.source === "model") {
    const conflicts = ["masses", "facades", "details"].filter((field) =>
      Object.hasOwn(description, field),
    );
    if (conflicts.length) {
      return {
        errors: conflicts.map((field) =>
          makeCliIssue(
            "GEOMETRY_SOURCE_CONFLICT",
            `/${field}`,
            `${field} is not allowed with model geometry`,
          ),
        ),
        warnings: [],
      };
    }
  }
  const errors = schemaIssues(validateDescriptionSchema, description);
  const warnings = [];
  if (errors.length > 0) {
    return { errors: stableIssues(errors), warnings: [] };
  }
  const maxFootprint = constants.building.maxFootprintTiles;
  if (description.footprint_tiles.some((size) => size > maxFootprint)) {
    return {
      errors: [
        makeCliIssue(
          "INVALID_FOOTPRINT",
          "/footprint_tiles",
          `footprint_tiles must not exceed ${maxFootprint} tiles per side`,
        ),
      ],
      warnings,
    };
  }

  description = withLotOnlyDefaults(description);

  let evidence;
  let evidenceIsValid = false;
  if (options.evidence !== undefined) {
    const evidenceErrors = schemaIssues(
      validateEvidenceSchema,
      options.evidence,
    );
    if (evidenceErrors.length > 0) {
      errors.push(
        ...evidenceErrors.map((issue) => ({
          ...issue,
          code: "INVALID_EVIDENCE",
        })),
      );
    } else {
      evidence = options.evidence;
      evidenceIsValid = true;
    }
  }
  const semantic =
    description.geometry?.source === "model" && !options.modelMasses
      ? { errors: [], warnings: [] }
      : semanticIssues(
          options.modelMasses
            ? {
                ...description,
                masses: options.modelMasses,
                facades: {},
                details: [],
              }
            : description,
          evidence,
          evidenceIsValid,
          options.modelOutlines,
        );
  errors.push(...semantic.errors);
  warnings.push(...semantic.warnings);
  const bakedFacade = description.masses?.some((mass) =>
    Object.values(mass.facades ?? {}).some(
      (facade) => facade?.source === "baked",
    ),
  );
  if (bakedFacade) {
    const sourcePath = description.geometry?.source;
    if (sourcePath && sourcePath !== "description") {
      errors.push(
        makeCliIssue(
          "INVALID_FACADE_REFERENCE",
          "/geometry/source",
          "baked facades are only available with description geometry",
        ),
      );
    }
    if (options.requireVisualModel !== false) {
      const assetDirectory = options.assetDirectory;
      const visualCandidates = assetDirectory
        ? [
            resolve(assetDirectory, "input", "visual.glb"),
            resolve(assetDirectory, "input", "bundle", "visual.glb"),
          ]
        : [];
      if (!visualCandidates.some((path) => existsSync(path))) {
        errors.push(
          makeCliIssue(
            "INVALID_FACADE_REFERENCE",
            "/masses",
            "baked facades require visual.glb in the checked reference bundle",
          ),
        );
      }
    }
  }
  if (evidenceIsValid && options.assetDirectory) {
    const imageIssues = await validateImageSamples(
      evidence,
      options.assetDirectory,
    );
    errors.push(...imageIssues.errors);
    warnings.push(...imageIssues.warnings);
  }
  return { errors: stableIssues(errors), warnings: stableIssues(warnings) };
}

export function validateBuildingCritic(critic) {
  if (validateCriticSchema(critic)) {
    return { errors: [], warnings: [] };
  }
  return {
    errors: schemaIssues(validateCriticSchema, critic),
    warnings: [],
  };
}

export function validateLod1MaterialBudget(meshes) {
  const errors = [];
  if (!Array.isArray(meshes) || meshes.length === 0) {
    return [
      {
        code: "LOD1_MATERIAL_BUDGET",
        path: "/lods/LOD1",
        message: "LOD1 must contain at least one mesh.",
      },
    ];
  }
  if (meshes.length > 2) {
    errors.push({
      code: "LOD1_MATERIAL_BUDGET",
      path: "/lods/LOD1/meshes",
      message: `LOD1 has ${meshes.length} meshes; maximum is 2`,
    });
  }
  const groups = new Set();
  for (const [index, mesh] of meshes.entries()) {
    const name = mesh?.name;
    const group =
      name === "LOD1-facade"
        ? "facade"
        : name === "LOD1-surfaces"
          ? "surfaces"
          : undefined;
    if (!group) {
      errors.push({
        code: "LOD1_MATERIAL_BUDGET",
        path: `/lods/LOD1/meshes/${index}`,
        message: `mesh "${String(name)}" has no supported LOD1 material group`,
      });
      continue;
    }
    groups.add(group);
  }
  if (groups.size > 2) {
    errors.push({
      code: "LOD1_MATERIAL_BUDGET",
      path: "/lods/LOD1/materials",
      message: `LOD1 resolves to ${groups.size} material groups; maximum is 2`,
    });
  }
  return stableIssues(errors);
}

export function makeCliIssue(code, path, message) {
  return { code, path, message };
}

export const BUILDING_VALIDATION_CODES = Object.freeze([...codes]);
