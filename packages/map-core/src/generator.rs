use std::error::Error;
use std::fmt;
use std::sync::Arc;

use serde::Deserialize;
use world_format::MapBounds;

use crate::constants::{map_generator, terrain};
use crate::hydrology::{Grid, Hydrology, Parameters};
use crate::normalizer::{
    normalize, NormalizeConfig, NormalizeError, NormalizedChunk, CHUNK_SIDE, HALO_TILES,
    INPUT_SAMPLES, INPUT_SIDE,
};

const PRESETS: [(&str, &str); 5] = [
    ("plain", include_str!("../presets/plain.json")),
    ("coast", include_str!("../presets/coast.json")),
    ("islands", include_str!("../presets/islands.json")),
    ("river-valley", include_str!("../presets/river-valley.json")),
    ("mountains", include_str!("../presets/mountains.json")),
];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Profile {
    Plain,
    Coast,
    Islands,
    Valley,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum CoastalRidgeAxis {
    EastWest,
    NorthSouth,
    Diagonal,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CoastalRidgePreset {
    center_x_fraction: f64,
    center_z_fraction: f64,
    axis: CoastalRidgeAxis,
    peak_count: u32,
    peak_radius_tiles: f64,
    peak_spacing_tiles: f64,
    peak_height_steps: f64,
    peak_jitter_tiles: f64,
}

#[derive(Clone, Copy)]
struct CoastalRidgePeak {
    x: f64,
    z: f64,
    radius_tiles: f64,
    height_steps: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preset {
    id: String,
    profile: Profile,
    erosion_enabled: bool,
    erosion_strength_steps: f64,
    river_threshold: f64,
    river_width: f64,
    river_count: u32,
    water_width: f64,
    water_variation: f64,
    shoreline_warp: f64,
    shoreline_field: f64,
    relief_warp: f64,
    shore_slope_steps: f64,
    plain_height_steps: f64,
    hill_height_steps: f64,
    mountain_height_steps: f64,
    mountain_radius: f64,
    ridge_scale_tiles: f64,
    #[serde(default)]
    coastal_ridges: Vec<CoastalRidgePreset>,
    min_buildable_fraction: f64,
    min_water_fraction: f64,
    max_water_fraction: f64,
    min_water_component_tiles: u32,
    min_land_component_tiles: u32,
    min_largest_water_fraction: f64,
}

#[derive(Debug)]
pub enum GenerateError {
    UnknownPreset(String),
    InvalidPreset(String),
    InvalidBounds,
    ChunkOutsideBounds { cx: i32, cz: i32 },
    Hydrology(String),
    Normalize(NormalizeError),
}

impl fmt::Display for GenerateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownPreset(id) => write!(f, "unknown map preset: {id}"),
            Self::InvalidPreset(reason) => write!(f, "invalid map preset: {reason}"),
            Self::InvalidBounds => write!(f, "invalid finite map bounds"),
            Self::ChunkOutsideBounds { cx, cz } => {
                write!(f, "chunk ({cx}, {cz}) is outside the finite map")
            }
            Self::Hydrology(error) => f.write_str(error),
            Self::Normalize(error) => error.fmt(f),
        }
    }
}

impl Error for GenerateError {}

pub fn preset_ids() -> impl Iterator<Item = &'static str> {
    PRESETS.iter().map(|(id, _)| *id)
}

pub fn preset_json(id: &str) -> Option<&'static str> {
    PRESETS
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, json)| *json)
}

/// A stateless finite-world generator. Overlapping halo samples use global coordinates.
#[derive(Clone)]
pub struct Generator {
    seed: u64,
    bounds: MapBounds,
    preset: Preset,
    coastal_ridges: Vec<Vec<CoastalRidgePeak>>,
    sea_level_steps: i16,
    erosion_enabled: bool,
    hydrology: Option<Arc<Hydrology>>,
    config: NormalizeConfig,
}

impl Generator {
    pub fn new(
        seed: u64,
        bounds: MapBounds,
        preset_id: &str,
        sea_level_steps: i16,
    ) -> Result<Self, GenerateError> {
        if bounds.min_x > bounds.max_x || bounds.min_z > bounds.max_z {
            return Err(GenerateError::InvalidBounds);
        }
        let json = preset_json(preset_id)
            .ok_or_else(|| GenerateError::UnknownPreset(preset_id.to_owned()))?;
        let preset: Preset = serde_json::from_str(json)
            .map_err(|error| GenerateError::InvalidPreset(error.to_string()))?;
        if preset.id != preset_id
            || !(0.0..=1.0).contains(&preset.water_width)
            || !(0.0..=1.0).contains(&preset.water_variation)
            || !preset.erosion_strength_steps.is_finite()
            || !(0.0..=f64::from(map_generator::HYDROLOGY_MAX_EROSION_STRENGTH_STEPS))
                .contains(&preset.erosion_strength_steps)
            || !(0.0..=1.0).contains(&preset.river_threshold)
            || !(0.0..=1.0).contains(&preset.river_width)
            || !preset.shoreline_warp.is_finite()
            || !(0.0..=map_generator::MAX_SHORELINE_WARP_FRACTION).contains(&preset.shoreline_warp)
            || !preset.shoreline_field.is_finite()
            || !(0.0..=map_generator::MAX_SHORELINE_FIELD_STRENGTH)
                .contains(&preset.shoreline_field)
            || !preset.relief_warp.is_finite()
            || !(0.0..=map_generator::MAX_RELIEF_WARP_FRACTION).contains(&preset.relief_warp)
            || !preset.shore_slope_steps.is_finite()
            || preset.shore_slope_steps <= 0.0
            || !preset.plain_height_steps.is_finite()
            || preset.plain_height_steps <= 0.0
            || !preset.hill_height_steps.is_finite()
            || preset.hill_height_steps < 0.0
            || !preset.mountain_height_steps.is_finite()
            || preset.mountain_height_steps < 0.0
            || !(0.0..=1.0).contains(&preset.mountain_radius)
            || preset.mountain_radius == 0.0
            || !preset.ridge_scale_tiles.is_finite()
            || preset.ridge_scale_tiles <= 0.0
            || (!preset.coastal_ridges.is_empty() && preset.profile != Profile::Coast)
            || preset.coastal_ridges.iter().any(|ridge| {
                !(0.0..=1.0).contains(&ridge.center_x_fraction)
                    || !(0.0..=1.0).contains(&ridge.center_z_fraction)
                    || ridge.peak_count < 2
                    || !ridge.peak_radius_tiles.is_finite()
                    || ridge.peak_radius_tiles <= 0.0
                    || !ridge.peak_spacing_tiles.is_finite()
                    || ridge.peak_spacing_tiles <= 0.0
                    || !ridge.peak_height_steps.is_finite()
                    || ridge.peak_height_steps <= 0.0
                    || !ridge.peak_jitter_tiles.is_finite()
                    || ridge.peak_jitter_tiles < 0.0
            })
            || !(0.0..=1.0).contains(&preset.min_buildable_fraction)
            || !(0.0..=1.0).contains(&preset.min_water_fraction)
            || !(preset.min_water_fraction..=1.0).contains(&preset.max_water_fraction)
            || preset.min_water_component_tiles == 0
            || preset.min_land_component_tiles == 0
            || !(0.0..=1.0).contains(&preset.min_largest_water_fraction)
        {
            return Err(GenerateError::InvalidPreset(preset_id.to_owned()));
        }
        let erosion_enabled = preset.erosion_enabled;
        let width = f64::from(bounds.max_x) - f64::from(bounds.min_x) + 1.0;
        let height = f64::from(bounds.max_z) - f64::from(bounds.min_z) + 1.0;
        let coastal_ridges = preset
            .coastal_ridges
            .iter()
            .enumerate()
            .map(|(ridge_index, ridge)| {
                let center_x = f64::from(bounds.min_x) + ridge.center_x_fraction * width;
                let center_z = f64::from(bounds.min_z) + ridge.center_z_fraction * height;
                let (axis_x, axis_z) = match ridge.axis {
                    CoastalRidgeAxis::EastWest => (1.0, 0.0),
                    CoastalRidgeAxis::NorthSouth => (0.0, 1.0),
                    CoastalRidgeAxis::Diagonal => (
                        std::f64::consts::FRAC_1_SQRT_2,
                        std::f64::consts::FRAC_1_SQRT_2,
                    ),
                };
                let ridge_seed = seed ^ 0x6a09e667f3bcc909 ^ ridge_index as u64;
                (0..ridge.peak_count)
                    .map(|index| {
                        let offset = f64::from(index) - (f64::from(ridge.peak_count) - 1.0) * 0.5;
                        let peak_seed = ridge_seed ^ u64::from(index);
                        CoastalRidgePeak {
                            x: center_x
                                + axis_x * offset * ridge.peak_spacing_tiles
                                + lattice(peak_seed, 0, 0) * ridge.peak_jitter_tiles,
                            z: center_z
                                + axis_z * offset * ridge.peak_spacing_tiles
                                + lattice(peak_seed ^ 0xbb67ae8584caa73b, 0, 0)
                                    * ridge.peak_jitter_tiles,
                            radius_tiles: ridge.peak_radius_tiles,
                            height_steps: ridge.peak_height_steps,
                        }
                    })
                    .collect()
            })
            .collect();
        let mut generator = Self {
            seed,
            bounds,
            preset,
            coastal_ridges,
            sea_level_steps,
            erosion_enabled,
            hydrology: None,
            config: NormalizeConfig {
                min_height_steps: (i32::from(i16::MIN) - i32::from(sea_level_steps))
                    .max(i32::from(i16::MIN)) as i16,
                max_height_steps: (i32::from(i16::MAX) - i32::from(sea_level_steps))
                    .min(i32::from(i16::MAX)) as i16,
                ..NormalizeConfig::default()
            },
        };
        if erosion_enabled
            || (generator.preset.river_threshold > 0.0 && generator.preset.river_width > 0.0)
        {
            let width = (i64::from(bounds.max_x) - i64::from(bounds.min_x) + 1) as usize;
            let height = (i64::from(bounds.max_z) - i64::from(bounds.min_z) + 1) as usize;
            let hydrology = Hydrology::build(
                Grid {
                    origin_x: bounds.min_x,
                    origin_z: bounds.min_z,
                    width,
                    height,
                },
                Parameters {
                    threshold_fraction: generator.preset.river_threshold,
                    width_scale: generator.preset.river_width,
                    incision_steps: generator.preset.erosion_strength_steps,
                    river_count: generator.preset.river_count,
                    minimum_land_component_tiles: generator.preset.min_land_component_tiles,
                },
                |x, z| {
                    (generator.base_height(f64::from(x) + 0.5, f64::from(z) + 0.5)
                        / terrain::HEIGHT_STEP_METERS
                        * f64::from(map_generator::HYDROLOGY_HEIGHT_SUBSTEPS))
                    .round() as i32
                },
                |x, z| {
                    let scale = f64::from(map_generator::HYDROLOGY_ROUTING_NOISE_SCALE_TILES);
                    (fractal_noise(
                        generator.seed ^ 0x2545f4914f6cdd1d,
                        f64::from(x) / scale,
                        f64::from(z) / scale,
                    ) * f64::from(map_generator::HYDROLOGY_ROUTING_NOISE_SUBSTEPS))
                    .round() as i32
                },
                |x, z| generator.base_is_water(f64::from(x) + 0.5, f64::from(z) + 0.5),
            )
            .map_err(|error| GenerateError::Hydrology(error.to_string()))?;
            generator.hydrology = Some(Arc::new(hydrology));
        }
        Ok(generator)
    }

    pub fn generate_chunk(&self, cx: i32, cz: i32) -> Result<NormalizedChunk, GenerateError> {
        let side = CHUNK_SIDE as i64;
        let x0 = i64::from(cx) * side;
        let z0 = i64::from(cz) * side;
        if x0 > i64::from(self.bounds.max_x)
            || x0 + side - 1 < i64::from(self.bounds.min_x)
            || z0 > i64::from(self.bounds.max_z)
            || z0 + side - 1 < i64::from(self.bounds.min_z)
        {
            return Err(GenerateError::ChunkOutsideBounds { cx, cz });
        }
        // Extend the water footprint by the normalizer's one-vertex smoothing radius.
        // Every corner of a water tile is pinned to the lowest adjacent water level: sea and
        // lakes stay at sea level, while rivers follow the terrain downstream.
        let water_side = INPUT_SIDE + 3;
        let mut water = vec![None; water_side * water_side];
        for z in 0..water_side {
            for x in 0..water_side {
                let tx = (x0 + x as i64 - HALO_TILES as i64 - 2) as f64 + 0.5;
                let tz = (z0 + z as i64 - HALO_TILES as i64 - 2) as f64 + 0.5;
                water[z * water_side + x] = self.water_level(tx, tz);
            }
        }
        let mut pinned: [Option<f64>; INPUT_SAMPLES] = [None; INPUT_SAMPLES];
        for z in 0..water_side {
            for x in 0..water_side {
                if let Some(level) = water[z * water_side + x] {
                    for vz in z.saturating_sub(3)..=z.min(INPUT_SIDE - 1) {
                        for vx in x.saturating_sub(3)..=x.min(INPUT_SIDE - 1) {
                            let vertex = &mut pinned[vz * INPUT_SIDE + vx];
                            *vertex = Some(vertex.map_or(level, |current: f64| current.min(level)));
                        }
                    }
                }
            }
        }
        let mut samples = [0.0; INPUT_SAMPLES];
        for z in 0..INPUT_SIDE {
            for x in 0..INPUT_SIDE {
                let index = z * INPUT_SIDE + x;
                samples[index] = pinned[index].unwrap_or_else(|| {
                    self.height(
                        (x0 + x as i64 - HALO_TILES as i64) as f64,
                        (z0 + z as i64 - HALO_TILES as i64) as f64,
                    )
                });
            }
        }
        let mut chunk = normalize(&samples, &self.config).map_err(GenerateError::Normalize)?;
        for tile in &mut chunk.tiles {
            for corner in &mut tile.corners {
                *corner = (i32::from(*corner) + i32::from(self.sea_level_steps)) as i16;
            }
        }
        for z in 0..CHUNK_SIDE {
            for x in 0..CHUNK_SIDE {
                let index = z * CHUNK_SIDE + x;
                if water[(z + HALO_TILES + 2) * water_side + x + HALO_TILES + 2].is_some() {
                    chunk.water_mask[index / u8::BITS as usize] |= 1 << (index % u8::BITS as usize);
                }
            }
        }
        Ok(chunk)
    }

    pub fn set_erosion_enabled(&mut self, enabled: bool) {
        self.erosion_enabled = enabled;
    }

    fn water_level(&self, x: f64, z: f64) -> Option<f64> {
        if self.base_is_water(x, z) {
            return Some(0.0);
        }
        if !self.erosion_enabled {
            return None;
        }
        self.hydrology
            .as_ref()
            .and_then(|hydrology| hydrology.river_level_at(x, z))
            .map(|level| f64::from(level) * terrain::HEIGHT_STEP_METERS)
    }

    fn height(&self, x: f64, z: f64) -> f64 {
        let base_height = self.base_height(x, z);
        let limit = if self.erosion_enabled {
            self.hydrology
                .as_ref()
                .and_then(|hydrology| hydrology.height_limit_at(x, z))
        } else {
            None
        };
        limit.map_or(base_height, |limit| {
            base_height.min(f64::from(limit) * terrain::HEIGHT_STEP_METERS)
        })
    }

    fn base_height(&self, x: f64, z: f64) -> f64 {
        let p = &self.preset;
        let land = self.land_distance(x, z);
        let map_side = self.map_side();
        let shore = (land * map_side * p.shore_slope_steps)
            .clamp(-p.plain_height_steps, p.plain_height_steps);
        if land <= 0.0 {
            return 0.0;
        }
        let (relief_x, relief_z) = self.relief_coordinates(x, z);
        let flat_scale = f64::from(map_generator::FLATNESS_SCALE_TILES);
        let hill_scale = f64::from(map_generator::HILL_SCALE_TILES);
        let flatness = (value_noise(
            self.seed ^ 0xa0761d6478bd642f,
            relief_x / flat_scale,
            relief_z / flat_scale,
        ) + 1.0)
            * 0.5;
        let hills = (fractal_noise(
            self.seed ^ 0xe7037ed1a0b428db,
            relief_x / hill_scale,
            relief_z / hill_scale,
        ) + 1.0)
            * 0.5
            * p.hill_height_steps
            * flatness;
        let mx = map_generator::MOUNTAIN_CENTER
            + map_generator::MOUNTAIN_CENTER_VARIATION
                * lattice(self.seed ^ 0x8ebc6af09c88c6e3, 0, 0);
        let mz = map_generator::MOUNTAIN_CENTER
            + map_generator::MOUNTAIN_CENTER_VARIATION
                * lattice(self.seed ^ 0x589965cc75374cc3, 0, 0);
        let width = f64::from(self.bounds.max_x) - f64::from(self.bounds.min_x) + 1.0;
        let height = f64::from(self.bounds.max_z) - f64::from(self.bounds.min_z) + 1.0;
        let radius = (p.mountain_radius * f64::from(map_generator::REFERENCE_MAP_SIDE_TILES))
            .min(f64::from(map_generator::MOUNTAIN_MAX_RADIUS_TILES));
        let warp_scale = f64::from(map_generator::MOUNTAIN_WARP_SCALE_TILES);
        let warp = radius * map_generator::MOUNTAIN_WARP_FRACTION;
        let wx = relief_x
            + warp
                * value_noise(
                    self.seed ^ 0x1d8e4e27c47d124f,
                    relief_x / warp_scale,
                    relief_z / warp_scale,
                );
        let wz = relief_z
            + warp
                * value_noise(
                    self.seed ^ 0xeb44accab455d165,
                    relief_x / warp_scale,
                    relief_z / warp_scale,
                );
        let distance = ((wx - f64::from(self.bounds.min_x) - mx * width).powi(2)
            + (wz - f64::from(self.bounds.min_z) - mz * height).powi(2))
        .sqrt()
            / radius;
        let anchor = smoothstep((1.0 - distance).clamp(0.0, 1.0));
        let macro_scale = f64::from(map_generator::MOUNTAIN_NOISE_SCALE_TILES);
        let macro_noise = (value_noise(
            self.seed ^ 0x3c6ef372fe94f82b,
            relief_x / macro_scale,
            relief_z / macro_scale,
        ) + 1.0)
            * 0.5;
        let threshold = map_generator::MOUNTAIN_NOISE_THRESHOLD;
        let mountain = anchor.max(smoothstep(
            ((macro_noise - threshold) / (1.0 - threshold)).clamp(0.0, 1.0),
        ));
        let ridge_noise = fractal_noise(
            self.seed ^ 0x9e3779b97f4a7c15,
            wx / p.ridge_scale_tiles,
            wz / p.ridge_scale_tiles,
        );
        // A smooth absolute value avoids needle-like crests.
        let roundness = map_generator::MOUNTAIN_RIDGE_ROUNDNESS;
        let ridge = 1.0 + roundness - (ridge_noise * ridge_noise + roundness * roundness).sqrt();
        let shore_fade = (shore / p.plain_height_steps).clamp(0.0, 1.0);
        let ridge_weight = map_generator::MOUNTAIN_RIDGE_BASE_WEIGHT;
        let coastal_ridge = self
            .coastal_ridges
            .iter()
            .flat_map(|ridge| ridge.iter())
            .map(|peak| {
                let across = (wx - peak.x) / peak.radius_tiles;
                let along = (wz - peak.z) / peak.radius_tiles;
                peak.height_steps * smoothstep((1.0 - across.hypot(along)).clamp(0.0, 1.0))
            })
            .fold(0.0, f64::max)
            * (ridge_weight + (1.0 - ridge_weight) * ridge);
        let relief =
            p.mountain_height_steps * mountain * (ridge_weight + (1.0 - ridge_weight) * ridge)
                + coastal_ridge;
        (shore + shore_fade * (hills + relief)) * terrain::HEIGHT_STEP_METERS
    }

    fn base_is_water(&self, x: f64, z: f64) -> bool {
        self.land_distance(x, z) < 0.0
    }

    fn map_side(&self) -> f64 {
        let width = f64::from(self.bounds.max_x) - f64::from(self.bounds.min_x) + 1.0;
        let height = f64::from(self.bounds.max_z) - f64::from(self.bounds.min_z) + 1.0;
        width.min(height)
    }

    fn normalized_position(&self, x: f64, z: f64) -> (f64, f64) {
        (
            (x - f64::from(self.bounds.min_x))
                / (f64::from(self.bounds.max_x) - f64::from(self.bounds.min_x) + 1.0),
            (z - f64::from(self.bounds.min_z))
                / (f64::from(self.bounds.max_z) - f64::from(self.bounds.min_z) + 1.0),
        )
    }

    fn land_distance(&self, x: f64, z: f64) -> f64 {
        let (shore_x, shore_z) = self.shoreline_coordinates(x, z);
        let (nx, nz) = self.normalized_position(shore_x, shore_z);
        let p = &self.preset;
        let map_side = self.map_side();
        let reference_scale = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES) / map_side;
        let profile_distance = match p.profile {
            Profile::Coast => {
                let broad_weight = map_generator::COAST_BROAD_WEIGHT;
                let profile_cycles =
                    f64::from(map_generator::COAST_PROFILE_CYCLES) / reference_scale;
                nx - p.water_width
                    + p.water_variation
                        * reference_scale
                        * (value_noise(self.seed ^ 0x243f6a8885a308d3, 0.0, nz * profile_cycles)
                            * broad_weight
                            + value_noise(
                                self.seed ^ 0xc0ac29b7c97c50dd,
                                0.0,
                                shore_z / f64::from(map_generator::SHORE_DETAIL_SCALE_TILES),
                            ) * (1.0 - broad_weight))
            }
            Profile::Valley => {
                let center = 0.5
                    + p.water_variation
                        * reference_scale
                        * value_noise(
                            self.seed ^ 0x13198a2e03707344,
                            nx * f64::from(map_generator::VALLEY_PROFILE_CYCLES) / reference_scale,
                            0.0,
                        );
                (nz - center).abs() - p.water_width * reference_scale
            }
            Profile::Plain => -self.lake_distance(shore_x, shore_z),
            Profile::Islands => self.islands_distance(shore_x, shore_z),
        };
        let field_scale = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES)
            * map_generator::SHORELINE_FIELD_SCALE_FRACTION;
        profile_distance
            + p.shoreline_field
                * reference_scale
                * value_noise(
                    self.seed ^ 0x452821e638d01377,
                    shore_x / field_scale,
                    shore_z / field_scale,
                )
    }

    fn shoreline_coordinates(&self, x: f64, z: f64) -> (f64, f64) {
        let reference_side = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES);
        let amplitude = (reference_side * self.preset.shoreline_warp)
            .min(f64::from(map_generator::SHORELINE_WARP_MAX_TILES));
        let scale = reference_side * map_generator::SHORELINE_WARP_SCALE_FRACTION;
        warp_coordinates(self.seed ^ 0xbe5466cf34e90c6c, x, z, amplitude, scale)
    }

    fn relief_coordinates(&self, x: f64, z: f64) -> (f64, f64) {
        let reference_side = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES);
        let amplitude = (reference_side * self.preset.relief_warp)
            .min(f64::from(map_generator::RELIEF_WARP_MAX_TILES));
        let scale = reference_side * map_generator::RELIEF_WARP_SCALE_FRACTION;
        warp_coordinates(self.seed ^ 0xc0ac29b7c97c50dd, x, z, amplitude, scale)
    }

    fn lake_distance(&self, x: f64, z: f64) -> f64 {
        let reference_side = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES);
        let (cell_x, cell_z, origin_x, origin_z) = self.feature_cell(x, z);
        let (center_x, center_z) = self.lake_center(cell_x, cell_z, origin_x, origin_z);
        self.island_distance(
            x - center_x,
            z - center_z,
            self.preset.water_width * reference_side,
            self.preset.water_variation,
            self.feature_cell_seed(cell_x, cell_z, 0x452821e638d01377),
        ) / self.map_side()
    }

    fn lake_center(&self, cell_x: i64, cell_z: i64, origin_x: f64, origin_z: f64) -> (f64, f64) {
        let reference_side = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES);
        let center_x_seed = self.feature_cell_seed(cell_x, cell_z, 0xa4093822299f31d0);
        let center_z_seed = self.feature_cell_seed(cell_x, cell_z, 0x082efa98ec4e6c89);
        let center_x = origin_x
            + map_generator::LAKE_CENTER * reference_side
            + map_generator::LAKE_CENTER_VARIATION * reference_side * lattice(center_x_seed, 0, 0);
        let center_z = origin_z
            + map_generator::LAKE_CENTER * reference_side
            + map_generator::LAKE_CENTER_VARIATION * reference_side * lattice(center_z_seed, 0, 0);
        (center_x, center_z)
    }

    fn islands_distance(&self, x: f64, z: f64) -> f64 {
        let reference_side = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES);
        let (cell_x, cell_z, origin_x, origin_z) = self.feature_cell(x, z);
        let cell_jitter = f64::from(map_generator::ISLAND_CELL_JITTER_TILES);
        let jitter_seed = self.feature_cell_seed(cell_x, cell_z, 0x452821e638d01377);
        let jitter_x = lattice(jitter_seed ^ 0xbe5466cf34e90c6c, 0, 0) * cell_jitter;
        let jitter_z = lattice(jitter_seed ^ 0xc0ac29b7c97c50dd, 0, 0) * cell_jitter;
        map_generator::ISLAND_CENTERS_X
            .into_iter()
            .zip(map_generator::ISLAND_CENTERS_Z)
            .enumerate()
            .map(|(index, (center_x, center_z))| {
                self.island_distance(
                    x - origin_x - center_x * reference_side - jitter_x,
                    z - origin_z - center_z * reference_side - jitter_z,
                    self.preset.water_width * reference_side,
                    self.preset.water_variation,
                    self.seed ^ 0x452821e638d01377 ^ index as u64,
                )
            })
            .fold(f64::NEG_INFINITY, f64::max)
            / self.map_side()
    }

    fn feature_cell(&self, x: f64, z: f64) -> (i64, i64, f64, f64) {
        let reference_side = f64::from(map_generator::REFERENCE_MAP_SIDE_TILES);
        let cell_x = ((x - f64::from(self.bounds.min_x)) / reference_side).floor() as i64;
        let cell_z = ((z - f64::from(self.bounds.min_z)) / reference_side).floor() as i64;
        (
            cell_x,
            cell_z,
            f64::from(self.bounds.min_x) + cell_x as f64 * reference_side,
            f64::from(self.bounds.min_z) + cell_z as f64 * reference_side,
        )
    }

    fn feature_cell_seed(&self, cell_x: i64, cell_z: i64, salt: u64) -> u64 {
        self.seed
            ^ salt
            ^ (cell_x as u64).wrapping_mul(0x9e3779b97f4a7c15)
            ^ (cell_z as u64).wrapping_mul(0xbf58476d1ce4e5b9)
    }

    fn island_distance(&self, dx: f64, dz: f64, radius: f64, variation: f64, seed: u64) -> f64 {
        let distance = (dx * dx + dz * dz).sqrt();
        if distance == 0.0 {
            return radius;
        }
        let frequency = f64::from(map_generator::ISLAND_DETAIL_FREQUENCY);
        let detail = value_noise(seed, dx / distance * frequency, dz / distance * frequency);
        radius * (1.0 + variation * detail) - distance
    }
}

fn smoothstep(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

fn fractal_noise(seed: u64, x: f64, z: f64) -> f64 {
    let mut frequency = 1.0;
    let mut amplitude = 1.0;
    let mut sum = 0.0;
    let mut total = 0.0;
    for octave in 0..map_generator::NOISE_OCTAVES {
        let octave_seed = seed.wrapping_add(
            (octave as u64 + u64::from(map_generator::NOISE_OCTAVE_SEED_INDEX_OFFSET as u32))
                * u64::from(map_generator::NOISE_OCTAVE_SEED_STRIDE as u32),
        );
        sum += amplitude * value_noise(octave_seed, x * frequency, z * frequency);
        total += amplitude;
        frequency *= map_generator::NOISE_LACUNARITY;
        amplitude *= map_generator::NOISE_PERSISTENCE;
    }
    sum / total
}

fn warp_coordinates(seed: u64, x: f64, z: f64, amplitude: f64, scale: f64) -> (f64, f64) {
    if amplitude == 0.0 {
        return (x, z);
    }
    let nx = x / scale;
    let nz = z / scale;
    (
        x + amplitude * value_noise(seed, nx, nz),
        z + amplitude * value_noise(seed ^ 0x94d049bb133111eb, nx, nz),
    )
}

fn value_noise(seed: u64, x: f64, z: f64) -> f64 {
    let ix = x.floor() as i64;
    let iz = z.floor() as i64;
    let tx = x - ix as f64;
    let tz = z - iz as f64;
    let smooth = |t: f64| t * t * (3.0 - 2.0 * t);
    let lerp = |a: f64, b: f64, t: f64| a + (b - a) * t;
    let south = lerp(lattice(seed, ix, iz), lattice(seed, ix + 1, iz), smooth(tx));
    let north = lerp(
        lattice(seed, ix, iz + 1),
        lattice(seed, ix + 1, iz + 1),
        smooth(tx),
    );
    lerp(south, north, smooth(tz))
}

fn lattice(seed: u64, x: i64, z: i64) -> f64 {
    let mut value = seed
        ^ (x as u64).wrapping_mul(0x9e3779b97f4a7c15)
        ^ (z as u64).wrapping_mul(0xbf58476d1ce4e5b9);
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d049bb133111eb);
    value ^= value >> 31;
    (value >> 11) as f64 / ((1u64 << 53) as f64) * 2.0 - 1.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(side: i32) -> MapBounds {
        MapBounds {
            min_x: 0,
            min_z: 0,
            max_x: side - 1,
            max_z: side - 1,
        }
    }

    #[test]
    fn local_lakes_and_islands_repeat_without_growing_with_map_size() {
        let reference_side = map_generator::REFERENCE_MAP_SIDE_TILES;
        let large_side = map_generator::HYDROLOGY_MAX_MAP_SIDE_TILES;
        for id in ["plain", "mountains"] {
            for side in [reference_side, large_side] {
                let generator = Generator::new(42, bounds(side), id, 0).unwrap();
                let cells_per_side = side / reference_side;
                let mut lakes = 0;
                for cell_z in 0..cells_per_side {
                    for cell_x in 0..cells_per_side {
                        let origin_x = f64::from(cell_x * reference_side);
                        let origin_z = f64::from(cell_z * reference_side);
                        let (center_x, center_z) = generator.lake_center(
                            i64::from(cell_x),
                            i64::from(cell_z),
                            origin_x,
                            origin_z,
                        );
                        assert!(generator.base_is_water(center_x, center_z), "{id} lake");
                        let radius = generator.preset.water_width
                            * f64::from(reference_side)
                            * (1.0 + generator.preset.water_variation);
                        let warp = f64::from(reference_side) * generator.preset.shoreline_warp;
                        let field = f64::from(reference_side) * generator.preset.shoreline_field;
                        assert!(
                            !generator.base_is_water(center_x + radius + warp + field, center_z),
                            "{id} lake grew beyond its local radius"
                        );
                        lakes += 1;
                    }
                }
                assert_eq!(lakes, (cells_per_side * cells_per_side) as usize);
            }
        }

        for side in [reference_side, large_side] {
            let generator = Generator::new(42, bounds(side), "islands", 0).unwrap();
            let cells_per_side = side / reference_side;
            let mut islands = 0;
            for cell_z in 0..cells_per_side {
                for cell_x in 0..cells_per_side {
                    let origin_x = f64::from(cell_x * reference_side);
                    let origin_z = f64::from(cell_z * reference_side);
                    for (center_x, center_z) in map_generator::ISLAND_CENTERS_X
                        .into_iter()
                        .zip(map_generator::ISLAND_CENTERS_Z)
                    {
                        assert!(
                            !generator.base_is_water(
                                origin_x + center_x * f64::from(reference_side),
                                origin_z + center_z * f64::from(reference_side),
                            ),
                            "island feature must remain land"
                        );
                        islands += 1;
                    }
                }
            }
            assert_eq!(
                islands,
                (cells_per_side * cells_per_side) as usize * map_generator::ISLAND_CENTERS_X.len()
            );
        }
    }

    #[test]
    fn coastal_preset_has_scattered_ridges_with_distinct_peaks() {
        let side = map_generator::REFERENCE_MAP_SIDE_TILES;
        for seed in [0, 42, u64::MAX] {
            let generator = Generator::new(seed, bounds(side), "coast", 0).unwrap();
            assert_eq!(generator.coastal_ridges.len(), 3);
            assert_ne!(
                generator.coastal_ridges[0][0].radius_tiles,
                generator.coastal_ridges[1][0].radius_tiles
            );
            let mut baseline = generator.clone();
            baseline.coastal_ridges.clear();
            let ridge_steps = |x, z| {
                (generator.base_height(x, z) - baseline.base_height(x, z))
                    / terrain::HEIGHT_STEP_METERS
            };
            for ridge in &generator.coastal_ridges {
                for peak in ridge {
                    assert!(
                        !generator.base_is_water(peak.x, peak.z),
                        "seed={seed}: coastal ridge peak must be on land"
                    );
                    assert!(
                        ridge_steps(peak.x, peak.z) > 2.0,
                        "seed={seed}: coastal ridge peak should rise above the surrounding terrain"
                    );
                }
            }
            let centers: Vec<_> = generator
                .coastal_ridges
                .iter()
                .map(|ridge| {
                    let length = ridge.len() as f64;
                    (
                        ridge.iter().map(|peak| peak.x).sum::<f64>() / length,
                        ridge.iter().map(|peak| peak.z).sum::<f64>() / length,
                    )
                })
                .collect();
            for first in 0..centers.len() {
                for second in first + 1..centers.len() {
                    assert!(
                        (centers[first].0 - centers[second].0)
                            .hypot(centers[first].1 - centers[second].1)
                            > 20.0,
                        "seed={seed}: coastal ridges should be scattered apart"
                    );
                }
            }
        }
    }

    #[test]
    fn large_maps_preserve_valley_width_and_grow_the_river_network() {
        let reference_side = map_generator::REFERENCE_MAP_SIDE_TILES;
        let large_side = map_generator::HYDROLOGY_MAX_MAP_SIDE_TILES;
        let measurements = |side| {
            let generator = Generator::new(42, bounds(side), "river-valley", 0).unwrap();
            let hydrology = generator.hydrology.as_ref().unwrap();
            let x = f64::from(side) * 0.5;
            let mut river_tiles = 0;
            let mut local_width = 0usize;
            let mut current_width = 0usize;
            for z in 0..side {
                if generator.base_is_water(x, f64::from(z) + 0.5) {
                    current_width += 1;
                } else {
                    local_width = local_width.max(current_width);
                    current_width = 0;
                }
            }
            local_width = local_width.max(current_width);
            for z in 0..side {
                for x in 0..side {
                    river_tiles +=
                        usize::from(hydrology.river_at(f64::from(x) + 0.5, f64::from(z) + 0.5));
                }
            }
            (river_tiles, local_width)
        };
        let (reference_rivers, reference_width) = measurements(reference_side);
        let (large_rivers, large_width) = measurements(large_side);
        assert!(large_rivers > reference_rivers);
        assert!(reference_width > 0 && large_width > 0);
        assert!(
            reference_width.abs_diff(large_width)
                <= map_generator::HYDROLOGY_MAXIMUM_CHANNEL_WIDTH_TILES as usize,
            "river widths at reference and maximum map sizes: {reference_width}, {large_width}"
        );
    }
}
