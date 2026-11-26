use std::error::Error;
use std::fmt;

use crate::constants::{grid, terrain};

pub const CHUNK_SIDE: usize = grid::TILES_PER_CHUNK_EDGE as usize;
pub const CHUNK_TILES: usize = CHUNK_SIDE * CHUNK_SIDE;
pub const HALO_TILES: usize = terrain::NORMALIZER_HALO_TILES as usize;
pub const INPUT_SIDE: usize = CHUNK_SIDE + HALO_TILES * 2 + 1;
pub const INPUT_SAMPLES: usize = INPUT_SIDE * INPUT_SIDE;

const CORNERS: usize = terrain::CORNERS_PER_TILE as usize;
const NEIGHBOR_SIDE: usize = CHUNK_SIDE + 2;
const SMOOTHING_RADIUS: usize = terrain::NORMALIZER_SMOOTHING_RADIUS_TILES as usize;
const MAX_SLOPE: i32 = terrain::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS;
const EDGE_BITS: u32 = terrain::EDGE_BITS_PER_SIDE as u32;
const EDGE_MASK: u8 = (1 << EDGE_BITS) - 1;

const NW: usize = 0;
const NE: usize = 1;
const SE: usize = 2;
const SW: usize = 3;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
#[repr(u8)]
pub enum Surface {
    Grass = terrain::SURFACE_GRASS as u8,
    Dirt = terrain::SURFACE_DIRT as u8,
    Sand = terrain::SURFACE_SAND as u8,
    Rock = terrain::SURFACE_ROCK as u8,
    Pavement = terrain::SURFACE_PAVEMENT as u8,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
#[repr(u8)]
pub enum EdgeKind {
    None = terrain::EDGE_NONE as u8,
    Cliff = terrain::EDGE_CLIFF as u8,
    RetainingWall = terrain::EDGE_RETAINING_WALL as u8,
}

impl EdgeKind {
    fn from_raw(value: u8) -> Option<Self> {
        match value {
            value if value == Self::None as u8 => Some(Self::None),
            value if value == Self::Cliff as u8 => Some(Self::Cliff),
            value if value == Self::RetainingWall as u8 => Some(Self::RetainingWall),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
#[repr(u8)]
pub enum Direction {
    North = 0,
    East = 1,
    South = 2,
    West = 3,
}

impl Direction {
    fn opposite(self) -> Self {
        match self {
            Self::North => Self::South,
            Self::East => Self::West,
            Self::South => Self::North,
            Self::West => Self::East,
        }
    }
}

const DIRECTIONS: [Direction; CORNERS] = [
    Direction::North,
    Direction::East,
    Direction::South,
    Direction::West,
];

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Tile {
    /// Heights in NW, NE, SE, SW order, in terrain steps.
    pub corners: [i16; CORNERS],
    pub surface: u8,
    pub edge_flags: u8,
}

impl Tile {
    pub fn edge(&self, direction: Direction) -> Option<EdgeKind> {
        let shift = direction as u32 * EDGE_BITS;
        EdgeKind::from_raw((self.edge_flags >> shift) & EDGE_MASK)
    }

    fn set_edge(&mut self, direction: Direction, kind: EdgeKind) {
        let shift = direction as u32 * EDGE_BITS;
        self.edge_flags = (self.edge_flags & !(EDGE_MASK << shift)) | ((kind as u8) << shift);
    }
}

const EMPTY_TILE: Tile = Tile {
    corners: [0; CORNERS],
    surface: Surface::Grass as u8,
    edge_flags: 0,
};

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct NormalizedChunk {
    /// Tiles in row-major order: X increases within a row, Z increases north.
    pub tiles: [Tile; CHUNK_TILES],
    /// One bit per tile, least significant bit first within each byte.
    pub water_mask: [u8; world_format::WATER_MASK_BYTES],
}

impl NormalizedChunk {
    pub fn tile(&self, x: usize, z: usize) -> Option<&Tile> {
        (x < CHUNK_SIDE && z < CHUNK_SIDE).then(|| &self.tiles[z * CHUNK_SIDE + x])
    }
}

impl From<&NormalizedChunk> for world_format::ChunkData {
    fn from(chunk: &NormalizedChunk) -> Self {
        let mut data = Self::default();
        for (index, tile) in chunk.tiles.iter().enumerate() {
            let start = index * CORNERS;
            data.heights[start..start + CORNERS].copy_from_slice(&tile.corners);
            data.surface[index] = tile.surface;
            data.edges[index] = tile.edge_flags;
        }
        data.water_mask.copy_from_slice(&chunk.water_mask);
        data
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NormalizeConfig {
    pub vertical_scale: f64,
    pub peak_start_meters: f64,
    pub peak_compression: f64,
    pub min_height_steps: i16,
    pub max_height_steps: i16,
    pub sea_level_steps: i16,
}

impl Default for NormalizeConfig {
    fn default() -> Self {
        Self {
            vertical_scale: 1.0,
            peak_start_meters: terrain::NORMALIZER_PEAK_START_STEPS as f64
                * terrain::HEIGHT_STEP_METERS,
            peak_compression: terrain::NORMALIZER_PEAK_COMPRESSION,
            min_height_steps: i16::MIN,
            max_height_steps: i16::MAX,
            sea_level_steps: terrain::SEA_LEVEL_STEPS as i16,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ValidationError {
    InvalidShape {
        x: usize,
        z: usize,
    },
    InvalidSurface {
        x: usize,
        z: usize,
        surface: u8,
    },
    InvalidEdge {
        x: usize,
        z: usize,
        direction: Direction,
    },
    MismatchedEdge {
        x: usize,
        z: usize,
        direction: Direction,
    },
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid normalized terrain: {self:?}")
    }
}

impl Error for ValidationError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NormalizeError {
    InvalidSampleCount { expected: usize, actual: usize },
    NonFiniteSample { index: usize },
    InvalidVerticalScale,
    InvalidPeakCompression,
    InvalidHeightRange,
    InvalidOutput(ValidationError),
}

impl fmt::Display for NormalizeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSampleCount { expected, actual } => {
                write!(f, "expected {expected} height samples, got {actual}")
            }
            Self::NonFiniteSample { index } => write!(f, "height sample {index} is not finite"),
            Self::InvalidVerticalScale => write!(f, "vertical scale must be finite and positive"),
            Self::InvalidPeakCompression => write!(
                f,
                "peak start must be finite and nonnegative; compression must be in (0, 1]"
            ),
            Self::InvalidHeightRange => write!(f, "minimum height exceeds maximum height"),
            Self::InvalidOutput(error) => error.fmt(f),
        }
    }
}

impl Error for NormalizeError {}

/// Normalizes a chunk from a row-major grid of corner heights in meters.
///
/// The grid includes a two-tile halo on every side. X increases within a row,
/// Z increases north, and overlapping samples and settings must be identical.
pub fn normalize(
    samples: &[f64],
    config: &NormalizeConfig,
) -> Result<NormalizedChunk, NormalizeError> {
    if samples.len() != INPUT_SAMPLES {
        return Err(NormalizeError::InvalidSampleCount {
            expected: INPUT_SAMPLES,
            actual: samples.len(),
        });
    }
    if !config.vertical_scale.is_finite() || config.vertical_scale <= 0.0 {
        return Err(NormalizeError::InvalidVerticalScale);
    }
    if !config.peak_start_meters.is_finite()
        || config.peak_start_meters < 0.0
        || !config.peak_compression.is_finite()
        || config.peak_compression <= 0.0
        || config.peak_compression > 1.0
    {
        return Err(NormalizeError::InvalidPeakCompression);
    }
    if config.min_height_steps > config.max_height_steps {
        return Err(NormalizeError::InvalidHeightRange);
    }

    let mut quantized = [0i16; INPUT_SAMPLES];
    for (index, sample) in samples.iter().copied().enumerate() {
        if !sample.is_finite() {
            return Err(NormalizeError::NonFiniteSample { index });
        }
        quantized[index] = quantize(sample, config);
    }

    let smoothed = smooth_vertices(&quantized);
    let mut levels = [0i32; NEIGHBOR_SIDE * NEIGHBOR_SIDE];
    for z in 0..NEIGHBOR_SIDE {
        for x in 0..NEIGHBOR_SIDE {
            let sx = x + HALO_TILES - 1;
            let sz = z + HALO_TILES - 1;
            let corners = [
                smoothed[(sz + 1) * INPUT_SIDE + sx],
                smoothed[(sz + 1) * INPUT_SIDE + sx + 1],
                smoothed[sz * INPUT_SIDE + sx + 1],
                smoothed[sz * INPUT_SIDE + sx],
            ];
            levels[z * NEIGHBOR_SIDE + x] =
                tile_level(&corners, config.min_height_steps, config.max_height_steps);
        }
    }
    let mut neighborhood = [EMPTY_TILE; NEIGHBOR_SIDE * NEIGHBOR_SIDE];
    for z in 0..NEIGHBOR_SIDE {
        for x in 0..NEIGHBOR_SIDE {
            let level = levels[z * NEIGHBOR_SIDE + x];
            // Corner order NW, NE, SE, SW as vertex offsets within the neighborhood.
            let offsets = [(0, 1), (1, 1), (1, 0), (0, 0)];
            let corners = offsets.map(|(dx, dz)| {
                let (vx, vz) = (x + dx, z + dz);
                let vertex = smoothed[(vz + HALO_TILES - 1) * INPUT_SIDE + vx + HALO_TILES - 1];
                let height = i32::from(vertex);
                let corner = if (1..NEIGHBOR_SIDE).contains(&vx) && (1..NEIGHBOR_SIDE).contains(&vz)
                {
                    let around = [
                        levels[(vz - 1) * NEIGHBOR_SIDE + vx - 1],
                        levels[(vz - 1) * NEIGHBOR_SIDE + vx],
                        levels[vz * NEIGHBOR_SIDE + vx - 1],
                        levels[vz * NEIGHBOR_SIDE + vx],
                    ];
                    shared_corner(&around, height, level)
                } else {
                    // Outer halo vertices never touch a chunk tile edge.
                    height.clamp(level, level + MAX_SLOPE)
                };
                corner as i16
            });
            neighborhood[z * NEIGHBOR_SIDE + x].corners = corners;
        }
    }

    let mut chunk = NormalizedChunk {
        tiles: [EMPTY_TILE; CHUNK_TILES],
        water_mask: [0; world_format::WATER_MASK_BYTES],
    };
    for z in 0..CHUNK_SIDE {
        for x in 0..CHUNK_SIDE {
            let center = (z + 1) * NEIGHBOR_SIDE + x + 1;
            let mut tile = neighborhood[center];
            for direction in DIRECTIONS {
                let neighbor = match direction {
                    Direction::North => center + NEIGHBOR_SIDE,
                    Direction::East => center + 1,
                    Direction::South => center - NEIGHBOR_SIDE,
                    Direction::West => center - 1,
                };
                tile.set_edge(
                    direction,
                    required_edge(&tile, &neighborhood[neighbor], direction),
                );
            }
            tile.surface = surface_for(&tile, config.sea_level_steps);
            chunk.tiles[z * CHUNK_SIDE + x] = tile;
        }
    }
    validate_chunk(&chunk).map_err(NormalizeError::InvalidOutput)?;
    Ok(chunk)
}

fn quantize(sample: f64, config: &NormalizeConfig) -> i16 {
    let scaled = sample * config.vertical_scale;
    let magnitude = scaled.abs();
    let compressed = if scaled.is_infinite() {
        sample.abs() * (config.vertical_scale * config.peak_compression)
            + config.peak_start_meters * (1.0 - config.peak_compression)
    } else if magnitude > config.peak_start_meters {
        config.peak_start_meters + (magnitude - config.peak_start_meters) * config.peak_compression
    } else {
        magnitude
    };
    let steps = (compressed.copysign(scaled) / terrain::HEIGHT_STEP_METERS).round();
    steps.clamp(
        f64::from(config.min_height_steps),
        f64::from(config.max_height_steps),
    ) as i16
}

fn smooth_vertices(input: &[i16; INPUT_SAMPLES]) -> [i16; INPUT_SAMPLES] {
    let mut result = *input;
    for z in SMOOTHING_RADIUS..INPUT_SIDE - SMOOTHING_RADIUS {
        for x in SMOOTHING_RADIUS..INPUT_SIDE - SMOOTHING_RADIUS {
            let center = i32::from(input[z * INPUT_SIDE + x]);
            let mut total = 0i32;
            let mut count = 0i32;
            for nz in z - SMOOTHING_RADIUS..=z + SMOOTHING_RADIUS {
                for nx in x - SMOOTHING_RADIUS..=x + SMOOTHING_RADIUS {
                    let neighbor = i32::from(input[nz * INPUT_SIDE + nx]);
                    if (neighbor - center).abs() <= terrain::NORMALIZER_MINOR_DIFFERENCE_STEPS {
                        total += neighbor;
                        count += 1;
                    }
                }
            }
            let rounded = if total >= 0 {
                (total + count / 2) / count
            } else {
                (total - count / 2) / count
            };
            result[z * INPUT_SIDE + x] = rounded as i16;
        }
    }
    result
}

/// Returns the lower bound of the one-step interval that holds the tile's corners.
fn tile_level(corners: &[i16; CORNERS], min_height: i16, max_height: i16) -> i32 {
    let upper_limit = (i32::from(max_height) - MAX_SLOPE).max(i32::from(min_height));
    let mut sorted = corners.map(i32::from);
    sorted.sort_unstable();
    if sorted[CORNERS - 1] - sorted[0] <= MAX_SLOPE {
        return sorted[0].clamp(i32::from(min_height), upper_limit);
    }

    // Choosing an interval near the median avoids inventing a terrace halfway up a cliff.
    let median = sorted[(CORNERS - 1) / 2];
    let candidates =
        [median - MAX_SLOPE, median].map(|value| value.clamp(i32::from(min_height), upper_limit));
    candidates
        .into_iter()
        .min_by_key(|candidate| {
            let error: i32 = sorted
                .iter()
                .map(|height| (height - height.clamp(candidate, &(candidate + MAX_SLOPE))).abs())
                .sum();
            (error, *candidate)
        })
        .expect("there are always two candidate intervals")
}

const _: () = assert!(MAX_SLOPE == 1 && terrain::NATURAL_CLIFF_MIN_STEPS == MAX_SLOPE + 1);

/// Picks the corner height at a vertex for a tile with the given level.
///
/// Tiles around the vertex either share the corner or differ by at least a natural cliff, so
/// generated terrain never contains one-step seams. Levels one step apart are paired from the
/// highest level down and meet at the upper level; an unpaired level keeps the vertex height
/// when it stays a cliff away from the group above.
fn shared_corner(around: &[i32; CORNERS], vertex: i32, level: i32) -> i32 {
    let mut distinct = *around;
    distinct.sort_unstable_by(|a, b| b.cmp(a));
    let mut above: Option<i32> = None;
    let mut index = 0;
    while index < CORNERS {
        let top = distinct[index];
        let mut bottom = top;
        index += 1;
        while index < CORNERS && distinct[index] == top {
            index += 1;
        }
        if index < CORNERS && distinct[index] == top - MAX_SLOPE {
            bottom = distinct[index];
            while index < CORNERS && distinct[index] == bottom {
                index += 1;
            }
        }
        let corner = if bottom != top {
            top
        } else if vertex > top
            && above
                .is_none_or(|above| above - (top + MAX_SLOPE) >= terrain::NATURAL_CLIFF_MIN_STEPS)
        {
            top + MAX_SLOPE
        } else {
            top
        };
        if (bottom..=top).contains(&level) {
            return corner;
        }
        above = Some(corner);
    }
    unreachable!("the tile level is one of the levels around its vertex")
}

fn required_edge(tile: &Tile, neighbor: &Tile, direction: Direction) -> EdgeKind {
    let (own, other) = match direction {
        Direction::North => ([NW, NE], [SW, SE]),
        Direction::East => ([NE, SE], [NW, SW]),
        Direction::South => ([SW, SE], [NW, NE]),
        Direction::West => ([NW, SW], [NE, SE]),
    };
    let difference = own
        .into_iter()
        .zip(other)
        .map(|(a, b)| (i32::from(tile.corners[a]) - i32::from(neighbor.corners[b])).abs())
        .max()
        .expect("an edge always has two corners");
    if difference >= terrain::NATURAL_CLIFF_MIN_STEPS {
        EdgeKind::Cliff
    } else if difference > 0 {
        EdgeKind::RetainingWall
    } else {
        EdgeKind::None
    }
}

fn surface_for(tile: &Tile, sea_level_steps: i16) -> u8 {
    let min = i32::from(*tile.corners.iter().min().expect("a tile has corners"));
    let max = i32::from(*tile.corners.iter().max().expect("a tile has corners"));
    let sea = i32::from(sea_level_steps);
    if max >= sea + terrain::NORMALIZER_ROCK_HEIGHT_ABOVE_SEA_STEPS
        || DIRECTIONS
            .into_iter()
            .any(|direction| tile.edge(direction) == Some(EdgeKind::Cliff))
    {
        Surface::Rock as u8
    } else if max <= sea + terrain::NORMALIZER_SAND_HEIGHT_ABOVE_SEA_STEPS {
        Surface::Sand as u8
    } else if min != max {
        Surface::Dirt as u8
    } else {
        Surface::Grass as u8
    }
}

/// Validates tile shapes, surface IDs, and both sides of every internal edge.
pub fn validate_chunk(chunk: &NormalizedChunk) -> Result<(), ValidationError> {
    for z in 0..CHUNK_SIDE {
        for x in 0..CHUNK_SIDE {
            let tile = &chunk.tiles[z * CHUNK_SIDE + x];
            let min = i32::from(*tile.corners.iter().min().expect("a tile has corners"));
            let max = i32::from(*tile.corners.iter().max().expect("a tile has corners"));
            if max - min > MAX_SLOPE {
                return Err(ValidationError::InvalidShape { x, z });
            }
            if tile.surface > Surface::Pavement as u8 {
                return Err(ValidationError::InvalidSurface {
                    x,
                    z,
                    surface: tile.surface,
                });
            }
            for direction in DIRECTIONS {
                if tile.edge(direction).is_none() {
                    return Err(ValidationError::InvalidEdge { x, z, direction });
                }
            }
            if x + 1 < CHUNK_SIDE {
                validate_pair(
                    tile,
                    &chunk.tiles[z * CHUNK_SIDE + x + 1],
                    x,
                    z,
                    Direction::East,
                )?;
            }
            if z + 1 < CHUNK_SIDE {
                validate_pair(
                    tile,
                    &chunk.tiles[(z + 1) * CHUNK_SIDE + x],
                    x,
                    z,
                    Direction::North,
                )?;
            }
        }
    }
    Ok(())
}

/// Validates a seam against an independently normalized adjacent chunk.
pub fn validate_seam(
    chunk: &NormalizedChunk,
    neighbor: &NormalizedChunk,
    direction: Direction,
) -> Result<(), ValidationError> {
    for position in 0..CHUNK_SIDE {
        let (x, z, nx, nz) = match direction {
            Direction::North => (position, CHUNK_SIDE - 1, position, 0),
            Direction::East => (CHUNK_SIDE - 1, position, 0, position),
            Direction::South => (position, 0, position, CHUNK_SIDE - 1),
            Direction::West => (0, position, CHUNK_SIDE - 1, position),
        };
        validate_pair(
            &chunk.tiles[z * CHUNK_SIDE + x],
            &neighbor.tiles[nz * CHUNK_SIDE + nx],
            x,
            z,
            direction,
        )?;
    }
    Ok(())
}

fn validate_pair(
    tile: &Tile,
    neighbor: &Tile,
    x: usize,
    z: usize,
    direction: Direction,
) -> Result<(), ValidationError> {
    let required = required_edge(tile, neighbor, direction);
    if tile.edge(direction) != Some(required)
        || neighbor.edge(direction.opposite()) != Some(required)
    {
        return Err(ValidationError::MismatchedEdge { x, z, direction });
    }
    Ok(())
}
