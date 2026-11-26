use std::error::Error;
use std::fmt;

use serde::Deserialize;
use world_format::MapBounds;

use crate::constants::terrain;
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

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Profile {
    Plain,
    Coast,
    Islands,
    Valley,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preset {
    id: String,
    profile: Profile,
    base_steps: f64,
    amplitude_steps: f64,
    profile_steps: f64,
    scale_tiles: f64,
    octaves: u32,
    persistence: f64,
    lacunarity: f64,
    ridge_weight: f64,
    warp_tiles: f64,
}

#[derive(Debug)]
pub enum GenerateError {
    UnknownPreset(String),
    InvalidPreset(String),
    InvalidBounds,
    ChunkOutsideBounds { cx: i32, cz: i32 },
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
pub struct Generator {
    seed: u64,
    bounds: MapBounds,
    preset: Preset,
    sea_level_steps: i16,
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
            || !preset.scale_tiles.is_finite()
            || preset.scale_tiles <= 0.0
            || !(1..=16).contains(&preset.octaves)
            || !(0.0..=1.0).contains(&preset.persistence)
            || !(1.0..=4.0).contains(&preset.lacunarity)
            || !(0.0..=1.0).contains(&preset.ridge_weight)
            || !preset.base_steps.is_finite()
            || !preset.amplitude_steps.is_finite()
            || !preset.profile_steps.is_finite()
            || !preset.warp_tiles.is_finite()
        {
            return Err(GenerateError::InvalidPreset(preset_id.to_owned()));
        }
        Ok(Self {
            seed,
            bounds,
            preset,
            sea_level_steps,
            config: NormalizeConfig {
                min_height_steps: (i32::from(i16::MIN) - i32::from(sea_level_steps))
                    .max(i32::from(i16::MIN)) as i16,
                max_height_steps: (i32::from(i16::MAX) - i32::from(sea_level_steps))
                    .min(i32::from(i16::MAX)) as i16,
                ..NormalizeConfig::default()
            },
        })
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
        let mut samples = [0.0; INPUT_SAMPLES];
        for z in 0..INPUT_SIDE {
            for x in 0..INPUT_SIDE {
                samples[z * INPUT_SIDE + x] = self.height(
                    (x0 + x as i64 - HALO_TILES as i64) as f64,
                    (z0 + z as i64 - HALO_TILES as i64) as f64,
                );
            }
        }
        let mut chunk = normalize(&samples, &self.config).map_err(GenerateError::Normalize)?;
        for tile in &mut chunk.tiles {
            for corner in &mut tile.corners {
                *corner = (i32::from(*corner) + i32::from(self.sea_level_steps)) as i16;
            }
        }
        Ok(chunk)
    }

    fn height(&self, x: f64, z: f64) -> f64 {
        let p = &self.preset;
        let scale = p.scale_tiles;
        let wx =
            x + value_noise(self.seed ^ 0xa0761d6478bd642f, x / scale, z / scale) * p.warp_tiles;
        let wz =
            z + value_noise(self.seed ^ 0xe7037ed1a0b428db, x / scale, z / scale) * p.warp_tiles;
        let mut frequency = 1.0 / scale;
        let mut amplitude = 1.0;
        let mut sum = 0.0;
        let mut total = 0.0;
        for octave in 0..p.octaves {
            let n = value_noise(
                self.seed.wrapping_add(u64::from(octave)),
                wx * frequency,
                wz * frequency,
            );
            let ridge = 1.0 - 2.0 * n.abs();
            sum += (n * (1.0 - p.ridge_weight) + ridge * p.ridge_weight) * amplitude;
            total += amplitude;
            amplitude *= p.persistence;
            frequency *= p.lacunarity;
        }
        let nx = (x - f64::from(self.bounds.min_x))
            / (f64::from(self.bounds.max_x) - f64::from(self.bounds.min_x) + 1.0);
        let nz = (z - f64::from(self.bounds.min_z))
            / (f64::from(self.bounds.max_z) - f64::from(self.bounds.min_z) + 1.0);
        let profile = match p.profile {
            Profile::Plain => 0.0,
            Profile::Coast => 2.0 * nx - 1.0,
            Profile::Islands => 1.0 - 2.0 * ((2.0 * nx - 1.0).powi(2) + (2.0 * nz - 1.0).powi(2)),
            Profile::Valley => (2.0 * nz - 1.0).abs(),
        };
        (p.base_steps + p.amplitude_steps * sum / total + p.profile_steps * profile)
            * terrain::HEIGHT_STEP_METERS
    }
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
