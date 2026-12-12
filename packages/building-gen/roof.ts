import type { Pitch, Roof } from "./description.ts";
import { MeshBuilder } from "./mesh.ts";
import type { PointXZ, PointXYZ } from "./mass.ts";

const pitchDivisor = { low: 4, medium: 2, steep: 1 } as const;

export function roofRise(pitch: Pitch, runPx: number): number {
  return Math.max(1, Math.round(runPx / pitchDivisor[pitch]));
}

function bounds(outline: readonly PointXZ[]) {
  return {
    minX: Math.min(...outline.map(([x]) => x)),
    maxX: Math.max(...outline.map(([x]) => x)),
    minZ: Math.min(...outline.map(([, z]) => z)),
    maxZ: Math.max(...outline.map(([, z]) => z)),
  };
}

function clip(
  polygon: readonly PointXZ[],
  value: (point: PointXZ) => number,
  low: number,
  high: number,
): PointXZ[] {
  let output = [...polygon];
  for (const [limit, keepAbove] of [
    [low, true],
    [high, false],
  ] as const) {
    const input = output;
    output = [];
    if (input.length === 0) break;
    for (let index = 0; index < input.length; index += 1) {
      const current = input[index];
      const previous = input[(index + input.length - 1) % input.length];
      const currentValue = value(current);
      const previousValue = value(previous);
      const currentInside = keepAbove
        ? currentValue >= limit
        : currentValue <= limit;
      const previousInside = keepAbove
        ? previousValue >= limit
        : previousValue <= limit;
      if (currentInside !== previousInside) {
        const ratio = (limit - previousValue) / (currentValue - previousValue);
        output.push([
          Math.round(previous[0] + (current[0] - previous[0]) * ratio),
          Math.round(previous[1] + (current[1] - previous[1]) * ratio),
        ]);
      }
      if (currentInside) output.push(current);
    }
    output = output.filter(
      (point, index) =>
        point[0] !== output[(index + output.length - 1) % output.length]?.[0] ||
        point[1] !== output[(index + output.length - 1) % output.length]?.[1],
    );
  }
  return output;
}

function xyRoof(
  outline: readonly PointXZ[],
  heightAt: (point: PointXZ) => number,
): PointXYZ[] {
  return outline.map(([x, z]) => [x, heightAt([x, z]), z]);
}

function roofPointForOverhang(
  outline: readonly PointXZ[],
  overhang: number,
): PointXZ[] {
  if (overhang <= 0) return [...outline];
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;
  return outline.map(([x, z]) => [
    centerX + Math.sign(x - centerX) * (Math.abs(x - centerX) + overhang),
    centerZ + Math.sign(z - centerZ) * (Math.abs(z - centerZ) + overhang),
  ]);
}

function addPolygonRoof(
  mesh: MeshBuilder,
  polygon: readonly PointXZ[],
  eaveHeight: number,
  heightAt: (point: PointXZ) => number,
): void {
  mesh.addConvexPolygon(xyRoof(polygon, heightAt), [0, 1, 0]);
}

function addFlatRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  height: number,
  parapet: number,
): void {
  for (let index = 0; index < outline.length; index += 1) {
    const a = outline[index];
    const b = outline[(index + 1) % outline.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    mesh.addQuad(
      [a[0], height, a[1]],
      [a[0], height + parapet, a[1]],
      [b[0], height + parapet, b[1]],
      [b[0], height, b[1]],
      [dz, 0, -dx],
    );
  }
  mesh.addConvexPolygon(
    outline.map(([x, z]) => [x, height + parapet, z]),
    [0, 1, 0],
  );
}

function addGableRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  eaveHeight: number,
  ridgeAxis: "x" | "z",
  pitch: "low" | "medium" | "steep",
): void {
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const crossValue =
    ridgeAxis === "x"
      ? (point: PointXZ) => point[1]
      : (point: PointXZ) => point[0];
  const min = ridgeAxis === "x" ? minZ : minX;
  const max = ridgeAxis === "x" ? maxZ : maxX;
  const center = (min + max) / 2;
  const rise = roofRise(pitch, (max - min) / 2);
  const heightAt = (point: PointXZ) =>
    eaveHeight +
    Math.round(
      rise * (1 - Math.abs(crossValue(point) - center) / ((max - min) / 2)),
    );
  const lower = clip(outline, crossValue, min, center);
  const upper = clip(outline, crossValue, center, max);
  addPolygonRoof(mesh, lower, eaveHeight, heightAt);
  addPolygonRoof(mesh, upper, eaveHeight, heightAt);
}

function addPyramidRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  eaveHeight: number,
  pitch: "low" | "medium" | "steep",
): void {
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const halfRun = Math.min(maxX - minX, maxZ - minZ) / 2;
  const apex: PointXYZ = [
    (minX + maxX) / 2,
    eaveHeight + roofRise(pitch, halfRun),
    (minZ + maxZ) / 2,
  ];
  for (let index = 0; index < outline.length; index += 1) {
    const a = outline[index];
    const b = outline[(index + 1) % outline.length];
    mesh.addTriangle(
      [a[0], eaveHeight, a[1]],
      [b[0], eaveHeight, b[1]],
      apex,
      [0, 1, 0],
    );
  }
}

function addHipRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  eaveHeight: number,
  pitch: "low" | "medium" | "steep",
): void {
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const axis: "x" | "z" = maxX - minX >= maxZ - minZ ? "x" : "z";
  const axisValue =
    axis === "x" ? (point: PointXZ) => point[0] : (point: PointXZ) => point[1];
  const crossCoordinate =
    axis === "x" ? (point: PointXZ) => point[1] : (point: PointXZ) => point[0];
  const axisMin = axis === "x" ? minX : minZ;
  const axisMax = axis === "x" ? maxX : maxZ;
  const crossMin = axis === "x" ? minZ : minX;
  const crossMax = axis === "x" ? maxZ : maxX;
  const halfCross = (crossMax - crossMin) / 2;
  const centerAxis = (axisMin + axisMax) / 2;
  const centerCross = (crossMin + crossMax) / 2;
  const rise = roofRise(pitch, halfCross);
  const ridgeStart = Math.min(centerAxis, axisMin + halfCross);
  const ridgeEnd = Math.max(centerAxis, axisMax - halfCross);

  if (ridgeEnd <= ridgeStart) {
    addPyramidRoof(mesh, outline, eaveHeight, pitch);
    return;
  }

  const heightAtCross = (point: PointXZ) =>
    eaveHeight +
    Math.round(
      rise * (1 - Math.abs(crossCoordinate(point) - centerCross) / halfCross),
    );
  const longRegion = clip(outline, axisValue, ridgeStart, ridgeEnd);
  for (const side of [crossMin, crossMax]) {
    const sidePolygon = clip(
      longRegion,
      crossCoordinate,
      side <= centerCross ? crossMin : centerCross,
      side >= centerCross ? crossMax : centerCross,
    );
    addPolygonRoof(mesh, sidePolygon, eaveHeight, heightAtCross);
  }

  const ridgeStartPoint: PointXZ =
    axis === "x" ? [ridgeStart, centerCross] : [centerCross, ridgeStart];
  const ridgeEndPoint: PointXZ =
    axis === "x" ? [ridgeEnd, centerCross] : [centerCross, ridgeEnd];
  const leftEnd = clip(outline, axisValue, axisMin, ridgeStart);
  const rightEnd = clip(outline, axisValue, ridgeEnd, axisMax);
  for (const [region, ridge] of [
    [leftEnd, ridgeStartPoint],
    [rightEnd, ridgeEndPoint],
  ] as const) {
    for (const side of [crossMin, crossMax]) {
      const half = clip(
        region,
        crossCoordinate,
        side <= centerCross ? crossMin : centerCross,
        side >= centerCross ? crossMax : centerCross,
      );
      if (half.length < 2) continue;
      const peak: PointXYZ = [ridge[0], eaveHeight + rise, ridge[1]];
      const fan: PointXYZ[] = [
        peak,
        ...half.map(([x, z]) => [x, eaveHeight, z] as PointXYZ),
      ];
      for (let index = 1; index < fan.length - 1; index += 1) {
        mesh.addTriangle(fan[0], fan[index], fan[index + 1], [0, 1, 0]);
      }
    }
  }
}

function addShedRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  eaveHeight: number,
  slopeDir: "n" | "e" | "s" | "w",
  pitch: "low" | "medium" | "steep",
): void {
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const alongX = slopeDir === "e" || slopeDir === "w";
  const min = alongX ? minX : minZ;
  const max = alongX ? maxX : maxZ;
  const highAtMax = slopeDir === "s" || slopeDir === "w";
  const rise = roofRise(pitch, max - min);
  const heightAt = (point: PointXZ) => {
    const coordinate = alongX ? point[0] : point[1];
    const progress = highAtMax
      ? (coordinate - min) / (max - min)
      : (max - coordinate) / (max - min);
    return eaveHeight + Math.round(rise * progress);
  };
  addPolygonRoof(mesh, outline, eaveHeight, heightAt);
}

function addMansardRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  eaveHeight: number,
  pitch: "low" | "medium" | "steep",
): void {
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const inset = Math.max(
    1,
    Math.min(3, Math.floor(Math.min(maxX - minX, maxZ - minZ) / 4)),
  );
  const inner = outline.map(
    ([x, z]) =>
      [
        (minX + maxX) / 2 +
          Math.round(
            (x - (minX + maxX) / 2) * (1 - (2 * inset) / (maxX - minX)),
          ),
        (minZ + maxZ) / 2 +
          Math.round(
            (z - (minZ + maxZ) / 2) * (1 - (2 * inset) / (maxZ - minZ)),
          ),
      ] as PointXZ,
  );
  const rise = roofRise(pitch, inset);
  for (let index = 0; index < outline.length; index += 1) {
    const next = (index + 1) % outline.length;
    const a = outline[index];
    const b = outline[next];
    const c = inner[next];
    const d = inner[index];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    mesh.addQuad(
      [a[0], eaveHeight, a[1]],
      [b[0], eaveHeight, b[1]],
      [c[0], eaveHeight + rise, c[1]],
      [d[0], eaveHeight + rise, d[1]],
      [dz, 0, -dx],
    );
  }
  mesh.addConvexPolygon(
    inner.map(([x, z]) => [x, eaveHeight + rise, z]),
    [0, 1, 0],
  );
}

function addSawtoothRoof(
  mesh: MeshBuilder,
  outline: readonly PointXZ[],
  eaveHeight: number,
  ridgeAxis: "x" | "z",
  pitch: "low" | "medium" | "steep",
  count: number,
): void {
  const { minX, maxX, minZ, maxZ } = bounds(outline);
  const across =
    ridgeAxis === "x"
      ? (point: PointXZ) => point[1]
      : (point: PointXZ) => point[0];
  const min = ridgeAxis === "x" ? minZ : minX;
  const max = ridgeAxis === "x" ? maxZ : maxX;
  const span = max - min;
  const rise = roofRise(pitch, Math.ceil(span / count));
  for (let tooth = 0; tooth < count; tooth += 1) {
    const start = min + Math.round((tooth * span) / count);
    const end = min + Math.round(((tooth + 1) * span) / count);
    const region = clip(outline, across, start, end);
    if (region.length < 3) continue;
    const heightAt = (point: PointXZ) =>
      eaveHeight + Math.round((rise * (across(point) - start)) / (end - start));
    addPolygonRoof(mesh, region, eaveHeight, heightAt);

    if (tooth > 0) {
      const seam = clip(outline, across, start, start);
      const seamPoints = seam.filter(
        (point, index) =>
          index === 0 ||
          point[0] !== seam[index - 1][0] ||
          point[1] !== seam[index - 1][1],
      );
      if (seamPoints.length >= 2) {
        const low = seamPoints[0];
        const high = seamPoints.at(-1)!;
        const dx = high[0] - low[0];
        const dz = high[1] - low[1];
        mesh.addQuad(
          [low[0], eaveHeight, low[1]],
          [low[0], eaveHeight + rise, low[1]],
          [high[0], eaveHeight + rise, high[1]],
          [high[0], eaveHeight, high[1]],
          [dz, 0, -dx],
        );
      }
    }
  }
}

export function buildRoofMesh(
  name: string,
  outline: readonly PointXZ[],
  eaveHeight: number,
  roof: Roof,
): ReturnType<MeshBuilder["finish"]> {
  const mesh = new MeshBuilder(name);
  const overhang =
    roof.type === "flat" || roof.type === "sawtooth"
      ? 0
      : (roof.overhang_px ?? 0);
  const roofOutline = roofPointForOverhang(outline, overhang);
  if (roof.type === "flat") {
    addFlatRoof(mesh, roofOutline, eaveHeight, roof.parapet_px ?? 0);
  } else if (roof.type === "gable") {
    addGableRoof(mesh, roofOutline, eaveHeight, roof.ridge_axis, roof.pitch);
  } else if (roof.type === "shed") {
    addShedRoof(mesh, roofOutline, eaveHeight, roof.slope_dir, roof.pitch);
  } else if (roof.type === "pyramid") {
    addPyramidRoof(mesh, roofOutline, eaveHeight, roof.pitch);
  } else if (roof.type === "hip") {
    addHipRoof(mesh, roofOutline, eaveHeight, roof.pitch);
  } else if (roof.type === "mansard") {
    addMansardRoof(mesh, roofOutline, eaveHeight, roof.pitch);
  } else {
    addSawtoothRoof(
      mesh,
      roofOutline,
      eaveHeight,
      roof.ridge_axis,
      roof.pitch,
      roof.count,
    );
  }
  return mesh.finish();
}

export function maximumRoofRise(
  roof: Roof,
  width: number,
  depth: number,
): number {
  if (roof.type === "flat") return roof.parapet_px ?? 0;
  if (roof.type === "sawtooth") {
    const span = roof.ridge_axis === "x" ? depth : width;
    return roofRise(roof.pitch, Math.ceil(span / roof.count));
  }
  if (roof.type === "gable") {
    const span = roof.ridge_axis === "x" ? depth : width;
    return roofRise(roof.pitch, span / 2);
  }
  if (roof.type === "shed") {
    const span =
      roof.slope_dir === "n" || roof.slope_dir === "s" ? depth : width;
    return roofRise(roof.pitch, span);
  }
  if (roof.type === "mansard") {
    return roofRise(
      roof.pitch,
      Math.max(1, Math.min(3, Math.floor(Math.min(width, depth) / 4))),
    );
  }
  return roofRise(roof.pitch, Math.min(width, depth) / 2);
}
