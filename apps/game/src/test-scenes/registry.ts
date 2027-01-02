/** TEST_SCENES registry of deterministic debug scenes and the road preview viewport. */
export interface TestScene {
  id: string;
  description: string;
  area: string;
  defaultCamera: string;
  viewport?: { width: number; height: number };
}

export const ROAD_PREVIEW_VIEWPORT = { width: 1600, height: 900 };

export const TEST_SCENES: readonly TestScene[] = [
  {
    id: "menu_planet",
    description: "Standalone orbital menu preview",
    area: "ui",
    defaultCamera: "0",
    viewport: { width: 1280, height: 720 },
  },
  {
    id: "grid_basic",
    description: "Basic generated world and editable terrain",
    area: "chunks",
    defaultCamera: "0",
  },
  {
    id: "chunk_seams",
    description: "Terrain continuity at chunk borders",
    area: "chunks",
    defaultCamera: "0",
  },
  {
    id: "surface_paint",
    description: "Six painted surfaces on flat and sloping ground",
    area: "terrain",
    defaultCamera: "0",
  },
  {
    id: "surface_smoothing",
    description: "Rounded terrain surface boundaries",
    area: "terrain",
    defaultCamera: "0",
  },
  {
    id: "chunk_streaming",
    description: "Streaming terrain, roads, and build tools",
    area: "chunks",
    defaultCamera: "0",
  },
  {
    id: "fog_ring",
    description: "Playable boundary and fog ring",
    area: "chunks",
    defaultCamera: "0",
  },
  {
    id: "cliff_corners",
    description: "Terrain cliff corner geometry",
    area: "terrain",
    defaultCamera: "0",
  },
  {
    id: "road_catalog",
    description: "Road piece catalog reference",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "building_preview",
    description: "Generated building with facade atlas materials",
    area: "buildings",
    defaultCamera: "iso",
    viewport: { width: 1200, height: 900 },
  },
  {
    id: "building_construction",
    description: "Houses and a tower while they are being built",
    area: "buildings",
    defaultCamera: "0",
    viewport: { width: 1280, height: 720 },
  },
  {
    id: "road_paths",
    description: "Road path planning references",
    area: "roads",
    defaultCamera: "0",
    viewport: ROAD_PREVIEW_VIEWPORT,
  },
  {
    id: "road_diagonal_intersections",
    description: "Diagonal road intersection references",
    area: "roads",
    defaultCamera: "0",
    viewport: ROAD_PREVIEW_VIEWPORT,
  },
  {
    id: "road_surfaces",
    description: "Road surface mesh reference",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_connections",
    description: "Road connection and merge geometry",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "traffic_intersection",
    description: "Deterministic low-poly vehicles at a four-way junction",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "traffic_congestion",
    description: "Lane congestion overlay by measured speed ratio",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "traffic_transit",
    description: "Live gate-to-gate traffic on a generated regional highway",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "traffic_city",
    description: "Live freight trips between depot and shop markers",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "traffic_bench",
    description: "Deterministic traffic benchmark city",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "traffic_10k",
    description: "256-tile traffic benchmark with a 10k vehicle target",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "traffic_20k",
    description: "1024-tile traffic benchmark with a 20k vehicle target",
    area: "traffic",
    defaultCamera: "0",
  },
  {
    id: "road_median_diagonal",
    description: "Highway median on diagonal roads",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_levels",
    description: "Roads at multiple elevation levels",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_ramp_river",
    description: "Road ramps beside a river",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_ramp_diagonal_bridge",
    description: "Diagonal ramp bridges on columns",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_bridge_junctions",
    description: "Mixed-profile T, X and corner branches on bridge decks",
    area: "roads",
    defaultCamera: "0",
    viewport: ROAD_PREVIEW_VIEWPORT,
  },
  {
    id: "road_bridge_crossing",
    description: "Level 1 and level 2 bridges crossing on shared tiles",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_highway_mountains",
    description: "Highway through mountain terrain",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_highway_median_ramp",
    description: "Highway median and ramp geometry",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_highway_ramp_fork",
    description: "Two highway-ramp branches and merges",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_auxiliary_lanes",
    description: "Acceleration and deceleration lanes",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_highway_ramp_split",
    description:
      "Highway lanes split into and merge from parallel one-lane ramps",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_junction_corners",
    description: "Road junction corner details",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "road_bridges",
    description: "Bridge geometry and shadows",
    area: "roads",
    defaultCamera: "0",
  },
  {
    id: "water_river_3drops",
    description: "River with three water drops",
    area: "water",
    defaultCamera: "0",
  },
  {
    id: "water_depths",
    description: "Water surface depth levels",
    area: "water",
    defaultCamera: "0",
  },
  {
    id: "water_slope_seam",
    description: "Water flow across a slope seam",
    area: "water",
    defaultCamera: "0",
  },
  {
    id: "quay",
    description: "Water-facing quay and parapet",
    area: "walls",
    defaultCamera: "0",
  },
];
