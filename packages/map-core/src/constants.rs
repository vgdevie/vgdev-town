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

pub mod terrain {
    pub const HEIGHT_STEP_METERS: f64 = 3.125;
    pub const HEIGHT_STEP_PIXELS: i32 = 10;
    pub const BRIDGE_LEVEL_STEPS: i32 = 2;
    pub const BRIDGE_LEVEL_METERS: f64 = 6.25;
    pub const BRIDGE_LEVEL_PIXELS: i32 = 20;
    pub const MAX_ROAD_RISE_STEPS_PER_TILE: i32 = 1;
    pub const MAX_CORNER_HEIGHT_DIFFERENCE_STEPS: i32 = 1;
    pub const STORED_HEIGHT_BITS: i32 = 16;
    pub const SEA_LEVEL_STEPS: i32 = 0;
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
    pub const PRELOAD_CHUNK_RINGS: i32 = 2;
    pub const ORIGIN_SHIFT_DISTANCE_METERS: i32 = 2000;
}

pub mod pwa {
    pub const IMMUTABLE_MAX_AGE_SECONDS: i32 = 31536000;
    pub const UPDATE_CHECK_INTERVAL_MS: i32 = 30000;
    pub const ACTIVATION_TIMEOUT_MS: i32 = 15000;
    pub const MESSAGE_TIMEOUT_MS: i32 = 5000;
}

pub mod graphics {
    pub const RENDER_SCALE_OPTIONS: [f64; 5] = [0.5, 0.75, 1.0, 1.5, 2.0];
    pub const DEFAULT_RENDER_SCALE: i32 = 1;
    pub const ROTATION_SUPERSAMPLING_FACTOR: i32 = 2;
    pub const MAX_RENDER_PIXEL_RATIO: i32 = 3;
    pub const ANISOTROPY_LEVELS: [i32; 5] = [1, 2, 4, 8, 16];
    pub const DEFAULT_ANISOTROPY_LEVEL: i32 = 4;
    pub const MSAA_SAMPLES: i32 = 4;
}

pub mod rotation {
    pub const OBJECT_QUARTER_TURN_DEGREES: i32 = 90;
}

pub mod building {
    pub const DEFAULT_FLOOR_HEIGHT_PIXELS: i32 = 10;
    pub const DEFAULT_FLOOR_HEIGHT_METERS: f64 = 3.125;
    pub const ALLOWED_FLOOR_HEIGHT_PIXELS: [i32; 3] = [10, 12, 14];
    pub const MIN_FACADE_BAY_PIXELS: i32 = 8;
    pub const MAX_FACADE_BAY_PIXELS: i32 = 12;
    pub const FACADE_BAY_INCREMENT_PIXELS: i32 = 1;
}

pub mod palette {
    pub const CORE_COLOR_COUNT_MIN: i32 = 96;
    pub const CORE_COLOR_COUNT_MAX: i32 = 128;
}

pub mod debug {
    pub const OVERLAY_REFRESH_INTERVAL_MS: i32 = 100;
    pub const TEST_TILE_GRID_LINE_WIDTH_PIXELS: i32 = 1;
    pub const TEST_SCENE_SEED: i32 = 1;
}
