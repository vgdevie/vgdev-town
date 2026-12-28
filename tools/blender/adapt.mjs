import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MeshBuilder } from "../../packages/building-gen/mesh.ts";
import { meanModelRoofHeight } from "../../packages/building-gen/model-prism.ts";
import {
  matchesModelUv,
  modelCross as cross,
  modelDot as dot,
  modelUvFrame,
} from "../../packages/building-gen/model-uv.ts";
import { ciede2000, srgbToLab } from "../../packages/shared/color.ts";
import {
  BUILDING_LOD_BUDGETS,
  GAME_CONSTANTS,
} from "../../packages/shared/constants.ts";
import { decodeImage } from "../building-description/validate.mjs";
import { facadeDetails } from "./facade-details.mjs";
import { modelPaletteQuantizer, stylizePixel } from "./stylize.mjs";

const { atlasPaddingPixels: pad } = GAME_CONSTANTS.buildingTextures;
const divisor = BUILDING_LOD_BUDGETS.lod1TextureDivisor;
const roundAtlas = (size) => Math.ceil(size / divisor) * divisor;
const minus = (a, b) => a.map((v, i) => v - b[i]);
const cross2 = ([x, y], [a, b]) => x * b - y * a;

function project(faces) {
  const origins = new Map();
  const charts = faces.map((face) => {
    const points = face.points.map(([x, y, z]) => [x, z, y]);
    const normal = cross(
      minus(points[2], points[0]),
      minus(points[1], points[0]),
    );
    const area = Math.hypot(...normal);
    if (!area) throw new Error("Grid snapping collapsed a model triangle.");
    const unit = normal.map((value) => value / area);
    const frame = modelUvFrame(normal);
    const plane = [...unit, dot(unit, points[0])]
      .map((value) => value.toFixed(8))
      .join();
    const planar = points.map((point) => frame.map((axis) => dot(axis, point)));
    const low = frame.map((_, i) => Math.min(...planar.map((uv) => uv[i])));
    origins.set(
      plane,
      low.map((value, i) => Math.min(value, origins.get(plane)?.[i] ?? value)),
    );
    return { ...face, points, normal, frame, plane, planar, low };
  });
  return charts.map(({ planar, low, plane, ...chart }) => {
    const corner = origins
      .get(plane)
      .map(
        (origin, i) =>
          origin + Math.floor((low[i] - origin) / divisor) * divisor,
      );
    const projected = planar.map((point) => minus(point, corner));
    return {
      ...chart,
      corner,
      projected,
      width: roundAtlas(Math.max(...projected.map(([u]) => u)) + 2 * pad),
      height: roundAtlas(Math.max(...projected.map(([, v]) => v)) + 2 * pad),
    };
  });
}

function pack(charts) {
  const width = roundAtlas(
    Math.max(
      ...charts.map((chart) => chart.width),
      Math.ceil(
        Math.sqrt(
          charts.reduce((area, chart) => area + chart.width * chart.height, 0),
        ),
      ),
    ),
  );
  let x = 0;
  let y = 0;
  let row = 0;
  for (const chart of [...charts].sort((a, b) => b.height - a.height)) {
    if (x + chart.width > width) {
      y += row;
      x = 0;
      row = 0;
    }
    chart.x = x;
    chart.y = y;
    x += chart.width;
    row = Math.max(row, chart.height);
  }
  return [width, roundAtlas(y + row)];
}

function toSrgb(linear) {
  return Math.round(
    255 *
      Math.max(
        0,
        Math.min(
          1,
          linear <= 0.0031308
            ? 12.92 * linear
            : 1.055 * linear ** (1 / 2.4) - 0.055,
        ),
      ),
  );
}

function toLinear(channel) {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function texel(material, uv, weight) {
  if (!material.texture) return material.linear.map(toSrgb);
  if (!uv)
    throw new Error(`${material.image} has no UVs for its source texture.`);
  const coord = (axis, limit) => {
    let value = weight.reduce((sum, w, i) => sum + w * uv[i][axis], 0);
    if (material.wrap[axis] === 10497) value -= Math.floor(value);
    if (material.wrap[axis] === 33648)
      value = 1 - Math.abs((((value % 2) + 2) % 2) - 1);
    return Math.max(0, Math.min(limit - 1, Math.floor(value * limit)));
  };
  const { data, width, height } = material.texture;
  const offset = (coord(1, height) * width + coord(0, width)) * 4;
  return material.linear.map((factor, axis) =>
    factor === 1
      ? data[offset + axis]
      : toSrgb(toLinear(data[offset + axis]) * factor),
  );
}

function windowMask(materials, glassColors) {
  if (materials.some((material) => material.emissive)) {
    return (material, chart, weight) =>
      material.emissive
        ? Math.max(...texel(material.emissive, chart.emissiveUv, weight))
        : 0;
  }
  if (materials.some(({ role }) => role === "glass"))
    return ({ role }) => (role === "glass" ? 255 : 0);
  if (!glassColors.length) return () => 0;

  const targets = glassColors.map((rgb) => srgbToLab(rgb));
  const cache = new Map();
  return ({ role, texture }, _chart, _weight, rgb) => {
    if (!texture || (role !== "wall_main" && role !== "wall_accent")) return 0;
    const key = rgb.join(",");
    if (!cache.has(key)) {
      const lab = srgbToLab(rgb);
      cache.set(
        key,
        targets.some(
          (target) =>
            ciede2000(target, lab) <= GAME_CONSTANTS.building.glassColorMaxDeltaE,
        )
          ? 255
          : 0,
      );
    }
    return cache.get(key);
  };
}

export async function bakeModel(directory, palette, colors, outlines) {
  const { faces, materials } = JSON.parse(
    await readFile(join(directory, "faces.json"), "utf8"),
  );
  const images = new Map();
  for (const material of materials.flatMap((m) =>
    m.emissive ? [m, m.emissive] : [m],
  )) {
    if (!material.image) continue;
    if (!images.has(material.image)) {
      const image = await decodeImage(
        material.image,
        await readFile(join(directory, material.image)),
      );
      if (!image)
        throw new Error(`Unsupported model texture: ${material.image}`);
      images.set(material.image, image);
    }
    material.texture = images.get(material.image);
  }
  const mask = windowMask(
    materials,
    colors.filter(({ role }) => role === "glass").map(({ rgb }) => rgb),
  );
  const sourceCharts = project(faces);
  const reprojected = sourceCharts.some((chart) => {
    const material = materials[chart.material];
    return [
      [material, chart.uv],
      [material.emissive, chart.emissiveUv],
    ].some(
      ([input, uv]) =>
        input?.texture &&
        !matchesModelUv(
          chart.projected,
          uv.map(([u, v]) => [
            u * input.texture.width,
            v * input.texture.height,
          ]),
          BUILDING_LOD_BUDGETS.modelSourceUvTolerance,
          true,
        ),
    );
  });
  const roofFaces = sourceCharts
    .filter(({ shape, normal }) => shape && normal[1] > 0)
    .map(({ points }) => points);
  const roofHeights = outlines.map((outline) =>
    meanModelRoofHeight(outline, roofFaces),
  );
  const details = facadeDetails(sourceCharts);
  const charts = sourceCharts.filter((chart) => !details.isBaked(chart));
  if (charts.length > BUILDING_LOD_BUDGETS.lod0Triangles)
    throw new Error(
      `LOD0 triangle budget exceeded: ${charts.length} triangles.`,
    );
  const [width, height] = pack(charts);
  if (width * height * 8 > GAME_CONSTANTS.building.bundleMaxBytes)
    throw new Error(
      `Projected model atlas exceeds the bundle image budget: ${width}×${height}.`,
    );
  const pixels = new Uint8Array(width * height);
  const distantPixels = new Uint8Array(width * height);
  const emissive = new Uint8Array(width * height);
  let hasVisibleEmissive = false;
  const quantize = modelPaletteQuantizer(palette, colors);
  const close = new MeshBuilder("model_walls");
  const walls = new MeshBuilder("LOD1-facade");
  const roof = new MeshBuilder("LOD1-surfaces");
  const roofColors = [];
  const totals = { wall: [0, 0, 0, 0], roof: [0, 0, 0, 0] };
  for (const chart of charts) {
    const material = materials[chart.material];
    const [a, b, c] = chart.projected;
    const edgeB = minus(b, a);
    const edgeC = minus(c, a);
    const area = cross2(edgeB, edgeC);
    const sampleDetails = details.sampler(chart, {
      low: chart.corner.map((v) => v - pad),
      high: [
        chart.corner[0] + chart.width - pad,
        chart.corner[1] + chart.height - pad,
      ],
    });
    const mean = chart.shape
      ? chart.normal[1] > 0
        ? totals.roof
        : chart.normal[1] === 0
          ? totals.wall
          : null
      : null;
    for (let y = 0; y < chart.height; y++) {
      for (let x = 0; x < chart.width; x++) {
        const local = [x - pad + 0.5, y - pad + 0.5];
        const p = minus(local, a);
        const wb = cross2(p, edgeC) / area;
        const wc = cross2(edgeB, p) / area;
        // Extrapolate over the padded triangle so quarter-resolution sampling
        // on either side of a triangulation edge sees the same source UVs.
        const weight = [1 - wb - wc, wb, wc];
        const rgb = texel(material, chart.uv, weight);
        const index = quantize(rgb);
        const inside = weight.every((w) => w >= 0);
        if (mean && inside) {
          for (let channel = 0; channel < 3; channel++)
            mean[channel] += palette[index * 4 + channel];
          mean[3]++;
        }
        const offset = (chart.y + y) * width + chart.x + x;
        const overlay = sampleDetails?.(
          local.map((v, i) => v + chart.corner[i]),
        );
        const overlayIndex = ({ chart, weight }) =>
          quantize(texel(materials[chart.material], chart.uv, weight));
        const visibleChart = overlay?.close?.chart ?? chart;
        const visibleWeight = overlay?.close?.weight ?? weight;
        const visibleMaterial = materials[visibleChart.material];
        const visibleRgb = overlay?.close
          ? texel(visibleMaterial, visibleChart.uv, visibleWeight)
          : rgb;
        pixels[offset] = stylizePixel(
          overlay?.close ? quantize(visibleRgb) : index,
          x,
          y,
        );
        distantPixels[offset] =
          overlay?.distant && overlay.distant !== overlay.close
            ? stylizePixel(overlayIndex(overlay.distant), x, y)
            : pixels[offset];
        const light = mask(
          visibleMaterial,
          visibleChart,
          visibleWeight,
          visibleRgb,
        );
        emissive[offset] = light;
        hasVisibleEmissive ||= inside && light > 0;
      }
    }
    const uv = chart.projected.map(([u, v]) => [
      (chart.x + pad + u) / width,
      (chart.y + pad + v) / height,
    ]);
    close.addTriangle(...chart.points, chart.normal, uv);
    if (chart.shape) {
      const sample = quantize(texel(material, chart.uv, [1 / 3, 1 / 3, 1 / 3]));
      const group = chart.normal[1] !== 0 ? "roof" : "wall";
      if (group === "roof") {
        roof.addTriangle(...chart.points, chart.normal);
        const offset = sample * 4;
        const rgb = [...palette.subarray(offset, offset + 3)].map(
          (value) => value / 255,
        );
        for (let i = 0; i < 3; i++) roofColors.push(...rgb, 1);
      } else {
        walls.addTriangle(...chart.points, chart.normal, uv);
      }
    }
  }
  if (!hasVisibleEmissive) emissive.fill(0);
  return {
    reprojected,
    roofHeights,
    atlas: { width, height, pixels, emissive, regions: [] },
    distantPixels,
    colors: Object.fromEntries(
      Object.entries(totals).map(([group, [r, g, b, count]]) => {
        if (!count)
          throw new Error(`The model has no projected ${group} pixels.`);
        return [
          group,
          quantize([r, g, b].map((sum) => Math.round(sum / count))),
        ];
      }),
    ),
    meshes: {
      close: close.finish(),
      walls: walls.finish(),
      roof: { ...roof.finish(), colors: Float32Array.from(roofColors) },
    },
  };
}
