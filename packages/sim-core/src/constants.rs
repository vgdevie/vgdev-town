//! Rust mirror of the shared game constants.
// Generated from packages/shared/constants.ts. Do not edit by hand.

pub mod grid {
    pub const METERS_PER_TILE: i32 = 10;
    pub const TEXTURE_PIXELS_PER_TILE: i32 = 32;
    pub const PIXELS_PER_METER: f64 = 3.2;
    pub const METERS_PER_PIXEL: f64 = 0.3125;
    pub const PROP_CELLS_PER_TILE_EDGE: i32 = 4;
    pub const METERS_PER_PROP_CELL: f64 = 2.5;
    pub const PIXELS_PER_PROP_CELL: i32 = 8;
    pub const TILES_PER_CHUNK_EDGE: i32 = 16;
    pub const METERS_PER_CHUNK_EDGE: i32 = 160;
    pub const CHUNKS_PER_OPENING_BLOCK_EDGE: i32 = 2;
    pub const TILES_PER_OPENING_BLOCK_EDGE: i32 = 32;
    pub const METERS_PER_OPENING_BLOCK_EDGE: i32 = 320;
    pub const CHUNKS_PER_SIMULATION_REGION_EDGE: i32 = 4;
    pub const TILES_PER_SIMULATION_REGION_EDGE: i32 = 64;
    pub const METERS_PER_SIMULATION_REGION_EDGE: i32 = 640;
    pub const WORLD_UNITS_PER_METER: i32 = 1;
}

pub mod coordinates {
    pub const TILE_COORDINATE_BITS: i32 = 32;
}

pub mod build_tools {
    pub const DEMOLISH_MAX_TILES: i32 = 4096;
}

pub mod terrain {
    pub const HEIGHT_STEP_METERS: f64 = 3.125;
    pub const HEIGHT_STEP_PIXELS: i32 = 10;
    pub const BRIDGE_LEVEL_STEPS: i32 = 2;
    pub const BRIDGE_LEVEL_METERS: f64 = 6.25;
    pub const BRIDGE_LEVEL_PIXELS: i32 = 20;
    pub const MAX_ROAD_RISE_STEPS_PER_TILE: i32 = 1;
    pub const MAX_CORNER_HEIGHT_DIFFERENCE_STEPS: i32 = 1;
    pub const MIN_BRUSH_TILES: i32 = 1;
    pub const MAX_BRUSH_TILES: i32 = 8;
    pub const STORED_HEIGHT_BITS: i32 = 16;
    pub const SEA_LEVEL_STEPS: i32 = 0;
    pub const CORNERS_PER_TILE: i32 = 4;
    pub const EDGE_BITS_PER_SIDE: i32 = 2;
    pub const NATURAL_CLIFF_MIN_STEPS: i32 = 2;
    pub const NORMALIZER_HALO_TILES: i32 = 2;
    pub const NORMALIZER_SMOOTHING_RADIUS_TILES: i32 = 1;
    pub const NORMALIZER_MINOR_DIFFERENCE_STEPS: i32 = 2;
    pub const NORMALIZER_PEAK_START_STEPS: i32 = 64;
    pub const NORMALIZER_PEAK_COMPRESSION: f64 = 0.5;
    pub const NORMALIZER_SAND_HEIGHT_ABOVE_SEA_STEPS: i32 = 1;
    pub const BRUSH_SIZES_TILES: [i32; 5] = [1, 3, 5, 7, 9];
    pub const DEFAULT_BRUSH_SIZE_TILES: i32 = 3;
    pub const SURFACE_GRASS: i32 = 0;
    pub const SURFACE_DIRT: i32 = 1;
    pub const SURFACE_SAND: i32 = 2;
    pub const SURFACE_ROCK: i32 = 3;
    pub const SURFACE_PAVEMENT: i32 = 4;
    pub const SURFACE_TILE: i32 = 5;
    pub const DISPLAY_SURFACE_SNOW: i32 = 6;
    pub const SNOW_LINE_STEPS: i32 = 22;
    pub const ALPINE_ROCK_STEPS: i32 = 13;
    pub const SURFACE_TRANSITION_BAND_PIXELS: i32 = 4;
    pub const SURFACE_HALO_TILES: i32 = 1;
    pub const SURFACE_TINT_SHADE_OFFSETS: [i32; 4] = [1, 2, 2, 3];
    pub const SURFACE_TINT_SHADE_OFFSET_CENTER: i32 = 2;
    pub const SURFACE_TINT_HASH_TX_MULTIPLIER: i32 = 73856093;
    pub const SURFACE_TINT_HASH_TZ_MULTIPLIER: i32 = 19349663;
    pub const SURFACE_TINT_HASH_MIX_MULTIPLIER: i32 = 83492791;
    pub const SURFACE_TINT_HASH_MIX_SHIFT: i32 = 16;
    pub const SURFACE_TINT_HASH_FINAL_SHIFT: i32 = 13;
    pub const LIGHTING_LEVELS: i32 = 4;
    pub const LIGHT_DIRECTION: [f64; 3] = [0.65, 0.4, 0.65];
    pub const BAYER4X4: [i32; 16] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    pub const PALETTE_SHADE_OFFSET: i32 = 2;
    pub const EDGE_NONE: i32 = 0;
    pub const EDGE_CLIFF: i32 = 1;
    pub const EDGE_RETAINING_WALL: i32 = 2;
    pub const WALL_DEPTH_BIAS: i32 = 1;
    pub const WALL_CAP_WIDTH_PIXELS: i32 = 2;
    pub const WALL_PLINTH_HEIGHT_PIXELS: i32 = 2;
    pub const QUAY_PARAPET_HEIGHT_PIXELS: i32 = 6;
    pub const QUAY_PARAPET_THICKNESS_PIXELS: i32 = 1;
    pub const WALL_RETAINING_TINT: [f64; 3] = [0.82, 0.84, 0.86];
    pub const WALL_CLIFF_TINT: [i32; 3] = [1, 1, 1];
    pub const WALL_QUAY_TINT: [f64; 3] = [0.92, 0.94, 0.96];
    pub const WALL_PLINTH_TINT: [f64; 3] = [0.48, 0.5, 0.52];
    pub const WALL_CAP_TINT: [f64; 3] = [1.08, 1.08, 1.08];
}

pub mod roads {
    pub const ROAD_MAX_LEVEL: i32 = 5;
    pub const ROAD_OTHER_LEVEL_OPACITY: f64 = 0.35;
    pub const ROAD_RULER_MAX_TILES: i32 = 30;
    pub const CATALOG_SCHEMA_VERSION: i32 = 3;
    pub const LANE_WIDTH_PIXELS: i32 = 10;
    pub const TURN_CORNER_SPEED_KMH: i32 = 15;
    pub const AUX_LANE_WARN_TILES: i32 = 3;
    pub const ROAD_MERGE_RECALC_RADIUS_TILES: i32 = 1;
    pub const BRIDGE_CLEARANCE_STEPS: i32 = 2;
    pub const MAX_BRIDGE_LEVELS: i32 = 2;
    pub const MAX_ROADS_PER_TILE: i32 = 2;
    pub const BRIDGE_PIER_SPACING_TILES: i32 = 3;
    pub const BRIDGE_MAX_SPAN_TILES: i32 = 5;
    pub const BRIDGE_FLAG: i32 = 1;
    pub const BRIDGE_SLAB_THICKNESS_STEPS: f64 = 0.5;
    pub const BRIDGE_PIER_WIDTH_PIXELS: i32 = 8;
    pub const BRIDGE_RAIL_HEIGHT_PIXELS: i32 = 3;
    pub const BRIDGE_RAIL_WIDTH_PIXELS: i32 = 1;
    pub const BRIDGE_BEAM_HEIGHT_PIXELS: i32 = 3;
    pub const BRIDGE_ABUTMENT_DEPTH_PIXELS: i32 = 8;
    pub const TRANSITION_LENGTH_TILES: i32 = 2;
    pub const STRAIGHT_LENGTH_TILES: i32 = 1;
    pub const AUX_FOOTPRINT_PADDING_TILES: i32 = 1;
    pub const RAMP_JUNCTION_FOOTPRINT_TILES: i32 = 2;
    pub const RAMP_JUNCTION_LENGTH_TILES: i32 = 3;
    pub const MESH_SURFACE_OFFSET_METERS: f64 = 0.03125;
    pub const MESH_MARKING_WIDTH_PIXELS: i32 = 1;
    pub const MESH_MARKING_DASH_PIXELS: i32 = 4;
    pub const MESH_CROSSWALK_STRIPE_WIDTH_PIXELS: i32 = 1;
    pub const MESH_CROSSWALK_STRIPE_GAP_PIXELS: i32 = 4;
    pub const MESH_CROSSWALK_INSET_PIXELS: i32 = 4;
    pub const MESH_CROSSWALK_STRIPE_COUNT: i32 = 3;
    pub const MESH_LONG_MARKING_DASH_PIXELS: i32 = 10;
    pub const MESH_LONG_MARKING_PERIOD_PIXELS: i32 = 32;
    pub const MESH_AUX_LANE_DASH_PIXELS: i32 = 8;
    pub const MESH_AUX_LANE_GAP_PIXELS: i32 = 8;
    pub const MEDIAN_BARRIER_WIDTH_PIXELS: i32 = 2;
    pub const MEDIAN_BARRIER_HEIGHT_PIXELS: i32 = 4;
    pub const MESH_ASPHALT_PALETTE_INDEX: i32 = 70;
    pub const MESH_REGIONAL_ASPHALT_PALETTE_INDEX: i32 = 67;
    pub const MESH_HIGHWAY_ASPHALT_PALETTE_INDEX: i32 = 64;
    pub const MESH_SHOULDER_PALETTE_INDEX: i32 = 71;
    pub const MESH_SIDEWALK_PALETTE_INDEX: i32 = 74;
    pub const MESH_CURB_PALETTE_INDEX: i32 = 77;
    pub const MESH_CURB_WIDTH_PIXELS: i32 = 1;
    pub const MESH_SIDEWALK_JOINT_PALETTE_INDEX: i32 = 72;
    pub const MESH_SIDEWALK_JOINT_SPACING_PIXELS: i32 = 8;
    pub const MESH_SURFACE_NOISE_MODULUS: i32 = 7;
    pub const MESH_SURFACE_NOISE_X_MULTIPLIER: i32 = 17;
    pub const MESH_SURFACE_NOISE_Z_MULTIPLIER: i32 = 31;
    pub const MESH_SURFACE_NOISE_AMPLITUDE: i32 = 2;
    pub const BRIDGE_CONCRETE_PALETTE_INDEX: i32 = 74;
    pub const MESH_MARKING_PALETTE_INDEX: i32 = 79;
    pub const MESH_DIRT_PALETTE_INDEX: i32 = 23;
    pub const MESH_EMPTY_PALETTE_INDEX: i32 = 0;
    pub const MESH_JUNCTION_CHAMFER_PIXELS: i32 = 8;
    pub const MESH_JUNCTION_MARGIN_TILES: i32 = 1;
    pub const MESH_TRANSPARENT_TEXTURE_INDEX: i32 = 255;
    pub const MESH_ATLAS_LAYER_GUTTER_PIXELS: i32 = 32;
    pub const LANE_GRAPH_CACHE_ENTRIES: i32 = 16;
    pub const LANE_TURN_MIN_SINE: f64 = 0.5;
    pub mod profiles {
        pub mod dirt {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 10;
            pub const DIAGONAL_CURB_PIXELS: i32 = 1;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 1;
            pub const BACKWARD_LANES: i32 = 1;
            pub const LANE_WIDTH_PIXELS: i32 = 13;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 0;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 6;
            pub const BARRIER_PIXELS_TOTAL: i32 = 0;
            pub const SPEED_KMH: i32 = 30;
            pub const PRIORITY_CLASS: i32 = 1;
            pub const MERGEABLE: bool = false;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod street {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 8;
            pub const DIAGONAL_CURB_PIXELS: i32 = 3;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 1;
            pub const BACKWARD_LANES: i32 = 1;
            pub const LANE_WIDTH_PIXELS: i32 = 10;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 6;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 0;
            pub const BARRIER_PIXELS_TOTAL: i32 = 0;
            pub const SPEED_KMH: i32 = 50;
            pub const PRIORITY_CLASS: i32 = 2;
            pub const MERGEABLE: bool = false;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod street_oneway {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 8;
            pub const DIAGONAL_CURB_PIXELS: i32 = 3;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 2;
            pub const BACKWARD_LANES: i32 = 0;
            pub const LANE_WIDTH_PIXELS: i32 = 10;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 6;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 0;
            pub const BARRIER_PIXELS_TOTAL: i32 = 0;
            pub const SPEED_KMH: i32 = 50;
            pub const PRIORITY_CLASS: i32 = 2;
            pub const MERGEABLE: bool = true;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod regional {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 8;
            pub const DIAGONAL_CURB_PIXELS: i32 = 3;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 1;
            pub const BACKWARD_LANES: i32 = 1;
            pub const LANE_WIDTH_PIXELS: i32 = 11;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 0;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 10;
            pub const BARRIER_PIXELS_TOTAL: i32 = 0;
            pub const SPEED_KMH: i32 = 90;
            pub const PRIORITY_CLASS: i32 = 3;
            pub const MERGEABLE: bool = false;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod transit {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 8;
            pub const DIAGONAL_CURB_PIXELS: i32 = 3;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 1;
            pub const BACKWARD_LANES: i32 = 1;
            pub const LANE_WIDTH_PIXELS: i32 = 10;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 4;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 0;
            pub const BARRIER_PIXELS_TOTAL: i32 = 4;
            pub const SPEED_KMH: i32 = 90;
            pub const PRIORITY_CLASS: i32 = 4;
            pub const MERGEABLE: bool = false;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod transit_oneway {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 8;
            pub const DIAGONAL_CURB_PIXELS: i32 = 3;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 2;
            pub const BACKWARD_LANES: i32 = 0;
            pub const LANE_WIDTH_PIXELS: i32 = 10;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 4;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 0;
            pub const BARRIER_PIXELS_TOTAL: i32 = 4;
            pub const SPEED_KMH: i32 = 90;
            pub const PRIORITY_CLASS: i32 = 4;
            pub const MERGEABLE: bool = true;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod highway {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 8;
            pub const DIAGONAL_CURB_PIXELS: i32 = 3;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 2;
            pub const BACKWARD_LANES: i32 = 0;
            pub const LANE_WIDTH_PIXELS: i32 = 10;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 0;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 12;
            pub const BARRIER_PIXELS_TOTAL: i32 = 0;
            pub const SPEED_KMH: i32 = 110;
            pub const PRIORITY_CLASS: i32 = 5;
            pub const MERGEABLE: bool = true;
            pub const MERGE_TARGET_HIGHWAY: bool = false;
        }
        pub mod ramp {
            pub const DIAGONAL_LANE_WIDTH_PIXELS: i32 = 10;
            pub const DIAGONAL_CURB_PIXELS: i32 = 6;
            pub const WIDTH_PIXELS: i32 = 32;
            pub const WIDTH_TILES: i32 = 1;
            pub const FORWARD_LANES: i32 = 1;
            pub const BACKWARD_LANES: i32 = 0;
            pub const LANE_WIDTH_PIXELS: i32 = 12;
            pub const SIDEWALK_PIXELS_PER_SIDE: i32 = 0;
            pub const SHOULDER_PIXELS_TOTAL: i32 = 20;
            pub const BARRIER_PIXELS_TOTAL: i32 = 0;
            pub const SPEED_KMH: i32 = 60;
            pub const PRIORITY_CLASS: i32 = 3;
            pub const MERGEABLE: bool = false;
            pub const MERGE_TARGET_HIGHWAY: bool = true;
        }
    }
}

pub mod traffic {
    pub const VEHICLE_FRAME_COMPONENTS: i32 = 6;
    pub const VEHICLE_SELECTION_RADIUS_PIXELS: i32 = 24;
    pub const DEBUG_REFRESH_INTERVAL_MS: i32 = 500;
    pub const SIMULATION_STEP_SECONDS: f64 = 0.1;
    pub const GAME_DAY_SECONDS: i32 = 360;
    pub const GAME_START_HOUR: i32 = 7;
    pub const HOURS_PER_DAY: i32 = 24;
    pub const MINUTES_PER_HOUR: i32 = 60;
    pub const WARM_START_ROUTE_SEARCHES_PER_FRAME: i32 = 32;
    pub const TRAFFIC_WARM_START_MS: i32 = 1000;
    pub const TIME_SCALES: [i32; 3] = [1, 2, 4];
    pub const VIEW_UPDATE_INTERVAL_MS: i32 = 100;
    pub const MAX_CATCH_UP_SECONDS: f64 = 0.25;
    pub const ACTIVE_REGION_RINGS: i32 = 1;
    pub const TRIPS_PER_TICK: i32 = 32;
    pub const MESO_STEP_SECONDS: f64 = 0.5;
    pub const MESO_SATURATION_FLOW_VPS: f64 = 0.5;
    pub const MESO_CREDIT_CAP: i32 = 2;
    pub const MESO_MINOR_SHARE: f64 = 0.35;
    pub mod trip_intensity {
        pub const DEFAULT_MULTIPLIER: i32 = 1;
        pub const MIN_MULTIPLIER: i32 = 0;
        pub const MAX_MULTIPLIER: i32 = 5;
        pub const CONTROL_STEP: f64 = 0.25;
    }
    pub mod bench {
        pub const BLOCK_TILES: i32 = 8;
        pub const ARTERIAL_EVERY_BLOCKS: i32 = 4;
        pub const HIGHWAY_MIN_SIZE_TILES: i32 = 128;
        pub const DURATION_SECONDS: i32 = 600;
        pub const PEAK_HOUR: i32 = 8;
        pub const PEAK_SAMPLE_HOUR: f64 = 8.5;
        pub const PEAK_SAMPLE_END_HOUR: i32 = 9;
        pub const ESTIMATED_TRIP_DURATION_SECONDS: i32 = 4;
        pub const SIZE_OPTIONS: [i32; 5] = [64, 128, 256, 512, 1024];
        pub const VEHICLE_TARGETS: [i32; 4] = [2000, 5000, 10000, 20000];
        pub const MARKER_SHARES: [i32; 4] = [55, 25, 15, 5];
    }
    pub mod city_trips {
        pub const ACCESS_RADIUS_TILES: i32 = 2;
        pub const DEMAND_REFRESH_INTERVAL_MS: i32 = 1000;
        pub const UNITS_PER_MARKER_SIZE: [i32; 4] = [40, 40, 24, 16];
        pub const PASSENGER_VEHICLE_MIX: [f64; 4] = [0.6, 0.35, 0.0, 0.05];
        pub const COMMUTE_BETA: f64 = 0.006;
        pub const EXTERNAL_JOBS_SHARE_MAX: f64 = 0.3;
        pub const SHOPPING_BETA: f64 = 0.016;
        pub const FREIGHT_BETA: f64 = 0.004;
        #[rustfmt::skip]
        pub const COMMUTE_OUT: [f64; 24] =
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.15, 0.45, 0.8, 1.0, 0.55, 0.15, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        #[rustfmt::skip]
        pub const STUDY_BACK: [f64; 24] =
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.1, 0.4, 0.8, 1.0, 0.6, 0.2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        #[rustfmt::skip]
        pub const COMMUTE_BACK: [f64; 24] =
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.15, 0.45, 0.8, 1.0, 0.65, 0.25, 0.1, 0.0, 0.0];
        #[rustfmt::skip]
        pub const SHOPPING: [f64; 24] =
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.2, 0.5, 0.8, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.8, 0.8, 0.6, 0.4, 0.2, 0.0, 0.0];
        #[rustfmt::skip]
        pub const FREIGHT: [f64; 24] =
            [1.0, 1.0, 1.0, 1.0, 1.0, 0.8, 0.6, 0.4, 0.4, 0.6, 0.8, 1.0, 1.0, 1.0, 1.0, 1.0, 0.6, 0.4, 0.4, 0.4, 0.6, 0.8, 1.0, 1.0];
    }
    pub mod transit {
        pub const INTENSITY: i32 = 1;
        pub const CAPACITY_SHARE: i32 = 1;
        pub const LANE_CAPACITY_VPH: i32 = 1800;
        #[rustfmt::skip]
        pub const DAILY_CURVE: [f64; 24] =
            [0.4, 0.35, 0.3, 0.3, 0.35, 0.45, 0.65, 0.8, 0.9, 0.9, 0.85, 0.85, 0.85, 0.85, 0.85, 0.9, 0.95, 1.0, 1.0, 0.9, 0.75, 0.65, 0.55, 0.45];
        pub const EXTERNAL_VEHICLE_MIX: [f64; 4] = [0.18, 0.09, 0.7, 0.03];
    }
    pub const DEFAULT_AGENT_CAPACITY: i32 = 20000;
    pub const ROUTE_TREES: i32 = 4096;
    pub const ROUTE_DEST_CELL_TILES: i32 = 16;
    pub const ROUTE_TREE_BUDGET_BYTES: i32 = 16777216;
    pub const ROUTE_TREE_REFRESH_PER_SAMPLE: i32 = 32;
    pub const ROUTE_TREE_CLOCK_STRIDE: i32 = 64;
    pub const ROUTE_LANDMARKS: i32 = 4;
    pub const ROUTE_BUDGET_MS: i32 = 2;
    pub const ROUTE_BUDGET_MAX_MS: i32 = 4;
    pub const ROUTE_QUEUE_ADAPTIVE_THRESHOLD: i32 = 50;
    pub const ROUTE_TREE_WAIT_SECONDS: i32 = 1;
    pub const ROUTE_MAX_WAIT_SECONDS: i32 = 10;
    pub const ROUTE_WEIGHT_EPS: f64 = 0.1;
    pub const STUCK_REROUTE_SECONDS: i32 = 60;
    pub const STUCK_REMOVAL_SECONDS: i32 = 180;
    pub const ROUTE_DRIVER_BIAS_SIGMA: f64 = 0.35;
    pub const ROUTE_DRIVER_BIAS_BUCKETS: i32 = 33;
    pub const ROUTE_MAX_SEARCH_SPEED_KMH: i32 = 130;
    pub const ROUTE_INTERSECTION_PENALTY_SECONDS: i32 = 4;
    pub const ROUTE_SIGNAL_PENALTY_SECONDS: i32 = 8;
    pub const ROUTE_LEFT_TURN_PENALTY_SECONDS: f64 = 2.5;
    pub const ROUTE_MERGE_PENALTY_SECONDS: i32 = 3;
    pub const ROUTE_U_TURN_PENALTY_SECONDS: i32 = 20;
    pub const ROUTE_LANE_CHANGE_PENALTY_SECONDS: f64 = 0.25;
    pub const ROUTE_TRUCK_SLOW_ROAD_PENALTY_SECONDS: i32 = 2;
    pub const CONGESTION_SAMPLE_SECONDS: i32 = 5;
    pub const CONGESTION_SMOOTHING_ALPHA: f64 = 0.25;
    pub const CONGESTION_WEIGHT: f64 = 0.7;
    pub const CONGESTION_REROUTE_GAIN: f64 = 0.2;
    pub const CONGESTION_PORTAL_LOOKAHEAD_METERS: i32 = 20;
    pub const CONGESTION_SPEED_RATIO_FAST: f64 = 0.8;
    pub const CONGESTION_SPEED_RATIO_MODERATE: f64 = 0.5;
    pub const LOOKAHEAD_METERS: i32 = 300;
    pub const METERS_PER_SECOND_PER_KMH: f64 = 0.2777777777777778;
    pub const TURN_COSINE_TOLERANCE: f64 = 0.05;
    pub const TRUCK_SLOW_ROAD_SPEED_MULTIPLIER: f64 = 0.8;
    pub const DEBUG_ROUTE_LENGTH_LANES: i32 = 8;
    pub const INTERSECTION_WAIT_TIMEOUT_TICKS: i32 = 50;
    pub const LANE_PREP_CITY_METERS: i32 = 50;
    pub const LANE_PREP_HIGHWAY_METERS: i32 = 150;
    pub const LANE_CHANGE_SAFE_DECELERATION: i32 = 4;
    pub const MERGE_GAP_SECONDS: i32 = 1;
    pub const MERGE_END_GAP_SECONDS: f64 = 1.5;
    pub const MERGE_BRAKING_DISTANCE_METERS: i32 = 20;
    pub const RANDOM_MULTIPLIER: i32 = 1664525;
    pub const RANDOM_INCREMENT: i32 = 1013904223;
    pub mod idm {
        pub const MAX_ACCELERATION_METERS_PER_SECOND_SQUARED: f64 = 1.4;
        pub const COMFORTABLE_DECELERATION_METERS_PER_SECOND_SQUARED: i32 = 2;
        pub const DESIRED_TIME_HEADWAY_SECONDS: f64 = 1.5;
        pub const MINIMUM_GAP_METERS: i32 = 2;
        pub const ACCELERATION_EXPONENT: i32 = 4;
    }
    pub mod vehicles {
        pub mod car_a {
            pub const LENGTH_METERS: f64 = 4.5;
            pub const WIDTH_METERS: f64 = 1.8;
            pub const MAX_SPEED_KMH: i32 = 130;
            pub const TYPE_INDEX: i32 = 0;
        }
        pub mod car_b {
            pub const LENGTH_METERS: f64 = 4.5;
            pub const WIDTH_METERS: f64 = 1.8;
            pub const MAX_SPEED_KMH: i32 = 130;
            pub const TYPE_INDEX: i32 = 1;
        }
        pub mod truck {
            pub const LENGTH_METERS: i32 = 10;
            pub const WIDTH_METERS: f64 = 2.4;
            pub const MAX_SPEED_KMH: i32 = 90;
            pub const TYPE_INDEX: i32 = 2;
        }
        pub mod bus {
            pub const LENGTH_METERS: i32 = 12;
            pub const WIDTH_METERS: f64 = 2.5;
            pub const MAX_SPEED_KMH: i32 = 80;
            pub const TYPE_INDEX: i32 = 3;
        }
    }
    pub mod vehicle_render {
        pub const MODEL_LOD_DISTANCE_METERS: i32 = 300;
        pub const CULL_DISTANCE_METERS: i32 = 640;
        pub const RECT_LOD_VIEW_HEIGHT_METERS: i32 = 240;
        pub const SPARSE_UPDATE_VIEW_HEIGHT_METERS: i32 = 560;
        pub const SPARSE_UPDATE_INTERVAL_MS: i32 = 100;
        pub const LOD_HYSTERESIS_FRACTION: f64 = 0.1;
        pub const RECT_HEIGHT_METERS: f64 = 0.6;
        pub const DIFFUSE_FILL: f64 = 0.32;
        pub const RECT_COLOR_LIGHTEN_FRACTION: f64 = 0.28;
        pub const WHEEL_TESSELLATION: i32 = 6;
        pub mod shapes {
            pub mod car_a {
                pub const CAR_A: i32 = 60;
                pub const CAR_HATCH: i32 = 40;
            }
            pub mod car_b {
                pub const CAR_B: i32 = 55;
                pub const CAR_WAGON: i32 = 30;
                pub const CAR_PICKUP: i32 = 15;
            }
            pub mod truck {
                pub const TRUCK: i32 = 25;
                pub const TRUCK_TENT: i32 = 35;
                pub const TRUCK_CONTAINER: i32 = 40;
            }
            pub mod bus {
                pub const BUS: i32 = 100;
            }
        }
        pub mod parked_shapes {
            pub mod car {
                pub const CAR_A: i32 = 32;
                pub const CAR_HATCH: i32 = 24;
                pub const CAR_B: i32 = 24;
                pub const CAR_WAGON: i32 = 13;
                pub const CAR_PICKUP: i32 = 7;
            }
            pub mod truck {
                pub const TRUCK: i32 = 25;
                pub const TRUCK_TENT: i32 = 35;
                pub const TRUCK_CONTAINER: i32 = 40;
            }
            pub mod bus {
                pub const BUS: i32 = 100;
            }
        }
        pub mod paints {
            pub mod car {
                pub mod white {
                    pub const RGB: [i32; 3] = [230, 231, 228];
                    pub const WEIGHT: i32 = 30;
                }
                pub mod black {
                    pub const RGB: [i32; 3] = [39, 41, 45];
                    pub const WEIGHT: i32 = 24;
                }
                pub mod gray {
                    pub const RGB: [i32; 3] = [119, 124, 129];
                    pub const WEIGHT: i32 = 16;
                }
                pub mod silver {
                    pub const RGB: [i32; 3] = [182, 187, 192];
                    pub const WEIGHT: i32 = 10;
                }
                pub mod red {
                    pub const RGB: [i32; 3] = [185, 67, 58];
                    pub const WEIGHT: i32 = 5;
                }
                pub mod blue {
                    pub const RGB: [i32; 3] = [61, 104, 168];
                    pub const WEIGHT: i32 = 5;
                }
                pub mod dark_blue {
                    pub const RGB: [i32; 3] = [43, 63, 99];
                    pub const WEIGHT: i32 = 3;
                }
                pub mod green {
                    pub const RGB: [i32; 3] = [77, 122, 82];
                    pub const WEIGHT: i32 = 2;
                }
                pub mod beige {
                    pub const RGB: [i32; 3] = [194, 173, 133];
                    pub const WEIGHT: i32 = 2;
                }
                pub mod brown {
                    pub const RGB: [i32; 3] = [117, 80, 58];
                    pub const WEIGHT: i32 = 1;
                }
                pub mod orange {
                    pub const RGB: [i32; 3] = [207, 116, 52];
                    pub const WEIGHT: i32 = 1;
                }
                pub mod yellow {
                    pub const RGB: [i32; 3] = [216, 178, 60];
                    pub const WEIGHT: i32 = 1;
                }
            }
            pub mod truck_cab {
                pub mod white {
                    pub const RGB: [i32; 3] = [226, 227, 223];
                    pub const WEIGHT: i32 = 35;
                }
                pub mod red {
                    pub const RGB: [i32; 3] = [168, 68, 58];
                    pub const WEIGHT: i32 = 15;
                }
                pub mod blue {
                    pub const RGB: [i32; 3] = [70, 108, 134];
                    pub const WEIGHT: i32 = 15;
                }
                pub mod gray {
                    pub const RGB: [i32; 3] = [110, 117, 123];
                    pub const WEIGHT: i32 = 10;
                }
                pub mod orange {
                    pub const RGB: [i32; 3] = [185, 103, 63];
                    pub const WEIGHT: i32 = 10;
                }
                pub mod green {
                    pub const RGB: [i32; 3] = [88, 108, 66];
                    pub const WEIGHT: i32 = 8;
                }
                pub mod black {
                    pub const RGB: [i32; 3] = [51, 54, 59];
                    pub const WEIGHT: i32 = 7;
                }
            }
            pub mod truck_box {
                pub mod white {
                    pub const RGB: [i32; 3] = [222, 223, 218];
                    pub const WEIGHT: i32 = 45;
                }
                pub mod cream {
                    pub const RGB: [i32; 3] = [216, 210, 194];
                    pub const WEIGHT: i32 = 20;
                }
                pub mod silver {
                    pub const RGB: [i32; 3] = [170, 176, 180];
                    pub const WEIGHT: i32 = 15;
                }
                pub mod blue {
                    pub const RGB: [i32; 3] = [159, 178, 196];
                    pub const WEIGHT: i32 = 10;
                }
                pub mod tan {
                    pub const RGB: [i32; 3] = [192, 163, 133];
                    pub const WEIGHT: i32 = 10;
                }
            }
            pub mod truck_tent {
                pub mod blue {
                    pub const RGB: [i32; 3] = [58, 102, 160];
                    pub const WEIGHT: i32 = 26;
                }
                pub mod gray {
                    pub const RGB: [i32; 3] = [139, 144, 149];
                    pub const WEIGHT: i32 = 18;
                }
                pub mod white {
                    pub const RGB: [i32; 3] = [217, 218, 214];
                    pub const WEIGHT: i32 = 16;
                }
                pub mod green {
                    pub const RGB: [i32; 3] = [72, 112, 76];
                    pub const WEIGHT: i32 = 14;
                }
                pub mod red {
                    pub const RGB: [i32; 3] = [168, 69, 59];
                    pub const WEIGHT: i32 = 12;
                }
                pub mod orange {
                    pub const RGB: [i32; 3] = [201, 112, 47];
                    pub const WEIGHT: i32 = 7;
                }
                pub mod yellow {
                    pub const RGB: [i32; 3] = [205, 168, 58];
                    pub const WEIGHT: i32 = 7;
                }
            }
            pub mod truck_container {
                pub mod rust {
                    pub const RGB: [i32; 3] = [154, 74, 54];
                    pub const WEIGHT: i32 = 22;
                }
                pub mod blue {
                    pub const RGB: [i32; 3] = [47, 93, 140];
                    pub const WEIGHT: i32 = 20;
                }
                pub mod green {
                    pub const RGB: [i32; 3] = [60, 115, 86];
                    pub const WEIGHT: i32 = 13;
                }
                pub mod gray {
                    pub const RGB: [i32; 3] = [128, 134, 138];
                    pub const WEIGHT: i32 = 12;
                }
                pub mod orange {
                    pub const RGB: [i32; 3] = [196, 101, 47];
                    pub const WEIGHT: i32 = 10;
                }
                pub mod maroon {
                    pub const RGB: [i32; 3] = [122, 47, 56];
                    pub const WEIGHT: i32 = 8;
                }
                pub mod white {
                    pub const RGB: [i32; 3] = [210, 211, 207];
                    pub const WEIGHT: i32 = 7;
                }
                pub mod teal {
                    pub const RGB: [i32; 3] = [47, 128, 135];
                    pub const WEIGHT: i32 = 4;
                }
                pub mod yellow {
                    pub const RGB: [i32; 3] = [198, 156, 53];
                    pub const WEIGHT: i32 = 4;
                }
            }
            pub mod bus {
                pub mod yellow {
                    pub const RGB: [i32; 3] = [208, 182, 78];
                    pub const WEIGHT: i32 = 100;
                }
            }
        }
        pub mod models {
            pub mod car_hatch {
                pub const WHEEL_RADIUS_METERS: f64 = 0.34;
                pub const WHEEL_WIDTH_METERS: f64 = 0.24;
                pub const WHEEL_AXLES_Z: [f64; 2] = [-1.3, 1.3];
                pub mod parts {
                    pub const BODY: [f64; 5] = [1.8, 0.6, 4.1, 0.52, 0.0];
                    pub const GLASS: [f64; 5] = [1.6, 0.55, 2.4, 1.09, -0.5];
                    pub const ROOF: [f64; 5] = [1.5, 0.08, 2.0, 1.4, -0.6];
                    pub const HEADLIGHTS: [f64; 5] = [1.4, 0.12, 0.08, 0.62, 2.07];
                    pub const TAILLIGHTS: [f64; 5] = [1.5, 0.14, 0.08, 0.7, -2.07];
                }
            }
            pub mod car_wagon {
                pub const WHEEL_RADIUS_METERS: f64 = 0.35;
                pub const WHEEL_WIDTH_METERS: f64 = 0.24;
                pub const WHEEL_AXLES_Z: [f64; 2] = [-1.45, 1.45];
                pub mod parts {
                    pub const BODY: [f64; 5] = [1.8, 0.6, 4.5, 0.52, 0.0];
                    pub const GLASS: [f64; 5] = [1.58, 0.5, 3.0, 1.07, -0.7];
                    pub const ROOF: [f64; 5] = [1.5, 0.08, 2.9, 1.36, -0.73];
                    pub const RAILS: [f64; 5] = [1.3, 0.06, 2.2, 1.43, -0.75];
                    pub const HEADLIGHTS: [f64; 5] = [1.4, 0.12, 0.08, 0.62, 2.27];
                    pub const TAILLIGHTS: [f64; 5] = [1.5, 0.14, 0.08, 0.7, -2.27];
                }
            }
            pub mod car_pickup {
                pub const WHEEL_RADIUS_METERS: f64 = 0.4;
                pub const WHEEL_WIDTH_METERS: f64 = 0.28;
                pub const WHEEL_AXLES_Z: [f64; 2] = [-1.45, 1.45];
                pub mod parts {
                    pub const BODY: [f64; 5] = [1.8, 0.55, 4.5, 0.65, 0.0];
                    pub const GLASS: [f64; 5] = [1.66, 0.6, 1.6, 1.22, 0.4];
                    pub const ROOF: [f64; 5] = [1.58, 0.08, 1.45, 1.56, 0.35];
                    pub const BED_FLOOR: [f64; 5] = [1.56, 0.04, 1.7, 0.94, -1.35];
                    pub const BED_LEFT: [f64; 6] = [0.12, 0.32, 1.8, 1.08, -1.35, -0.84];
                    pub const BED_RIGHT: [f64; 6] = [0.12, 0.32, 1.8, 1.08, -1.35, 0.84];
                    pub const TAILGATE: [f64; 5] = [1.56, 0.32, 0.12, 1.08, -2.19];
                    pub const HEADLIGHTS: [f64; 5] = [1.4, 0.14, 0.08, 0.75, 2.27];
                    pub const TAILLIGHTS: [f64; 5] = [1.6, 0.14, 0.08, 0.75, -2.27];
                }
            }
            pub mod truck_tent {
                pub const WHEEL_RADIUS_METERS: f64 = 0.5;
                pub const WHEEL_WIDTH_METERS: f64 = 0.3;
                pub const WHEEL_AXLES_Z: [f64; 3] = [3.6, -2.6, -3.7];
                pub mod parts {
                    pub const CHASSIS: [f64; 5] = [2.2, 0.4, 10.0, 0.75, 0.0];
                    pub const CAB: [f64; 5] = [2.4, 1.6, 2.0, 1.75, 3.95];
                    pub const GLASS: [f64; 5] = [2.44, 0.6, 1.3, 2.15, 4.36];
                    pub const TENT: [f64; 5] = [2.4, 2.2, 7.4, 2.05, -1.2];
                    pub const TENT_TOP: [f64; 5] = [2.0, 0.3, 7.4, 3.3, -1.2];
                    pub const BUMPER: [f64; 5] = [2.3, 0.3, 0.15, 0.7, 4.95];
                    pub const HEADLIGHTS: [f64; 5] = [2.0, 0.15, 0.08, 1.15, 4.98];
                    pub const TAILLIGHTS: [f64; 5] = [2.2, 0.15, 0.08, 1.0, -4.96];
                }
                pub mod ribs {
                    pub const BOX: [f64; 4] = [2.44, 2.22, 0.12, 2.05];
                    pub const CENTERS_Z: [f64; 4] = [-4.0, -2.1, -0.2, 1.7];
                }
            }
            pub mod truck_container {
                pub const WHEEL_RADIUS_METERS: f64 = 0.5;
                pub const WHEEL_WIDTH_METERS: f64 = 0.3;
                pub const WHEEL_AXLES_Z: [f64; 3] = [3.6, -2.6, -3.7];
                pub mod parts {
                    pub const CHASSIS: [f64; 5] = [2.2, 0.4, 10.0, 0.75, 0.0];
                    pub const CAB: [f64; 5] = [2.4, 1.6, 2.0, 1.75, 3.95];
                    pub const GLASS: [f64; 5] = [2.44, 0.6, 1.3, 2.15, 4.36];
                    pub const CONTAINER: [f64; 5] = [2.4, 2.6, 7.4, 2.25, -1.2];
                    pub const DOORS: [f64; 5] = [2.1, 2.3, 0.06, 2.25, -4.91];
                    pub const BUMPER: [f64; 5] = [2.3, 0.3, 0.15, 0.7, 4.95];
                    pub const HEADLIGHTS: [f64; 5] = [2.0, 0.15, 0.08, 1.15, 4.98];
                    pub const TAILLIGHTS: [f64; 5] = [2.2, 0.15, 0.08, 1.0, -4.96];
                }
                pub mod ribs {
                    pub const BOX: [f64; 4] = [2.48, 2.66, 0.35, 2.25];
                    pub const CENTERS_Z: [f64; 4] = [-4.2, -2.2, -0.2, 1.8];
                }
            }
            pub mod car_a {
                pub const WHEEL_RADIUS_METERS: f64 = 0.34;
                pub const WHEEL_WIDTH_METERS: f64 = 0.24;
                pub const WHEEL_AXLES_Z: [f64; 2] = [-1.45, 1.45];
                pub mod parts {
                    pub const BODY: [f64; 5] = [1.8, 0.55, 4.5, 0.5, 0.0];
                    pub const GLASS: [f64; 5] = [1.5, 0.48, 2.0, 1.01, -0.2];
                    pub const ROOF: [f64; 5] = [1.42, 0.08, 1.7, 1.29, -0.25];
                    pub const HEADLIGHTS: [f64; 5] = [1.4, 0.12, 0.08, 0.6, 2.27];
                    pub const TAILLIGHTS: [f64; 5] = [1.4, 0.12, 0.08, 0.6, -2.27];
                }
            }
            pub mod car_b {
                pub const WHEEL_RADIUS_METERS: f64 = 0.38;
                pub const WHEEL_WIDTH_METERS: f64 = 0.26;
                pub const WHEEL_AXLES_Z: [f64; 2] = [-1.4, 1.4];
                pub mod parts {
                    pub const BODY: [f64; 5] = [1.8, 0.75, 4.5, 0.6, 0.0];
                    pub const GLASS: [f64; 5] = [1.62, 0.6, 2.9, 1.27, -0.75];
                    pub const ROOF: [f64; 5] = [1.52, 0.08, 2.75, 1.61, -0.8];
                    pub const HEADLIGHTS: [f64; 5] = [1.4, 0.14, 0.08, 0.78, 2.27];
                    pub const TAILLIGHTS: [f64; 5] = [1.5, 0.14, 0.08, 0.9, -2.27];
                }
            }
            pub mod truck {
                pub const WHEEL_RADIUS_METERS: f64 = 0.5;
                pub const WHEEL_WIDTH_METERS: f64 = 0.3;
                pub const WHEEL_AXLES_Z: [f64; 3] = [3.6, -2.6, -3.7];
                pub mod parts {
                    pub const CHASSIS: [f64; 5] = [2.2, 0.4, 10.0, 0.75, 0.0];
                    pub const CAB: [f64; 5] = [2.4, 1.6, 2.0, 1.75, 3.95];
                    pub const GLASS: [f64; 5] = [2.44, 0.6, 1.3, 2.15, 4.36];
                    pub const CARGO: [f64; 5] = [2.4, 2.6, 7.4, 2.25, -1.2];
                    pub const BUMPER: [f64; 5] = [2.3, 0.3, 0.15, 0.7, 4.95];
                    pub const HEADLIGHTS: [f64; 5] = [2.0, 0.15, 0.08, 1.15, 4.98];
                    pub const TAILLIGHTS: [f64; 5] = [2.2, 0.15, 0.08, 1.0, -4.96];
                }
            }
            pub mod bus {
                pub const WHEEL_RADIUS_METERS: f64 = 0.5;
                pub const WHEEL_WIDTH_METERS: f64 = 0.3;
                pub const WHEEL_AXLES_Z: [f64; 2] = [3.9, -3.4];
                pub mod parts {
                    pub const BODY: [f64; 5] = [2.5, 1.3, 12.0, 1.05, 0.0];
                    pub const GLASS: [f64; 5] = [2.52, 0.9, 12.04, 2.15, 0.0];
                    pub const ROOF: [f64; 5] = [2.5, 0.35, 12.0, 2.775, 0.0];
                    pub const ROOF_UNIT: [f64; 5] = [1.4, 0.25, 2.5, 3.07, -2.0];
                    pub const HEADLIGHTS: [f64; 5] = [2.1, 0.15, 0.08, 0.7, 6.02];
                    pub const TAILLIGHTS: [f64; 5] = [2.1, 0.15, 0.08, 0.9, -6.02];
                }
            }
        }
    }
}

pub mod water {
    pub const DEPTH_SEARCH_RADIUS_TILES: i32 = 4;
    pub const SHALLOW_MAX_DISTANCE_TILES: i32 = 1;
    pub const MEDIUM_MAX_DISTANCE_TILES: i32 = 3;
    pub const WATERFALL_MIN_STEPS: i32 = 2;
    pub const SURFACE_OFFSET_METERS: f64 = 0.03125;
    pub const RENDER_HALO_TILES: i32 = 1;
    pub const SHORE_OVERLAY_THRESHOLD: f64 = 0.35;
    pub const SHORE_OVERLAY_FOAM_WIDTH: f64 = 0.04;
    pub const DEPTH_PALETTE_SHADES: [i32; 3] = [10, 7, 4];
    pub const FOAM_PALETTE_SHADE: i32 = 14;
    pub const RAPID_PALETTE_SHADE: i32 = 11;
    pub const WATERFALL_PALETTE_SHADE: i32 = 8;
    pub const FOAM_BAND_PIXELS: i32 = 3;
    pub const WAVE_PERIOD_PIXELS: i32 = 8;
    pub const WAVE_WIDTH_PIXELS: i32 = 2;
    pub const CYCLE_INTERVAL_MS: i32 = 400;
    pub const SPRAY_PARTICLES_PER_WATERFALL: i32 = 3;
    pub const SPRAY_SIZE_PIXELS: i32 = 1;
    pub const SPRAY_RISE_PIXELS: i32 = 5;
}

pub mod map_generator {
    pub const FOG_RING_CHUNKS: i32 = 1;
    pub const REFERENCE_MAP_SIDE_TILES: i32 = 128;
    pub const ISLAND_CENTERS_X: [f64; 3] = [0.27, 0.73, 0.5];
    pub const ISLAND_CENTERS_Z: [f64; 3] = [0.27, 0.27, 0.73];
    pub const LAKE_CENTER: f64 = 0.4;
    pub const LAKE_CENTER_VARIATION: f64 = 0.08;
    pub const MOUNTAIN_SIZE_EXPONENT: f64 = 0.5;
    pub const MOUNTAIN_HEIGHT_EXPONENT: f64 = 0.35;
    pub const MOUNTAIN_MAX_SIZE_SCALE: i32 = 4;
    pub const MOUNTAIN_CELL_JITTER_FRACTION: f64 = 0.25;
    pub const MOUNTAIN_MAX_FEATURE_CHANCE: i32 = 1;
    pub const MOUNTAIN_MAX_HEIGHT_STEPS: i32 = 48;
    pub const MOUNTAIN_MAX_LENGTH_TILES: i32 = 160;
    pub const MOUNTAIN_MIN_CELL_TILES: i32 = 32;
    pub const MOUNTAIN_FLANK_SLOPE_STEPS: f64 = 0.62;
    pub const MOUNTAIN_CREST_ROUNDNESS_TILES: f64 = 2.5;
    pub const MOUNTAIN_RANGE_NODES: i32 = 6;
    pub const MOUNTAIN_RANGE_TURN_RADIANS: f64 = 0.45;
    pub const MOUNTAIN_RANGE_LENGTH_VARIATION: f64 = 0.3;
    pub const MOUNTAIN_RANGE_END_CREST_FRACTION: f64 = 0.3;
    pub const MOUNTAIN_NODE_CREST_MIN_FRACTION: f64 = 0.6;
    pub const MOUNTAIN_MAIN_PEAK_FRACTION: f64 = 1.2;
    pub const MOUNTAIN_MASSIF_ARMS_MIN: i32 = 3;
    pub const MOUNTAIN_MASSIF_ARMS_MAX: i32 = 5;
    pub const MOUNTAIN_MASSIF_ARM_LENGTH_FRACTION: f64 = 0.4;
    pub const MOUNTAIN_MASSIF_CENTER_FRACTION: f64 = 1.1;
    pub const MOUNTAIN_MASSIF_MID_FRACTION: f64 = 0.7;
    pub const MOUNTAIN_VOLCANO_HEIGHT_FRACTION: f64 = 1.3;
    pub const MOUNTAIN_VOLCANO_SLOPE_FRACTION: f64 = 0.85;
    pub const MOUNTAIN_VOLCANO_RIM_RADIUS_TILES: i32 = 4;
    pub const MOUNTAIN_VOLCANO_CRATER_DEPTH_FRACTION: f64 = 0.35;
    pub const MOUNTAIN_GULLY_SCALE_TILES: i32 = 7;
    pub const MOUNTAIN_GULLY_STRENGTH: f64 = 1.4;
    pub const MOUNTAIN_SHORE_FADE_TILES: i32 = 10;
    pub const RELIEF_MAX_SLOPE_STEPS_PER_TILE: f64 = 0.67;
    pub const RELIEF_MAX_DIAGONAL_SLOPE_STEPS: f64 = 0.95;
    pub const RELIEF_MAX_MAP_SIDE_TILES: i32 = 1056;
    pub const ISLAND_CELL_JITTER_TILES: i32 = 4;
    pub const SHORE_DETAIL_SCALE_TILES: i32 = 64;
    pub const HILL_SCALE_TILES: i32 = 70;
    pub const FLATNESS_SCALE_TILES: i32 = 190;
    pub const SHORELINE_WARP_SCALE_FRACTION: f64 = 0.35;
    pub const SHORELINE_WARP_MAX_TILES: i32 = 28;
    pub const MAX_SHORELINE_WARP_FRACTION: f64 = 0.08;
    pub const MAX_SHORELINE_FIELD_STRENGTH: f64 = 0.04;
    pub const SHORELINE_FIELD_SCALE_FRACTION: f64 = 0.4;
    pub const RELIEF_WARP_SCALE_FRACTION: f64 = 0.3;
    pub const RELIEF_WARP_MAX_TILES: i32 = 24;
    pub const MAX_RELIEF_WARP_FRACTION: f64 = 0.08;
    pub const ISLAND_DETAIL_FREQUENCY: i32 = 2;
    pub const COAST_PROFILE_CYCLES: i32 = 3;
    pub const COAST_BROAD_WEIGHT: f64 = 0.7;
    pub const COAST_WATER_WIDTH_EXPONENT: f64 = 0.5;
    pub const COAST_MIN_SHORELINE_RANGE_TILES: i32 = 32;
    pub const VALLEY_PROFILE_CYCLES: i32 = 3;
    pub const HYDROLOGY_MAX_MAP_SIDE_TILES: i32 = 1056;
    pub const HYDROLOGY_MAX_WORKING_BYTES: i32 = 25165824;
    pub const HYDROLOGY_MINIMUM_ACCUMULATION_TILES: i32 = 16;
    pub const HYDROLOGY_HEIGHT_SUBSTEPS: i32 = 256;
    pub const HYDROLOGY_ROUTING_NOISE_SCALE_TILES: i32 = 64;
    pub const HYDROLOGY_ROUTING_NOISE_SUBSTEPS: i32 = 128;
    pub const HYDROLOGY_ACCUMULATION_THRESHOLD_SCALE: i32 = 16;
    pub const HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES: i32 = 1;
    pub const HYDROLOGY_MAXIMUM_CHANNEL_WIDTH_TILES: i32 = 8;
    pub const HYDROLOGY_MAXIMUM_MOUTH_RADIUS_TILES: i32 = 12;
    pub const HYDROLOGY_ESTUARY_FORK_UPSTREAM_TILES: i32 = 10;
    pub const HYDROLOGY_ESTUARY_FORK_SPREAD_TILES: i32 = 5;
    pub const HYDROLOGY_MAXIMUM_MOUTH_WIDTH_MULTIPLIER: i32 = 2;
    pub const HYDROLOGY_EROSION_BANK_WIDTH_TILES: i32 = 8;
    pub const HYDROLOGY_BANK_RISE_STEPS_PER_TILE: i32 = 1;
    pub const HYDROLOGY_MAX_EROSION_STRENGTH_STEPS: i32 = 3;
    pub const REGIONAL_HIGHWAYS_GRID_TILES: i32 = 4;
    pub const REGIONAL_HIGHWAYS_EDGE_POINT_SEPARATION_DIVISOR: i32 = 8;
    pub const REGIONAL_HIGHWAYS_MIN_MAP_SIDE_TILES: i32 = 128;
    pub const REGIONAL_HIGHWAYS_SECOND_COUNT_MIN_MAP_SIDE_TILES: i32 = 1024;
    pub const REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES: i32 = 16;
    pub const REGIONAL_HIGHWAYS_TERRAIN_CACHE_CHUNKS: i32 = 128;
    pub const REGIONAL_HIGHWAYS_CARDINAL_COST: i32 = 10;
    pub const REGIONAL_HIGHWAYS_DIAGONAL_COST: i32 = 14;
    pub const REGIONAL_HIGHWAYS_WATER_COST: i32 = 80;
    pub const REGIONAL_HIGHWAYS_HEIGHT_COST: i32 = 12;
    pub const REGIONAL_HIGHWAYS_SLOPE_COST: i32 = 8;
    pub const REGIONAL_HIGHWAYS_CLIMB_COST: i32 = 20;
    pub const REGIONAL_HIGHWAYS_ELEVATION_COST: i32 = 30;
    pub const REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS: i32 = 8;
    pub const REGIONAL_HIGHWAYS_TURN45_COST: i32 = 20;
    pub const REGIONAL_HIGHWAYS_TURN90_COST: i32 = 400;
    pub const REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES: i32 = 1;
    pub const REGIONAL_HIGHWAYS_MIN_COUNT: i32 = 1;
    pub const REGIONAL_HIGHWAYS_MAX_COUNT: i32 = 2;
    pub const REGIONAL_HIGHWAYS_GATE_ATTRACTIVENESS_MIN: f64 = 0.6;
    pub const REGIONAL_HIGHWAYS_GATE_ATTRACTIVENESS_RANGE: f64 = 0.8;
    pub const NOISE_OCTAVES: i32 = 4;
    pub const NOISE_PERSISTENCE: f64 = 0.5;
    pub const NOISE_LACUNARITY: f64 = 1.91;
    pub const NOISE_OCTAVE_SEED_STRIDE: i32 = 1013904223;
    pub const NOISE_OCTAVE_SEED_INDEX_OFFSET: i32 = 1;
}

pub mod vegetation {
    pub const DENSITY_MIN_PERCENT: i32 = 0;
    pub const DENSITY_MAX_PERCENT: i32 = 100;
    pub const DENSITY_CONTROL_STEP_PERCENT: i32 = 5;
    pub const DEFAULT_DENSITY_PERCENT: i32 = 85;
    pub const MAX_SLOPE_STEPS: i32 = 1;
    pub const MOISTURE_SCALE_TILES: i32 = 12;
    pub const MOISTURE_DETAIL_SCALE_TILES: i32 = 4;
    pub const MOISTURE_SCALE_SALT: i32 = 0;
    pub const MOISTURE_DETAIL_SCALE_SALT: i32 = 1;
    pub const COVERAGE_MACRO_SCALE_TILES: i32 = 28;
    pub const COVERAGE_DETAIL_SCALE_TILES: i32 = 6;
    pub const COVERAGE_MACRO_SALT: i32 = 2;
    pub const COVERAGE_DETAIL_SALT: i32 = 3;
    pub const COVERAGE_MOISTURE_WEIGHT: f64 = 0.25;
    pub const COVERAGE_MACRO_WEIGHT: f64 = 0.5;
    pub const COVERAGE_DETAIL_WEIGHT: f64 = 0.25;
    pub const BIOME_MOISTURE_SCALE_TILES: i32 = 36;
    pub const BIOME_COLD_SCALE_TILES: i32 = 44;
    pub const BIOME_ROCK_SCALE_TILES: i32 = 22;
    pub const BIOME_WARP_SCALE_TILES: i32 = 9;
    pub const BIOME_WARP_TILES: i32 = 5;
    pub const BIOME_MOISTURE_SALT: i32 = 10;
    pub const BIOME_COLD_SALT: i32 = 11;
    pub const BIOME_ROCK_SALT: i32 = 12;
    pub const BIOME_WARP_X_SALT: i32 = 13;
    pub const BIOME_WARP_Z_SALT: i32 = 14;
    pub const BIOME_COLD_HEIGHT_STEPS: i32 = 16;
    pub const BIOME_COLD_HEIGHT_WEIGHT: f64 = 0.3;
    pub const BIOME_ROCK_THRESHOLD: f64 = 0.75;
    pub const BIOME_WET_THRESHOLD: f64 = 0.7;
    pub const BIOME_COLD_THRESHOLD: f64 = 0.4;
    pub const BIOME_FOREST_THRESHOLD: f64 = 0.47;
    pub const BIOME_FOREST_EDGE_RANGE: f64 = 0.1;
    pub const BIOME_MEADOW: i32 = 0;
    pub const BIOME_DECIDUOUS_FOREST: i32 = 1;
    pub const BIOME_CONIFER_FOREST: i32 = 2;
    pub const BIOME_ROCKY: i32 = 3;
    pub const BIOME_WETLAND: i32 = 4;
    pub const BIOME_COUNT: i32 = 5;
    pub const NATURE_LAYER_TREES: i32 = 0;
    pub const NATURE_LAYER_SHRUBS: i32 = 1;
    pub const NATURE_LAYER_GRASS: i32 = 2;
    pub const NATURE_LAYER_FLOWERS: i32 = 3;
    pub const NATURE_LAYER_BOULDERS: i32 = 4;
    pub const NATURE_LAYER_COUNT: i32 = 5;
    pub const MEADOW_LAYER_MAX_PER_TILE: [f64; 5] = [0.25, 0.7, 2.0, 2.5, 0.1];
    pub const DECIDUOUS_LAYER_MAX_PER_TILE: [f64; 5] = [3.0, 1.2, 1.2, 0.4, 0.15];
    pub const CONIFER_LAYER_MAX_PER_TILE: [f64; 5] = [3.0, 0.3, 1.6, 0.0, 0.4];
    pub const ROCKY_LAYER_MAX_PER_TILE: [f64; 5] = [0.6, 0.5, 1.0, 0.5, 1.2];
    pub const WETLAND_LAYER_MAX_PER_TILE: [f64; 5] = [0.8, 0.8, 3.0, 0.6, 0.0];
    pub const LAYER_CLUMP_SCALE_TILES: [i32; 5] = [5, 3, 3, 4, 4];
    pub const LAYER_CLUMP_THRESHOLDS: [f64; 5] = [0.3, 0.4, 0.3, 0.32, 0.4];
    pub const LAYER_CLUMP_RANGES: [f64; 5] = [0.35, 0.3, 0.35, 0.28, 0.3];
    pub const LAYER_CLUMP_SALT_BASE: i32 = 20;
    pub const LAYER_MIN_SCALES: [f64; 5] = [0.85, 0.75, 1.0, 1.4, 0.6];
    pub const LAYER_MAX_SCALES: [f64; 5] = [1.2, 1.2, 1.5, 1.9, 1.1];
    pub const BOULDER_MAX_SLOPE_STEPS: i32 = 2;
    pub const SPECIES_PATCH_SCALE_TILES: i32 = 7;
    pub const SPECIES_PATCH_SALT_BASE: i32 = 30;
    pub const SPECIES_PATCH_LOW: f64 = 0.25;
    pub const SPECIES_PATCH_RANGE: f64 = 0.5;
    pub const SPECIES_MIX_CHANCE: f64 = 0.12;
    pub const PLANT_HUE_JITTER: f64 = 0.04;
    pub const NATURE_AMBIENT_FRACTION: f64 = 0.55;
    pub const QUARTER_TURN_RADIANS: f64 = 1.5707963267948966;
    pub const MIN_TINT: f64 = 0.82;
    pub const MAX_TINT: f64 = 1.08;
    pub const TREE_HEIGHT_METERS: i32 = 5;
    pub const TRUNK_HEIGHT_METERS: f64 = 1.7;
    pub const TRUNK_RADIUS_METERS: f64 = 0.16;
    pub const LOWER_CANOPY_RADIUS_METERS: f64 = 1.15;
    pub const LOWER_CANOPY_BASE_HEIGHT_FRACTION: f64 = 0.18;
    pub const LOWER_CANOPY_TIP_HEIGHT_FRACTION: f64 = 0.78;
    pub const UPPER_CANOPY_BASE_HEIGHT_FRACTION: f64 = 0.43;
    pub const UPPER_CANOPY_RADIUS_FRACTION: f64 = 0.68;
    pub const TREE_SIDES: i32 = 6;
    pub const TRUNK_SIDES: i32 = 5;
    pub const LOD_TREE_SIDES: i32 = 4;
    pub const LOD_TRUNK_SIDES: i32 = 4;
    pub const LOD_VIEW_HEIGHT_METERS: i32 = 80;
    pub const BILLBOARD_LOD_MULTIPLIER: i32 = 2;
    pub const BILLBOARD_TEXTURE_PIXELS: i32 = 32;
    pub const SMALL_PROP_CULL_PIXELS: i32 = 2;
    pub const GROUND_COVER_HIDE_VIEW_HEIGHT_METERS: i32 = 150;
    pub const LOD_HYSTERESIS_FRACTION: f64 = 0.1;
    pub const FULL_ROTATION_RADIANS: f64 = std::f64::consts::TAU;
    pub const HASH_X_MULTIPLIER: i32 = 73856093;
    pub const HASH_Z_MULTIPLIER: i32 = 19349663;
    pub const HASH_MIX_MULTIPLIER: i32 = 83492791;
    pub const HASH_SALT_MULTIPLIER: i32 = 1597334677;
    pub const LOWER_LEAF_COLOR: [f64; 3] = [0.31, 0.45, 0.27];
    pub const UPPER_LEAF_COLOR: [f64; 3] = [0.38, 0.52, 0.3];
    pub const TRUNK_COLOR: [f64; 3] = [0.42, 0.29, 0.18];
}

pub mod world_format {
    pub const MANIFEST_VERSION: i32 = 1;
    pub const CHUNK_VERSION: i32 = 5;
    pub const ZONES_CHUNK_VERSION: i32 = 5;
    pub const MANUAL_PROPS_CHUNK_VERSION: i32 = 4;
    pub const VEGETATION_CHUNK_VERSION: i32 = 3;
    pub const EDGE_OVERRIDES_CHUNK_VERSION: i32 = 2;
    pub const LEGACY_CHUNK_VERSION: i32 = 1;
    pub const MAX_MANIFEST_BYTES: i32 = 1048576;
    pub const MAX_TRIP_MARKERS: i32 = 4096;
    pub const MIN_TRIP_MARKER_SIZE: i32 = 1;
    pub const MAX_TRIP_MARKER_SIZE: i32 = 4;
    pub const MANUAL_PROPS_SECTION_VERSION: i32 = 1;
    pub const MAX_MANUAL_PROPS_PER_CHUNK: i32 = 4096;
    pub const MAX_MANUAL_PROP_ID_BYTES: i32 = 96;
    pub const MAX_CHUNK_DATA_BYTES: i32 = 16777216;
    pub const MAX_ENCODED_CHUNK_BYTES: i32 = 16842752;
    pub const MAX_EDGE_OVERRIDES_PER_CHUNK: i32 = 1024;
    pub const EDGE_OVERRIDE_ENTRY_BYTES: i32 = 4;
    pub const ROADS_SECTION_VERSION: i32 = 1;
    pub const ROAD_REGIONAL_FLAG: i32 = 2;
    pub const ROAD_ONEWAY_REVERSED_FLAG: i32 = 4;
    pub const MAX_ROAD_PIECES_PER_CHUNK: i32 = 4096;
    pub const MAX_ROAD_ID_BYTES: i32 = 255;
    pub const MAX_ROAD_OVERRIDES_BYTES: i32 = 1048576;
    pub const NO_ROAD_OVERRIDES_INDEX: i32 = 65535;
    pub const SECTION_HEIGHTS: i32 = 1;
    pub const SECTION_SURFACE: i32 = 2;
    pub const SECTION_EDGES: i32 = 3;
    pub const SECTION_WATER: i32 = 4;
    pub const SECTION_ROADS: i32 = 5;
    pub const SECTION_BUILDINGS: i32 = 6;
    pub const SECTION_PROPS: i32 = 7;
    pub const SECTION_EDGE_OVERRIDES: i32 = 8;
    pub const SECTION_VEGETATION_SUPPRESSION: i32 = 9;
    pub const SECTION_MANUAL_PROPS: i32 = 10;
    pub const SECTION_ZONES: i32 = 11;
    pub const ZONES_SECTION_VERSION: i32 = 1;
    pub const ZONE_RECT_MAX_TILES: i32 = 64;
}

pub mod zones {
    pub const RESIDENTIAL_LOW: i32 = 1;
    pub const RESIDENTIAL_MEDIUM: i32 = 2;
    pub const RESIDENTIAL_HIGH: i32 = 3;
    pub const COMMERCIAL_LOW: i32 = 4;
    pub const COMMERCIAL_HIGH: i32 = 5;
    pub const OFFICE_LOW: i32 = 6;
    pub const OFFICE_HIGH: i32 = 7;
    pub const INDUSTRIAL_LOW: i32 = 8;
    pub const INDUSTRIAL_HIGH: i32 = 9;
    pub const LOGISTICS: i32 = 10;
    pub const MIXED: i32 = 11;
}

pub mod population {
    pub const CYCLE_SECONDS: i32 = 10;
    pub const BUDGET_MS: i32 = 1;
    pub const PORTION_BUILDINGS: i32 = 64;
    pub const MAX_PENDING_CYCLES: i32 = 2;
    pub const FIXED_POINT_SCALE: i32 = 256;
    pub const ARRIVAL_SHARE_PER_DAY: f64 = 0.2;
    pub const ARRIVALS_PER_FREE_JOB_PER_DAY: i32 = 2;
    pub const STARTER_POPULATION: i32 = 200;
    pub const WORKFORCE_SHARE: f64 = 0.55;
    pub const NEUTRAL_RATING: i32 = 50;
    pub const DEMAND_BASE: i32 = 40;
    pub const DEMAND_START: i32 = 5;
    pub const DEMAND_SMOOTHING_DAYS: f64 = 0.5;
    pub const DEMAND_MIN_RATING_FACTOR: f64 = 0.5;
    pub const DEMAND_MAX_RATING_FACTOR: f64 = 1.2;
    pub const PURCHASES_PER_RESIDENT: f64 = 0.5;
    pub const VISITING_SHOPPERS: i32 = 4;
    pub const EXTERNAL_INDUSTRY_JOBS: i32 = 20;
    pub const LOGISTICS_FREIGHT_SHARE: f64 = 0.25;
    pub const RATING_CHANGE_PER_DAY: i32 = 20;
    pub const RATING_WEIGHTS: [i32; 18] =
        [30, 25, 25, 30, 20, 15, 15, 15, 10, 15, 20, 20, 5, 10, 15, 5, 10, 15];
    pub const COMMUTE_FULL_MINUTES: i32 = 15;
    pub const COMMUTE_ZERO_MINUTES: i32 = 60;
    pub const SHOPPING_FULL_MINUTES: i32 = 10;
    pub const SHOPPING_ZERO_MINUTES: i32 = 40;
    pub const STUDY_FULL_MINUTES: i32 = 15;
    pub const STUDY_ZERO_MINUTES: i32 = 45;
    pub const SCHOOL_SHARE: f64 = 0.15;
    pub const HIGHER_STUDY_SHARE: f64 = 0.08;
    pub const ADULT_RENEWAL_SHARE: f64 = 0.05;
    pub const UNIVERSITY_SHARE: f64 = 0.35;
    pub const COLLEGE_SHARE: f64 = 0.4;
    pub const INCOME_CHANGE_SHARE: f64 = 0.03;
    pub const COLLEGE_INCOME_CHANGE_SHARE: f64 = 0.05;
    pub const UNEMPLOYMENT_DAYS: i32 = 2;
    pub const SIMPLER_JOB_FACTOR: f64 = 0.5;
    pub const DECOR_RADIUS_TILES: i32 = 2;
    pub const MEDIUM_INCOME_RATING: i32 = 40;
    pub const HIGH_INCOME_RATING: i32 = 60;
    pub const LEAVE_RATING: i32 = 25;
    pub const LEAVE_AFTER_DAYS: i32 = 2;
    pub const LEAVE_SHARE_PER_DAY: f64 = 0.1;
    pub const LEGACY_OCCUPANCY: f64 = 0.8;
    pub const ARRIVAL_EDUCATION_PERCENT: [i32; 12] = [40, 50, 10, 0, 10, 45, 35, 10, 0, 10, 40, 50];
    pub const SAVE_VERSION: i32 = 1;
    pub const SAVE_MAX_BYTES: i32 = 16777216;
    pub const AUTOSAVE_INTERVAL_MS: i32 = 30000;
    pub const WALK_MAX_TILES: i32 = 24;
    pub const WALK_SPEED_KMH: i32 = 5;
    pub const ESTIMATE_SPEED_KMH: i32 = 30;
    pub const MATCH_ROUNDS: i32 = 4;
    pub const CELL_TIMES_BUDGET_BYTES: i32 = 8388608;
    pub const TRAVEL_SECONDS_PER_MINUTE: i32 = 4;
    pub const WORKER_SHORTAGE_SHARE: f64 = 0.5;
    pub const WORKER_SHORTAGE_DAYS: i32 = 3;
}

pub mod zone_growth {
    pub const STEP_SECONDS: i32 = 2;
    pub const PER_STEP: i32 = 4;
    pub const BUDGET_MS: i32 = 1;
    pub const REPEAT_RADIUS_TILES: i32 = 12;
    pub const FILLER_MIN_AGE_SECONDS: i32 = 60;
    pub const DENSITY_RADIUS_TILES: i32 = 8;
    pub const MEDIUM_DENSITY_RATING: i32 = 45;
    pub const HIGH_DENSITY_RATING: i32 = 65;
    pub const HIGH_DENSITY_EMPLOYMENT: f64 = 0.8;
    pub const DENSITY_HOLD_DAYS: i32 = 1;
    pub const DENSITY_MIN_AGE_DAYS: i32 = 2;
    pub const DENSITY_MAX_LOTS: i32 = 4;
    pub const DENSITY_CAPACITY_RATIO: f64 = 1.5;
    pub const REGROW_COOLDOWN_SECONDS: i32 = 30;
    pub const FILLER_BONUS_CAP: i32 = 10;
    pub const WORK_SHARE: f64 = 0.5;
    pub const HOUSING_BASE_JOBS: i32 = 40;
    pub const DEMAND_SCALE: i32 = 40;
    pub const SHOP_JOBS_PER_RESIDENT: f64 = 0.2;
    pub const SHOP_DEMAND_SCALE: i32 = 20;
}

pub mod edge {
    pub const SIDES_PER_TILE: i32 = 4;
    pub const NORTH: i32 = 0;
    pub const EAST: i32 = 1;
    pub const SOUTH: i32 = 2;
    pub const WEST: i32 = 3;
    pub const OVERRIDE_RETAINING_WALL: i32 = 1;
    pub const OVERRIDE_CLIFF: i32 = 2;
    pub const OVERRIDE_QUAY: i32 = 3;
}

pub mod camera {
    pub const PITCH_DEGREES: i32 = 30;
    pub const NORTH_DIRECTION_X: i32 = 0;
    pub const NORTH_DIRECTION_Z: i32 = 1;
    pub const INITIAL_YAW_OFFSET_DEGREES: i32 = 45;
    pub const TOUCH_TAP_MAX_DURATION_MS: i32 = 300;
    pub const TOUCH_DOUBLE_TAP_MAX_INTERVAL_MS: i32 = 350;
    pub const TOUCH_TAP_MAX_MOVEMENT_PIXELS: i32 = 24;
}

pub mod streaming {
    pub const DEFAULT_MAP_TILES_PER_EDGE: i32 = 128;
    pub const STRESS_MAP_TILES_PER_EDGE: i32 = 1024;
    pub const MAP_SIZE_OPTIONS: [i32; 4] = [128, 256, 512, 1024];
    pub const PRELOAD_CHUNK_RINGS: i32 = 2;
    pub const FAR_PRELOAD_VIEW_HEIGHT_METERS: i32 = 320;
    pub const FAR_PRELOAD_CHUNK_RINGS: i32 = 1;
    pub const MAX_RENDERED_CHUNKS: i32 = 64;
    pub const UNLOAD_HYSTERESIS_CHUNK_RINGS: i32 = 1;
    pub const CHUNK_PRIORITY_VISIBLE: i32 = 0;
    pub const CHUNK_PRIORITY_PRELOAD: i32 = 1;
    pub const CHUNK_PRIORITY_BACKGROUND: i32 = 2;
    pub const MINI_MAP_CHUNKS_PER_BATCH: i32 = 4;
    pub const ORIGIN_SHIFT_DISTANCE_METERS: i32 = 2000;
}

pub mod autosave {
    pub const DEBOUNCE_MS: i32 = 500;
    pub const TRAFFIC_SAVE_VERSION: i32 = 1;
    pub const TRAFFIC_SAVE_MAX_BYTES: i32 = 33554432;
}

pub mod ui {
    pub const TOAST_DURATION_MS: i32 = 3000;
}

pub mod pwa {
    pub const IMMUTABLE_MAX_AGE_SECONDS: i32 = 31536000;
    pub const UPDATE_CHECK_INTERVAL_MS: i32 = 30000;
    pub const ACTIVATION_TIMEOUT_MS: i32 = 15000;
    pub const MESSAGE_TIMEOUT_MS: i32 = 5000;
}

pub mod graphics {
    pub const DEFAULT_DECORATION_DENSITY_PERCENT: i32 = 30;
    pub const DEFAULT_DECORATION_LOD_VIEW_HEIGHT_METERS: i32 = 300;
    pub const DEFAULT_VEHICLE_LOD_VIEW_HEIGHT_METERS: i32 = 350;
    pub const DEFAULT_BUILDING_LOD_VIEW_HEIGHT_METERS: i32 = 300;
    pub const DEFAULT_TRIP_INTENSITY: f64 = 1.5;
    pub const HAZE_START_METERS: i32 = 300;
    pub const HAZE_RISE_METERS: i32 = 340;
    pub const HAZE_MAX_OPACITY: f64 = 0.36;
    pub const TILT_SHIFT_END_METERS: i32 = 45;
    pub const TILT_SHIFT_RADIUS_RATIO: f64 = 0.008;
    pub const SSAO_RADIUS_METERS: f64 = 2.5;
    pub const SSAO_STRENGTH: f64 = 1.4;
    pub const SSAO_SAMPLES: i32 = 16;
    pub const SSAO_MIN_Z_ASPECT: f64 = 0.5;
    pub const LOD_MIN_VIEW_HEIGHT_METERS: i32 = 20;
    pub const LOD_MAX_VIEW_HEIGHT_METERS: i32 = 640;
    pub const LOD_VIEW_HEIGHT_STEP_METERS: i32 = 10;
    pub const CONTEXT_RECOVERY_TIMEOUT_MS: i32 = 10000;
    pub const SHADOW_MAP_SIZE: i32 = 1024;
    pub const TEST_SHADOW_MAP_SIZE: i32 = 512;
    pub const SHADOW_MAP_SIZE_OPTIONS: [i32; 3] = [512, 1024, 2048];
    pub const SHADOW_NORMAL_BIAS_OPTIONS: [f64; 6] =
        [0.0, 0.078125, 0.15625, 0.3125, 0.625, 0.9375];
    pub const SHADOW_DARKNESS: f64 = 0.82;
    pub const SHADOW_BIAS: f64 = 0.001;
    pub const SHADOW_NORMAL_BIAS: f64 = 0.15625;
    pub const SHADOW_PLUGIN_PRIORITY: i32 = 200;
    pub const FOG_COLOR_RGB: [i32; 3] = [181, 195, 192];
    pub const HILL_SHADE_STRENGTH: f64 = 0.45;
    pub const HILL_SHADE_MIN: f64 = 0.8;
    pub const HILL_SHADE_MAX: f64 = 1.2;
    pub const HILL_SHADE_STEP: f64 = 0.1;
    pub const RENDER_SCALE_OPTIONS: [f64; 5] = [0.5, 0.75, 1.0, 1.5, 2.0];
    pub const ROTATION_SUPERSAMPLING_FACTOR: i32 = 2;
    pub const MAX_RENDER_PIXEL_RATIO: i32 = 3;
    pub mod natural_color_curves {
        pub const SATURATION_REDUCTION: i32 = 10;
        pub const HIGHLIGHTS_HUE: i32 = 45;
        pub const HIGHLIGHTS_DENSITY: i32 = 25;
        pub const SHADOWS_HUE: i32 = 210;
        pub const SHADOWS_DENSITY: i32 = 25;
    }
    pub const ANISOTROPY_LEVELS: [i32; 5] = [1, 2, 4, 8, 16];
    pub const DEFAULT_ANISOTROPY_LEVEL: i32 = 4;
    pub const MSAA_SAMPLES: i32 = 4;
}

pub mod info_layers {
    pub const VACANT_ZONE_OPACITY: f64 = 0.58;
    pub const VACANT_ZONE_SATURATION: f64 = 0.72;
    pub const VACANT_ZONE_GRID_HALF_WIDTH: f64 = 0.024;
    pub const VACANT_ZONE_GRID_SHADE: f64 = 0.62;
    pub const TRANSITION_MS: i32 = 300;
    pub const SHADOW_COLOR_RGB: [i32; 3] = [77, 143, 199];
    pub const MID_COLOR_RGB: [i32; 3] = [169, 203, 230];
    pub const LIGHT_COLOR_RGB: [i32; 3] = [247, 249, 250];
    pub const BACK_FACE_TONE: f64 = 0.5;
    pub const FLAT_TONE: f64 = 0.94;
    pub const SHADOW_TONE: f64 = 0.25;
    pub const SILHOUETTE_TONE: f64 = 0.82;
    pub const WATER_TONE: f64 = 0.7;
    pub const ROAD_TONE_STEP: f64 = 0.2;
    pub const BASE_TONE: f64 = 0.3;
    pub const BASE_FADE_METERS: i32 = 9;
    pub const SHADOW_SOFTNESS_METERS: f64 = 1.5;
    pub const TREE_KEEP_FRACTION: f64 = 0.5;
    pub const UPDATE_MS: i32 = 1000;
    pub const PALETTE_STEPS: i32 = 5;
    pub const COLUMN_WIDTH_METERS: i32 = 3;
    pub const COLUMN_MAX_HEIGHT_METERS: i32 = 30;
    pub const COLUMN_ROOF_GAP_METERS: i32 = 1;
    pub const COLUMN_CELL_TILES: i32 = 8;
    pub const COLUMN_CELL_WIDTH_METERS: i32 = 20;
    pub const COLUMN_CELL_SUM_LIMIT: i32 = 4;
    pub const LINE_MIN_WIDTH_METERS: f64 = 0.8;
    pub const LINE_MAX_WIDTH_METERS: i32 = 3;
    pub const LINE_LIFT_METERS: f64 = 0.3;
    pub const DEBUG_PHASE_MS: i32 = 4000;
}

pub mod building_card {
    pub const PLACEMENT_DELAY_MS: i32 = 200;
    pub const REFRESH_MS: i32 = 1000;
    pub const UNDO_NOTICE_MS: i32 = 6000;
    pub const CAMERA_SHIFT_MS: i32 = 250;
    pub const OUTLINE_THICKNESS_METERS: f64 = 0.5;
    pub const OUTLINE_MARGIN_METERS: f64 = 0.25;
}

pub mod rotation {
    pub const OBJECT_QUARTER_TURN_DEGREES: i32 = 90;
}

pub mod building_construction {
    pub const DURATION_MS: i32 = 20000;
    pub const LANDSCAPING_DELAY_MS: i32 = 1500;
    pub const CRANE_MIN_HEIGHT_METERS: i32 = 20;
    pub const CRANE_MAST_SEGMENT_METERS: f64 = 3.125;
    pub const CRANE_MAST_WIDTH_METERS: f64 = 1.25;
    pub const CRANE_CLEARANCE_METERS: f64 = 6.25;
    pub const CRANE_JIB_METERS: i32 = 15;
    pub const CRANE_ROTATION_PERIOD_MS: i32 = 30000;
    pub const SLAB_THICKNESS_METERS: f64 = 0.4;
    pub const SLAB_OVERHANG_METERS: f64 = 0.12;
    pub const BAND_METERS: f64 = 0.625;
    pub const SCAFFOLD_BELT_METERS: f64 = 3.75;
    pub const SCAFFOLD_RISE_METERS: f64 = 1.25;
    pub const SCAFFOLD_OFFSET_METERS: f64 = 0.45;
    pub const SCAFFOLD_POST_SPACING_METERS: f64 = 2.5;
    pub const BEAM_METERS: f64 = 0.14;
    pub const NET_TEXTURE_PIXELS: i32 = 8;
    pub const NET_CELL_METERS: f64 = 2.5;
}

pub mod building {
    pub const LOD_VIEW_HEIGHT_METERS: i32 = 240;
    pub const LOD2_VIEW_HEIGHT_METERS: i32 = 640;
    pub const LOD_HYSTERESIS_FRACTION: f64 = 0.1;
    pub const LOT_AMBIENT_FRACTION: f64 = 0.3;
    pub const ROOF_SPECULAR_STRENGTH: f64 = 0.06;
    pub const FILL_LIGHT_INTENSITY: f64 = 0.45;
    pub const PLACEMENT_PREVIEW_OPACITY: f64 = 0.55;
    pub const PLACEMENT_OUTLINE_WIDTH_METERS: f64 = 0.3;
    pub const SECTION_VERSION: i32 = 1;
    pub const MAX_BUILDINGS_PER_CHUNK: i32 = 256;
    pub const AUTO_FLAG: i32 = 1;
    pub const MAX_FOOTPRINT_TILES: i32 = 20;
    pub const MAX_ID_BYTES: i32 = 96;
    pub const DEFAULT_FLOOR_HEIGHT_PIXELS: i32 = 10;
    pub const DEFAULT_FLOOR_HEIGHT_METERS: f64 = 3.125;
    pub const ALLOWED_FLOOR_HEIGHT_PIXELS: [i32; 3] = [10, 12, 14];
    pub const ALLOWED_GROUND_FLOOR_HEIGHT_PIXELS: [i32; 4] = [10, 12, 14, 16];
    pub const MIN_FLOORS: i32 = 1;
    pub const MAX_FLOORS: i32 = 60;
    pub const MIN_MASS_SIDE_PIXELS: i32 = 8;
    pub const SHAPE_SKETCH_MIN_IOU: f64 = 0.8;
    pub const SHAPE_SKETCH_MAX_MASSES: i32 = 12;
    pub const SHAPE_MIN_COVERAGE: f64 = 0.9;
    pub const SHAPE_FLAT_ROOF_MIN_HORIZONTAL_FRACTION: f64 = 0.8;
    pub const SHAPE_NON_ORTHOGONAL_WALL_MAX_FRACTION: f64 = 0.1;
    pub const SHAPE_GAP_HIGH_IMPACT_FRACTION: f64 = 0.2;
    pub const SHAPE_ROOF_PITCH_RATIOS: [f64; 3] = [0.25, 0.5, 1.0];
    pub const MODEL_MIN_WALL_METERS: f64 = 1.25;
    pub const MODEL_MIN_WALL_ANGLE_DEG: i32 = 30;
    pub const MODEL_MAX_POLYGON_VERTICES: i32 = 16;
    pub const SHAPE_CURVED_WALL_MIN_DIRECTIONS: i32 = 5;
    pub const BUNDLE_MAX_ENTRIES: i32 = 20;
    pub const BUNDLE_MAX_BYTES: i32 = 104857600;
    pub const BUNDLE_MAX_COMPRESSION_RATIO: i32 = 100;
    pub const BUNDLE_VISUAL_ARCHIVE_MAX_BYTES: i32 = 10485760;
    pub const REFERENCE_MODEL_MAX_TRIANGLES: i32 = 2400;
    pub const REFERENCE_PREVIEW_MAX_TRIANGLES: i32 = 100000;
    pub const FLAT_DETAIL_MAX_DEPTH_METERS: f64 = 0.3;
    pub const BLENDER_TIMEOUT_MS: i32 = 180000;
    pub const BLENDER_EPSILON_METERS: f64 = 0.0001;
    pub const GLASS_COLOR_MAX_DELTA_E: i32 = 3;
    pub const BLENDER_SNAP_TOLERANCE_METERS: f64 = 0.15;
    pub const BLENDER_DOCTOR_PIXELS: i32 = 32;
    pub const BLENDER_VIEW_PIXELS: i32 = 1600;
    pub const BLENDER_DEFAULT_PRESET: i32 = 5;
    pub const BLENDER_BACKGROUND: f64 = 0.18;
    pub const BLENDER_VIEW_PADDING: f64 = 1.1;
    pub const BLENDER_RUN_LOG_TAIL_CHARACTERS: i32 = 4096;
    pub const IMAGES_MODELING_MAX_ITERATIONS: i32 = 3;
    pub const BUNDLE_COLOR_WARN_DELTA_E: i32 = 10;
    pub const MAX_TEXTURE_REQUEST_CHARACTERS: i32 = 200;
    pub const MAX_SOCKET_TAGS: i32 = 8;
    pub const MAX_ROOF_OVERHANG_PIXELS: i32 = 4;
    pub const MAX_ROOF_PARAPET_PIXELS: i32 = 4;
    pub const MIN_SAWTOOTH_COUNT: i32 = 2;
    pub const MAX_SAWTOOTH_COUNT: i32 = 12;
    pub const COLOR_SAMPLE_TOLERANCE: i32 = 2;
    pub const DEFAULT_FACADE_BAY_PIXELS: i32 = 10;
    pub const MIN_FACADE_BAY_PIXELS: i32 = 8;
    pub const MAX_FACADE_BAY_PIXELS: i32 = 12;
    pub const FACADE_BAY_INCREMENT_PIXELS: i32 = 1;
    pub const LOT_CELLS_PER_TILE: i32 = 4;
    pub const LOT_PAD_HEIGHT_PIXELS: i32 = 1;
    pub const LOT_APRON_PIXELS: i32 = 4;
    pub const MAX_LOT_SURFACES: i32 = 100;
    pub const MAX_LOT_PROPS: i32 = 200;
    pub const PARKING_CAR_STALL_CELLS: [i32; 2] = [1, 2];
    pub const PARKING_TRUCK_STALL_CELLS: [i32; 2] = [2, 5];
    pub const PARKING_BUS_STALL_CELLS: [i32; 2] = [2, 5];
    pub const PARKING_MARKING_WIDTH_PIXELS: i32 = 1;
    pub const PARKING_MARKING_PALETTE_INDEX: i32 = 95;
    pub const DEFAULT_PARKING_OCCUPANCY: f64 = 0.7;
    pub const PARKING_HASH_MULTIPLIERS: [i32; 2] = [73856093, 19349663];
    pub const PARKING_SEED_SALT: i32 = 83492791;
}

pub mod building_textures {
    pub const ATLAS_PADDING_PIXELS: i32 = 4;
    pub const DIRT_BAND_PIXELS: i32 = 2;
    pub const NOISE_DENOMINATOR: i32 = 29;
    pub const SOLID_PATCH_PIXELS: i32 = 4;
    pub const DRIP_LENGTH_MIN_PIXELS: i32 = 1;
    pub const DRIP_LENGTH_MAX_PIXELS: i32 = 3;
    pub const PALETTE_SHADE_STEP: i32 = 1;
    pub const DRIP_SHADE_STEPS: i32 = 2;
    pub const DIRT_SHADE_START_STEPS: i32 = 2;
}

pub mod palette {
    pub const CORE_COLOR_COUNT_MIN: i32 = 96;
    pub const CORE_COLOR_COUNT_MAX: i32 = 128;
    pub const CORE_COLOR_COUNT: i32 = 128;
    pub const CORE_RAMP_COUNT: i32 = 8;
    pub const TERRAIN_RAMP_COUNT: i32 = 6;
    pub const WATER_RAMP_INDEX: i32 = 6;
    pub const BUILDING_RAMP_INDEX: i32 = 7;
}

pub mod debug {
    pub const TEST_CLIFF_RADIUS_TILES: i32 = 4;
    pub const OVERLAY_REFRESH_INTERVAL_MS: i32 = 100;
    pub const PERF_SAMPLE_INTERVAL_MS: i32 = 500;
    pub const PERF_MAX_SAMPLES: i32 = 7200;
    pub const PERF_SLOW_FRAME_MS: i32 = 33;
    pub const TRIP_MARKER_ICON_SIZE_METERS: i32 = 3;
    pub const TRIP_MARKER_TERRAIN_OFFSET_METERS: f64 = 0.3;
    pub const TEST_TILE_GRID_LINE_WIDTH_PIXELS: i32 = 1;
    pub const TEST_SCENE_SEED: i32 = 1;
    pub const ROAD_CATALOG_PADDING_TILES: i32 = 1;
    pub const ROAD_CURVE_CONTINUITY_TOLERANCE_METERS: f64 = 0.001;
    pub const ROAD_CATALOG_PREVIEW_ARROW_LENGTH_METERS: f64 = 1.5;
    pub const ROAD_CATALOG_PREVIEW_ARROW_WIDTH_METERS: f64 = 0.75;
    pub const ROAD_CATALOG_PREVIEW_LABEL_HEIGHT_METERS: i32 = 2;
    pub const ROAD_CATALOG_PREVIEW_SURFACE_HEIGHT_METERS: f64 = 0.08;
    pub const ROAD_CATALOG_PREVIEW_LANE_HEIGHT_METERS: f64 = 0.16;
    pub const ROAD_CATALOG_PREVIEW_LABEL_OFFSET_METERS: f64 = 0.2;
    pub const ROAD_CATALOG_PREVIEW_LABEL_FONT_PIXELS: i32 = 28;
    pub const BUILDING_PREVIEW_CAMERA_DISTANCE_MULTIPLIER: i32 = 2;
    pub const BUILDING_PREVIEW_CAMERA_VIEW_SCALE: f64 = 1.6;
    pub const BUILDING_PREVIEW_TOP_BETA_RADIANS: f64 = 0.001;
    pub const BUILDING_PREVIEW_HEMISPHERIC_LIGHT_INTENSITY: f64 = 0.6;
    pub const BUILDING_PREVIEW_DIRECTIONAL_LIGHT_INTENSITY: f64 = 0.35;
    pub const BUILDING_PREVIEW_EMISSIVE_INTENSITY: f64 = 0.35;
}
