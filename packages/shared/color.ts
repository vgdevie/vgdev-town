export type Rgb = readonly [number, number, number];

export type Lab = readonly [number, number, number];

function srgbChannelToLinear(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function srgbToLab(rgb: Rgb): Lab {
  const r = srgbChannelToLinear(rgb[0]);
  const g = srgbChannelToLinear(rgb[1]);
  const b = srgbChannelToLinear(rgb[2]);

  const x =
    (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z =
    (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;

  const pivot = (value: number) =>
    value > 0.008856
      ? value ** (1 / 3)
      : 7.787 * value + 16 / 116;

  const fx = pivot(x);
  const fy = pivot(y);
  const fz = pivot(z);
  return [
    116 * fy - 16,
    500 * (fx - fy),
    200 * (fy - fz),
  ];
}

function degrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

function radians(degreesValue: number): number {
  return (degreesValue * Math.PI) / 180;
}

export function ciede2000(left: Lab, right: Lab): number {
  const [l1, a1, b1] = left;
  const [l2, a2, b2] = right;
  const lMean = (l1 + l2) / 2;
  const c1 = Math.sqrt(a1 * a1 + b1 * b1);
  const c2 = Math.sqrt(a2 * a2 + b2 * b2);
  const cMean = (c1 + c2) / 2;
  const cMean7 = cMean ** 7;
  const g = 0.5 * (1 - Math.sqrt(cMean7 / (cMean7 + 25 ** 7)));
  const a1p = (1 + g) * a1;
  const a2p = (1 + g) * a2;
  const c1p = Math.sqrt(a1p * a1p + b1 * b1);
  const c2p = Math.sqrt(a2p * a2p + b2 * b2);
  const h1p =
    b1 === 0 && a1p === 0 ? 0 : degrees(Math.atan2(b1, a1p) % (2 * Math.PI));
  const h2p =
    b2 === 0 && a2p === 0 ? 0 : degrees(Math.atan2(b2, a2p) % (2 * Math.PI));
  const h1 = h1p < 0 ? h1p + 360 : h1p;
  const h2 = h2p < 0 ? h2p + 360 : h2p;

  let dhp = h2 - h1;
  if (Math.abs(dhp) > 180) dhp -= 360 * Math.sign(dhp);
  const dh = dhp;
  let hp = h1 + h2;
  if (Math.abs(h1 - h2) > 180) hp += 360;
  hp /= 2;
  if (Math.abs(h1 - h2) <= 180) hp = (h1 + h2) / 2;

  const t =
    1 -
    0.17 * Math.cos(radians(hp - 30)) +
    0.24 * Math.cos(radians(2 * hp)) +
    0.32 * Math.cos(radians(3 * hp + 6)) -
    0.20 * Math.cos(radians(4 * hp - 63));
  const deltaLp = l2 - l1;
  const deltaCp = c2p - c1p;
  const deltaHp = 2 * Math.sqrt(c1p * c2p) * Math.sin(radians(dh / 2));
  const sl = 1 + (0.015 * (lMean - 50) ** 2) / Math.sqrt(20 + (lMean - 50) ** 2);
  const sc = 1 + 0.045 * ((c1p + c2p) / 2);
  const sh = 1 + 0.015 * ((c1p + c2p) / 2) * t;
  const deltaTheta =
    30 *
    Math.exp(-(((hp - 275) / 25) ** 2));
  const cMeanP = (c1p + c2p) / 2;
  const cMeanP7 = cMeanP ** 7;
  const rc = 2 * Math.sqrt(cMeanP7 / (cMeanP7 + 25 ** 7));
  const rt = -Math.sin(radians(2 * deltaTheta)) * rc;

  return Math.sqrt(
    (deltaLp / sl) ** 2 +
      (deltaCp / sc) ** 2 +
      (deltaHp / sh) ** 2 +
      rt * (deltaCp / sc) * (deltaHp / sh),
  );
}

export function medianRgb(samples: readonly Rgb[]): Rgb {
  if (samples.length === 0) throw new Error("Cannot sample an empty region");
  const median = (channel: 0 | 1 | 2) =>
    [...samples.map((rgb) => rgb[channel])].sort((a, b) => a - b)[
      Math.floor(samples.length / 2)
    ];
  return [median(0), median(1), median(2)];
}

export function nearestPaletteIndex(
  palette: Uint8Array,
  rgb: Rgb,
): { index: number; deltaE: number } {
  let selected = 0;
  let bestDistance = Infinity;
  const lab = srgbToLab(rgb);
  for (let index = 0; index < palette.length / 4; index += 1) {
    const offset = index * 4;
    const paletteRgb: Rgb = [
      palette[offset],
      palette[offset + 1],
      palette[offset + 2],
    ];
    const distance = ciede2000(lab, srgbToLab(paletteRgb));
    if (distance < bestDistance) {
      selected = index;
      bestDistance = distance;
    }
  }
  return { index: selected, deltaE: bestDistance };
}
