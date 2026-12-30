/** createTile: build tool button with icon, caption and zone colour and density marks. */
import { createIcon, type IconName } from "../icons";

export type ZoneKind =
  | "residential"
  | "commercial"
  | "office"
  | "industrial"
  | "logistics"
  | "mixed";

export interface TileLook {
  zone?: ZoneKind;
  density?: 1 | 2 | 3;
}

/** Colour and density marks of the zone tools; ids match the tool registry. */
export const ZONE_TILE_LOOKS: Readonly<Record<string, TileLook>> = {
  "zone-residential-low": { zone: "residential", density: 1 },
  "zone-residential-medium": { zone: "residential", density: 2 },
  "zone-residential-high": { zone: "residential", density: 3 },
  "zone-commercial-low": { zone: "commercial", density: 1 },
  "zone-commercial-high": { zone: "commercial", density: 3 },
  "zone-office-low": { zone: "office", density: 1 },
  "zone-office-high": { zone: "office", density: 3 },
  "zone-industrial-low": { zone: "industrial", density: 1 },
  "zone-industrial-high": { zone: "industrial", density: 3 },
  "zone-logistics": { zone: "logistics" },
  "zone-mixed": { zone: "mixed" },
};

const artwork: Readonly<Record<string, string>> = {
  roads: "roads",
  "manual-services": "services",
  "zone-residential-low": "housing-low",
  "zone-residential-medium": "housing-medium",
  "zone-residential-high": "housing-high",
  "zone-commercial-low": "retail-low",
  "zone-commercial-high": "retail-high",
  "zone-office-low": "offices-low",
  "zone-office-high": "offices-high",
  "zone-industrial-low": "industry-low",
  "zone-industrial-high": "industry-high",
  "zone-logistics": "logistics",
  "zone-mixed": "mixed",
};

export function createTile(
  id: string,
  icon: IconName,
  caption: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "build-tools__item";
  button.dataset.toolId = id;
  const badge = document.createElement("span");
  badge.className = "build-tools__badge";
  if (artwork[id]) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = "/assets/tool-icons/" + artwork[id] + ".png";
    badge.append(image);
  } else badge.append(createIcon(icon));
  const label = document.createElement("span");
  label.className = "build-tools__caption";
  label.textContent = caption;
  button.append(badge, label);
  const look = ZONE_TILE_LOOKS[id];
  if (look?.zone) button.dataset.zone = look.zone;
  if (look?.density) {
    const pips = document.createElement("span");
    pips.className = "build-tools__density";
    pips.setAttribute("aria-hidden", "true");
    for (let level = 1; level <= 3; level++) {
      const pip = document.createElement("i");
      if (level <= look.density) pip.dataset.on = "";
      pips.append(pip);
    }
    button.append(pips);
  }
  return button;
}
