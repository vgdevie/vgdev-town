/** createIcon: inline SVG icons for the interface, selected by IconName. */
export type IconName =
  | "map"
  | "settings"
  | "terrain"
  | "menu"
  | "pause"
  | "play"
  | "fast-forward"
  | "hammer"
  | "close"
  | "arrow-left"
  | "arrow-right"
  | "volume-on"
  | "volume-off"
  | "undo"
  | "redo"
  | "plus"
  | "minus"
  | "road"
  | "dirt-road"
  | "street-road"
  | "street-oneway"
  | "regional-road"
  | "transit-road"
  | "transit-oneway"
  | "highway"
  | "ramp"
  | "raise"
  | "lower"
  | "smooth"
  | "water"
  | "demolish"
  | "eyedropper"
  | "debug"
  | "home"
  | "work"
  | "shop"
  | "warehouse"
  | "remove-marker"
  | "wall"
  | "building"
  | "graph"
  | "zones"
  | "layers"
  | "dice";

const paths: Record<IconName, string> = {
  map: "M3 6.5 8 4l8 3 5-2.5v13L16 20l-8-3-5 2.5v-13ZM8 4v13m8-10v13",
  settings:
    "M10.5 3h3l.5 2.5 1.8.7 2.1-1.4 1.3 1.3-1.4 2.1.7 1.8 2.5.5v3l-2.5.5-.7 1.8 1.4 2.1-1.3 1.3-2.1-1.4-1.8.7-.5 2.5h-3l-.5-2.5-1.8-.7-2.1 1.4-1.3-1.3 1.4-2.1-.7-1.8-2.5-.5v-3l2.5-.5.7-1.8-1.4-2.1 1.3-1.3 2.1 1.4 1.8-.7L10.5 3ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  terrain: "m3 19 6-10 4 6 3-4 5 8H3Zm6-10 3-5 3 5",
  menu: "M4 6h16M4 12h16M4 18h16",
  pause: "M7 5h3v14H7V5Zm7 0h3v14h-3V5Z",
  play: "m7 4 13 8-13 8V4Z",
  "fast-forward": "m3 5 9 7-9 7V5Zm9 0 9 7-9 7V5Z",
  hammer: "m14 4 2-2 5 5-2 2-1-1-8 8-2 4-4 1 1-4 8-8-1-1 2-2Z",
  close: "M5 5l14 14M19 5 5 19",
  "arrow-left": "M19 12H5m7-7-7 7 7 7",
  "arrow-right": "M5 12h14m-7-7 7 7-7 7",
  "volume-on": "M11 5 6 9H3v6h3l5 4V5m4 3a5 5 0 0 1 0 8m2-11a9 9 0 0 1 0 14",
  "volume-off": "M11 5 6 9H3v6h3l5 4V5m5 3 6 6m0-6-6 6",
  undo: "M9 7 4 12l5 5M4 12h10a5 5 0 0 1 5 5",
  redo: "m15 7 5 5-5 5m5-5H10a5 5 0 0 0-5 5",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  road: "M6 3 3 21m15-18 3 18M12 4v3m0 4v3m0 4v3",
  "dirt-road": "M6 3 3 21m15-18 3 18M11 5h2m-3 5h2m1 5h2m-4 4h2",
  "street-road": "M6 3 3 21m15-18 3 18M12 4v3m0 4v3m0 4v3",
  "street-oneway": "M6 3 3 21m15-18 3 18M12 18V7m-3 3 3-3 3 3",
  "regional-road": "M5 3 2 21M19 3l3 18M10 4v4m4-4v4m-4 4v4m4-4v4m-4 4v1m4-1v1",
  "transit-road": "M5 3 2 21M19 3l3 18M10 3v18m4-18v18",
  "transit-oneway":
    "M5 3 2 21M19 3l3 18M9 18V7m-2 2 2-2 2 2m4 9V7m-2 2 2-2 2 2",
  highway:
    "M4 3 2 21M20 3l2 18M11 3v18m2-18v18M6 16V9m-2 2 2-2 2 2m10 5V9m-2 2 2-2 2 2",
  ramp: "M4 3 2 21m9-18-1 10m0 0c0 4 3 6 9 8M18 3l2 7m-4-1 4 1 1-4",
  raise: "M3 19h18M5 16l4-5 3 3 3-4 4 6M12 9V3m-3 3 3-3 3 3",
  lower: "M3 19h18M5 16l4-5 3 3 3-4 4 6M12 3v6m-3-3 3 3 3-3",
  smooth: "M3 19h18M4 15c3-7 5-7 8-2s5 5 8-1M7 6h10m-3-3 3 3-3 3",
  water:
    "M12 3c-2 3-5 6-5 10a5 5 0 0 0 10 0c0-4-3-7-5-10ZM4 20c2-1 3-1 5 0s3 1 5 0 3-1 6 0",
  demolish:
    "M3 17h18M5 17v-5h10l3 3h2v2M7 12V8h6l2 4M6 20h12M7 20v1m10-1v1M3 9h3",
  eyedropper: "m14 4 6 6m-4-4 3-3 2 2-3 3M5 15l9-9 4 4-9 9H5v-4Zm0 4-2 2",
  debug:
    "M8 9h8v8a4 4 0 0 1-8 0V9Zm1-3 1 3m5-3-1 3M5 11h3m8 0h3M5 16h3m8 0h3m-4-7V7a3 3 0 0 0-6 0v2",
  home: "m3 11 9-7 9 7M5 10v10h14V10m-9 10v-6h4v6",
  work: "M4 8h16v12H4V8Zm5 0V5h6v3M4 13h16m-9 0v2h2v-2",
  shop: "M4 10h16v10H4V10ZM3 10l2-5h14l2 5M8 20v-6h4v6m3-6h3",
  warehouse: "m3 9 9-5 9 5v11H3V9Zm4 11v-7h10v7m-10-4h10",
  "remove-marker":
    "M12 21s-6-5-6-11a6 6 0 1 1 12 0c0 6-6 11-6 11Zm-2-13 4 4m0-4-4 4",
  wall: "M3 5h18v14H3V5Zm0 5h18M3 15h18M9 5v5m6 0v5m-6 0v4",
  building:
    "M3 20h18M5 20V10h14v10M3 10l9-6 9 6M10 20v-5h4v5M7 13h1m8 0h1M12 4V2h3",
  graph: "M5 5h14v14H5V5Zm0 7h14M12 5v14M5 5l7 7 7-7m-14 14 7-7 7 7",
  zones: "M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z",
  layers: "m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
  dice: "M4 4h16v16H4V4Zm4 3.5h.01M16 7.5h.01M12 12h.01M8 16.5h.01M16 16.5h.01",
};

export function createIcon(name: IconName): SVGSVGElement {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "24");
  icon.setAttribute("height", "24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "1.8");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths[name]);
  icon.append(path);
  return icon;
}
