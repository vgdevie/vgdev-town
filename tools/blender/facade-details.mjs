import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

const { blenderEpsilonMeters, flatDetailMaxDepthMeters } =
  GAME_CONSTANTS.building;
const pixelMeters = GAME_CONSTANTS.grid.metersPerPixel;
const epsilon = blenderEpsilonMeters / pixelMeters;
const cross = ([x, y], [u, v]) => x * v - y * u;
const minus = ([x, y], [u, v]) => [x - u, y - v];
const axes = [0, 2];
const planar = (point, axis) => point.filter((_, i) => i !== axis);
const overlaps = (a, b) =>
  a.low.every((low, i) => low <= b.high[i] && a.high[i] >= b.low[i]);

function projection(chart, axis) {
  const points = chart.points.map((point) => planar(point, axis));
  const [a, b, c] = points;
  const ab = minus(b, a);
  const ac = minus(c, a);
  const area = cross(ab, ac);
  if (!area) return null;
  const depths = chart.points.map((point) => point[axis]);
  return {
    chart,
    points,
    low: a.map((_, i) => Math.min(...points.map((p) => p[i]))),
    high: a.map((_, i) => Math.max(...points.map((p) => p[i]))),
    depths,
    area,
    sample(p) {
      if (p.some((v, i) => v < this.low[i] || v > this.high[i])) return;
      const ap = minus(p, a);
      const wb = cross(ap, ac) / area;
      const wc = cross(ab, ap) / area;
      const weight = [1 - wb - wc, wb, wc];
      if (weight.every((w) => w >= -Number.EPSILON))
        return {
          chart,
          weight,
          depth: weight.reduce((sum, w, i) => sum + w * depths[i], 0),
        };
    },
  };
}

function intersectionArea(subject, clip) {
  let points = subject.points;
  const sign = Math.sign(clip.area);
  for (const [index, a] of clip.points.entries()) {
    const edge = minus(clip.points[(index + 1) % clip.points.length], a);
    const input = points;
    points = [];
    for (const [i, p] of input.entries()) {
      const q = input[(i + 1) % input.length];
      const dp = sign * cross(edge, minus(p, a));
      const dq = sign * cross(edge, minus(q, a));
      if (dp >= 0) points.push(p);
      if (dp < 0 !== dq < 0)
        points.push(p.map((v, j) => v + ((q[j] - v) * dp) / (dp - dq)));
    }
  }
  return Math.abs(
    points.reduce(
      (area, p, i) => area + cross(p, points[(i + 1) % points.length]),
      0,
    ),
  );
}

function components(details) {
  // glTF can split vertices at UV and material seams; weld positions for classification.
  const byPoint = new Map();
  for (const chart of details) {
    for (const point of chart.points) {
      const key = point.join(",");
      if (!byPoint.has(key)) byPoint.set(key, []);
      byPoint.get(key).push(chart);
    }
  }
  const seen = new Set();
  const visitedPoints = new Set();
  return details.flatMap((chart) => {
    if (seen.has(chart)) return [];
    const part = [chart];
    seen.add(chart);
    for (const face of part) {
      for (const point of face.points) {
        const key = point.join(",");
        if (visitedPoints.has(key)) continue;
        visitedPoints.add(key);
        for (const neighbor of byPoint.get(key)) {
          if (seen.has(neighbor)) continue;
          seen.add(neighbor);
          part.push(neighbor);
        }
      }
    }
    return [part];
  });
}

export function facadeDetails(charts) {
  const shape = charts.filter(({ shape }) => shape);
  const details = charts.filter(({ shape }) => !shape);
  const index = new Map(
    axes.map((axis) => [
      axis,
      {
        shape: shape.map((chart) => projection(chart, axis)).filter(Boolean),
        details: details
          .map((chart) => projection(chart, axis))
          .filter(Boolean),
      },
    ]),
  );
  const walls = new Map();
  for (const [axis, faces] of index) {
    for (const face of faces.shape) {
      if (!face.chart.normal.every((n, i) => i === axis || n === 0)) continue;
      const side = Math.sign(face.chart.normal[axis]);
      const depth = face.depths[0];
      const key = `${axis},${side},${depth}`;
      if (!walls.has(key)) walls.set(key, { axis, side, depth, faces: [] });
      walls.get(key).faces.push(face);
    }
  }

  const attachments = new Map();
  for (const part of components(details)) {
    for (const wall of walls.values()) {
      const { axis, side, depth, faces } = wall;
      let low = Infinity;
      let high = -Infinity;
      for (const chart of part) {
        for (const point of chart.points) {
          const offset = side * (point[axis] - depth);
          low = Math.min(low, offset);
          high = Math.max(high, offset);
        }
      }
      if (
        Math.abs(low) > epsilon ||
        high * pixelMeters > flatDetailMaxDepthMeters + blenderEpsilonMeters
      )
        continue;
      const projected = part
        .map((chart) => projection(chart, axis))
        .filter(Boolean);
      if (
        !projected.some(({ chart }) => chart.normal[axis] * side > 0) ||
        !projected.every(
          (face) =>
            faces.reduce(
              (area, wallFace) =>
                area +
                (overlaps(face, wallFace)
                  ? intersectionArea(face, wallFace)
                  : 0),
              0,
            ) >=
            Math.abs(face.area) - epsilon,
        )
      )
        continue;
      for (const chart of part) attachments.set(chart, wall);
      break;
    }
  }

  return {
    isBaked: (chart) => attachments.has(chart),
    sampler(chart, bounds) {
      if (!details.length) return;
      if (!chart.shape || chart.normal[1] !== 0) return;
      const axis = axes.find((i) => chart.normal[i] !== 0);
      if (
        axis === undefined ||
        chart.normal.some((n, i) => i !== axis && n !== 0)
      )
        return;
      const side = Math.sign(chart.normal[axis]);
      const depth = chart.points[0][axis];
      const wall = walls.get(`${axis},${side},${depth}`);
      const faces = index.get(axis);
      const candidates = faces.details.filter((face) => {
        const attachment = attachments.get(face.chart);
        return (
          (!attachment || attachment === wall) &&
          face.chart.normal[axis] * side > 0 &&
          overlaps(bounds, face) &&
          face.depths.some((d) => (d - depth) * side >= 0)
        );
      });
      if (!candidates.length) return;
      const blockers = faces.shape.filter(
        (face) =>
          overlaps(bounds, face) &&
          face.depths.some((d) => (d - depth) * side > 0),
      );
      return (p) => {
        // A wall in front of this receiver terminates the projection, even
        // when the decoration is between the two walls.
        if (
          blockers.some(
            (face) => (face.sample(p)?.depth - depth) * side > epsilon,
          )
        )
          return;
        let close;
        let distant;
        for (const face of candidates) {
          const sample = face.sample(p);
          if (!sample || (sample.depth - depth) * side < -epsilon) continue;
          if (!distant || (sample.depth - distant.depth) * side > epsilon)
            distant = sample;
          if (
            attachments.has(sample.chart) &&
            (!close || (sample.depth - close.depth) * side > epsilon)
          )
            close = sample;
        }
        return { close, distant };
      };
    },
  };
}
