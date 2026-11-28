//! Mountain features for finite maps: curved ranges, massifs and rare volcanoes.
//!
//! Heights are in terrain steps. Feature sizes are authored for the reference map side and grow
//! with the map side, while feature cells grow at the same rate so mountain coverage stays stable.

use serde::Deserialize;
use world_format::MapBounds;

use crate::constants::map_generator as mg;
use crate::generator::{fractal_noise, lattice, smoothstep};

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MountainPreset {
    /// Side of the placement cell at the reference map side, in tiles.
    pub(crate) cell_tiles: f64,
    /// Probability that a cell holds a mountain feature.
    pub(crate) feature_chance: f64,
    /// Share of features that are radial massifs instead of ranges.
    pub(crate) massif_chance: f64,
    /// Share of features that are volcanoes; checked before massifs.
    pub(crate) volcano_chance: f64,
    /// Typical crest height at the reference map side.
    pub(crate) height_steps: f64,
    /// Typical range length at the reference map side.
    pub(crate) length_tiles: f64,
}

impl MountainPreset {
    pub(crate) fn is_valid(&self) -> bool {
        let unit = 0.0..=f64::from(mg::MOUNTAIN_MAX_FEATURE_CHANCE);
        self.cell_tiles.is_finite()
            && self.cell_tiles >= f64::from(mg::MOUNTAIN_MIN_CELL_TILES)
            && unit.contains(&self.feature_chance)
            && unit.contains(&self.massif_chance)
            && unit.contains(&self.volcano_chance)
            && (0.0..=f64::from(mg::MOUNTAIN_MAX_HEIGHT_STEPS)).contains(&self.height_steps)
            && self.length_tiles.is_finite()
            && self.length_tiles > 0.0
            && self.length_tiles <= f64::from(mg::MOUNTAIN_MAX_LENGTH_TILES)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum MountainKind {
    Range,
    Massif,
    Volcano,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CrestNode {
    pub(crate) x: f64,
    pub(crate) z: f64,
    pub(crate) crest_steps: f64,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Volcano {
    pub(crate) x: f64,
    pub(crate) z: f64,
    pub(crate) height_steps: f64,
    pub(crate) slope_steps: f64,
    pub(crate) rim_radius_tiles: f64,
    pub(crate) crater_depth_steps: f64,
}

#[derive(Clone, Debug)]
pub(crate) struct MountainFeature {
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) kind: MountainKind,
    pub(crate) ridges: Vec<Vec<CrestNode>>,
    pub(crate) volcano: Option<Volcano>,
    min_x: f64,
    min_z: f64,
    max_x: f64,
    max_z: f64,
}

impl MountainFeature {
    fn contains(&self, x: f64, z: f64) -> bool {
        (self.min_x..=self.max_x).contains(&x) && (self.min_z..=self.max_z).contains(&z)
    }

    fn update_bounds(&mut self, x: f64, z: f64, reach: f64) {
        self.min_x = self.min_x.min(x - reach);
        self.min_z = self.min_z.min(z - reach);
        self.max_x = self.max_x.max(x + reach);
        self.max_z = self.max_z.max(z + reach);
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Mountains {
    seed: u64,
    scale: f64,
    height_scale: f64,
    pub(crate) features: Vec<MountainFeature>,
}

struct Random {
    seed: u64,
    index: i64,
}

impl Random {
    /// Uniform value in [-1, 1).
    fn signed(&mut self) -> f64 {
        self.index += 1;
        lattice(self.seed, self.index, 0)
    }

    /// Uniform value in [0, 1).
    fn unit(&mut self) -> f64 {
        (self.signed() + 1.0) * 0.5
    }
}

/// Growth factor for mountain lengths and placement cells on larger maps.
pub(crate) fn size_scale(map_side: f64) -> f64 {
    scale_for(map_side, mg::MOUNTAIN_SIZE_EXPONENT)
}

/// Growth factor for mountain heights on larger maps.
pub(crate) fn height_scale(map_side: f64) -> f64 {
    scale_for(map_side, mg::MOUNTAIN_HEIGHT_EXPONENT)
}

fn scale_for(map_side: f64, exponent: f64) -> f64 {
    (map_side / f64::from(mg::REFERENCE_MAP_SIDE_TILES))
        .powf(exponent)
        .clamp(1.0, f64::from(mg::MOUNTAIN_MAX_SIZE_SCALE))
}

impl Mountains {
    pub(crate) fn none() -> Self {
        Self {
            seed: 0,
            scale: 1.0,
            height_scale: 1.0,
            features: Vec::new(),
        }
    }

    /// `land_tiles` returns the approximate distance to water in tiles (negative in water).
    pub(crate) fn new(
        seed: u64,
        bounds: MapBounds,
        preset: &MountainPreset,
        land_tiles: impl Fn(f64, f64) -> f64,
    ) -> Self {
        let width = f64::from(bounds.max_x) - f64::from(bounds.min_x) + 1.0;
        let height = f64::from(bounds.max_z) - f64::from(bounds.min_z) + 1.0;
        let scale = size_scale(width.min(height));
        let mut mountains = Self {
            seed,
            scale,
            height_scale: height_scale(width.min(height)),
            features: Vec::new(),
        };
        if preset.height_steps <= 0.0 || preset.feature_chance <= 0.0 {
            return mountains;
        }
        let cell = (preset.cell_tiles * scale).min(width.max(height));
        let cells_x = (width / cell).ceil().max(1.0) as i64;
        let cells_z = (height / cell).ceil().max(1.0) as i64;
        // Cells are centered on the map so leftover space is split between both edges.
        let origin_x = f64::from(bounds.min_x) + (width - cells_x as f64 * cell) * 0.5;
        let origin_z = f64::from(bounds.min_z) + (height - cells_z as f64 * cell) * 0.5;
        for cell_z in 0..cells_z {
            for cell_x in 0..cells_x {
                let mut random = Random {
                    seed: seed
                        ^ 0x7f4a7c159e3779b9
                        ^ (cell_x as u64).wrapping_mul(0x9e3779b97f4a7c15)
                        ^ (cell_z as u64).wrapping_mul(0xc2b2ae3d27d4eb4f),
                    index: 0,
                };
                if random.unit() >= preset.feature_chance {
                    continue;
                }
                let jitter = mg::MOUNTAIN_CELL_JITTER_FRACTION * cell;
                let center_x = origin_x + (cell_x as f64 + 0.5) * cell + random.signed() * jitter;
                let center_z = origin_z + (cell_z as f64 + 0.5) * cell + random.signed() * jitter;
                let fade = f64::from(mg::MOUNTAIN_SHORE_FADE_TILES) * scale;
                if land_tiles(center_x, center_z) < fade {
                    continue;
                }
                let crest =
                    preset.height_steps * mountains.height_scale * (0.85 + 0.3 * random.unit());
                let length = preset.length_tiles * scale;
                let kind_roll = random.unit();
                let feature = if kind_roll < preset.volcano_chance {
                    mountains.volcano(center_x, center_z, crest, &land_tiles)
                } else if random.unit() < preset.massif_chance {
                    mountains.massif(center_x, center_z, crest, length, &mut random, &land_tiles)
                } else {
                    mountains.range(center_x, center_z, crest, length, &mut random, &land_tiles)
                };
                mountains.features.push(feature);
            }
        }
        mountains
    }

    fn shore_fade(&self, land_tiles: &impl Fn(f64, f64) -> f64, x: f64, z: f64) -> f64 {
        let fade = f64::from(mg::MOUNTAIN_SHORE_FADE_TILES) * self.scale;
        smoothstep((land_tiles(x, z) / fade).clamp(0.0, 1.0))
    }

    fn empty_feature(kind: MountainKind) -> MountainFeature {
        MountainFeature {
            kind,
            ridges: Vec::new(),
            volcano: None,
            min_x: f64::INFINITY,
            min_z: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_z: f64::NEG_INFINITY,
        }
    }

    fn reach(&self, crest: f64, slope: f64) -> f64 {
        crest / slope * (1.0 + mg::MOUNTAIN_GULLY_STRENGTH)
            + mg::MOUNTAIN_CREST_ROUNDNESS_TILES * self.height_scale
    }

    fn add_ridge(&self, feature: &mut MountainFeature, nodes: Vec<CrestNode>) {
        for node in &nodes {
            let reach = self.reach(node.crest_steps, mg::MOUNTAIN_FLANK_SLOPE_STEPS);
            feature.update_bounds(node.x, node.z, reach);
        }
        feature.ridges.push(nodes);
    }

    /// A curved chain of peaks and saddles that tapers at both ends.
    fn range(
        &self,
        center_x: f64,
        center_z: f64,
        crest: f64,
        length: f64,
        random: &mut Random,
        land_tiles: &impl Fn(f64, f64) -> f64,
    ) -> MountainFeature {
        let count = mg::MOUNTAIN_RANGE_NODES as usize;
        let length = length * (1.0 + mg::MOUNTAIN_RANGE_LENGTH_VARIATION * random.signed());
        let segment = length / (count - 1) as f64;
        let mut heading = std::f64::consts::PI * random.unit();
        let mut points = Vec::with_capacity(count);
        let (mut x, mut z) = (0.0, 0.0);
        for index in 0..count {
            if index > 0 {
                heading += mg::MOUNTAIN_RANGE_TURN_RADIANS * random.signed();
                x += heading.cos() * segment;
                z += heading.sin() * segment;
            }
            points.push((x, z));
        }
        let mean_x = points.iter().map(|point| point.0).sum::<f64>() / count as f64;
        let mean_z = points.iter().map(|point| point.1).sum::<f64>() / count as f64;
        let main_peak = 1 + (random.unit() * (count - 2) as f64) as usize;
        let nodes = points
            .into_iter()
            .enumerate()
            .map(|(index, (x, z))| {
                let fraction = if index == 0 || index == count - 1 {
                    mg::MOUNTAIN_RANGE_END_CREST_FRACTION
                } else if index == main_peak {
                    mg::MOUNTAIN_MAIN_PEAK_FRACTION
                } else {
                    let minimum = mg::MOUNTAIN_NODE_CREST_MIN_FRACTION;
                    minimum + (1.0 - minimum) * random.unit()
                };
                let x = center_x + x - mean_x;
                let z = center_z + z - mean_z;
                CrestNode {
                    x,
                    z,
                    crest_steps: crest * fraction * self.shore_fade(land_tiles, x, z),
                }
            })
            .collect();
        let mut feature = Self::empty_feature(MountainKind::Range);
        self.add_ridge(&mut feature, nodes);
        feature
    }

    /// A central summit with several bent spurs radiating from it.
    fn massif(
        &self,
        center_x: f64,
        center_z: f64,
        crest: f64,
        length: f64,
        random: &mut Random,
        land_tiles: &impl Fn(f64, f64) -> f64,
    ) -> MountainFeature {
        let arms_span = mg::MOUNTAIN_MASSIF_ARMS_MAX - mg::MOUNTAIN_MASSIF_ARMS_MIN + 1;
        let arms = mg::MOUNTAIN_MASSIF_ARMS_MIN + ((random.unit() * f64::from(arms_span)) as i32);
        let start = std::f64::consts::TAU * random.unit();
        let center = CrestNode {
            x: center_x,
            z: center_z,
            crest_steps: crest
                * mg::MOUNTAIN_MASSIF_CENTER_FRACTION
                * self.shore_fade(land_tiles, center_x, center_z),
        };
        let mut feature = Self::empty_feature(MountainKind::Massif);
        for arm in 0..arms {
            let mut heading = start
                + std::f64::consts::TAU * f64::from(arm) / f64::from(arms)
                + mg::MOUNTAIN_RANGE_TURN_RADIANS * random.signed();
            let arm_length =
                length * mg::MOUNTAIN_MASSIF_ARM_LENGTH_FRACTION * (0.7 + 0.6 * random.unit());
            let mut nodes = vec![center];
            let (mut x, mut z) = (center_x, center_z);
            for (index, fraction) in [
                mg::MOUNTAIN_MASSIF_MID_FRACTION * (0.8 + 0.4 * random.unit()),
                mg::MOUNTAIN_RANGE_END_CREST_FRACTION,
            ]
            .into_iter()
            .enumerate()
            {
                if index > 0 {
                    heading += mg::MOUNTAIN_RANGE_TURN_RADIANS * random.signed();
                }
                x += heading.cos() * arm_length * 0.5;
                z += heading.sin() * arm_length * 0.5;
                nodes.push(CrestNode {
                    x,
                    z,
                    crest_steps: crest * fraction * self.shore_fade(land_tiles, x, z),
                });
            }
            self.add_ridge(&mut feature, nodes);
        }
        feature
    }

    /// A lone cone with a summit crater.
    fn volcano(
        &self,
        x: f64,
        z: f64,
        crest: f64,
        land_tiles: &impl Fn(f64, f64) -> f64,
    ) -> MountainFeature {
        let rim_radius_tiles = f64::from(mg::MOUNTAIN_VOLCANO_RIM_RADIUS_TILES) * self.scale;
        let volcano = Volcano {
            x,
            z,
            height_steps: crest
                * mg::MOUNTAIN_VOLCANO_HEIGHT_FRACTION
                * self.shore_fade(land_tiles, x, z),
            slope_steps: mg::MOUNTAIN_FLANK_SLOPE_STEPS * mg::MOUNTAIN_VOLCANO_SLOPE_FRACTION,
            rim_radius_tiles,
            crater_depth_steps: rim_radius_tiles * mg::MOUNTAIN_VOLCANO_CRATER_DEPTH_FRACTION,
        };
        let mut feature = Self::empty_feature(MountainKind::Volcano);
        let reach = rim_radius_tiles + self.reach(volcano.height_steps, volcano.slope_steps);
        feature.update_bounds(x, z, reach);
        feature.volcano = Some(volcano);
        feature
    }

    /// Mountain height in steps at a relief coordinate.
    pub(crate) fn height_steps(&self, x: f64, z: f64) -> f64 {
        let mut gully = None;
        let mut height = 0.0f64;
        let roundness = mg::MOUNTAIN_CREST_ROUNDNESS_TILES * self.height_scale;
        let flank = mg::MOUNTAIN_FLANK_SLOPE_STEPS;
        for feature in self
            .features
            .iter()
            .filter(|feature| feature.contains(x, z))
        {
            let gully = *gully.get_or_insert_with(|| self.gully_factor(x, z));
            for ridge in &feature.ridges {
                for pair in ridge.windows(2) {
                    let (a, b) = (pair[0], pair[1]);
                    let (dx, dz) = (b.x - a.x, b.z - a.z);
                    let length_squared = dx * dx + dz * dz;
                    let t = if length_squared > 0.0 {
                        (((x - a.x) * dx + (z - a.z) * dz) / length_squared).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    let distance = (x - a.x - dx * t).hypot(z - a.z - dz * t) * gully;
                    let crest = a.crest_steps + (b.crest_steps - a.crest_steps) * smoothstep(t);
                    let rounded = (distance * distance + roundness * roundness).sqrt() - roundness;
                    height = height.max(crest - flank * rounded);
                }
            }
            if let Some(volcano) = feature.volcano {
                let distance = (x - volcano.x).hypot(z - volcano.z);
                let cone = if distance >= volcano.rim_radius_tiles {
                    let outside = (distance - volcano.rim_radius_tiles) * gully;
                    volcano.height_steps - volcano.slope_steps * outside
                } else {
                    let inside = 1.0 - distance / volcano.rim_radius_tiles;
                    volcano.height_steps - volcano.crater_depth_steps * smoothstep(inside)
                };
                height = height.max(cone);
            }
        }
        height
    }

    /// Stretches flank distances along noise lines to carve gullies and leave spurs between them.
    fn gully_factor(&self, x: f64, z: f64) -> f64 {
        let scale = f64::from(mg::MOUNTAIN_GULLY_SCALE_TILES) * self.scale;
        let noise = fractal_noise(self.seed ^ 0x5851f42d4c957f2d, x / scale, z / scale);
        let line = (1.0 - noise.abs()).powi(2);
        1.0 + mg::MOUNTAIN_GULLY_STRENGTH * line
    }
}
