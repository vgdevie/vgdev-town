//! Terrain chunk heights, edge flags, tile shape classification and validation.
use world_format::{ChunkData, CHUNK_SIDE, HEIGHT_COUNT, TILE_COUNT};

use crate::constants::terrain as terrain_constants;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TileShape {
    Flat,
    Slope,
    OuterCorner,
    InnerCorner,
    Saddle,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TerrainValidationError {
    InvalidHeightDifference {
        tile_x: usize,
        tile_z: usize,
        difference: i32,
    },
    InvalidSurface {
        tile_x: usize,
        tile_z: usize,
        surface: u8,
    },
    InvalidEdgeFlags {
        tile_x: usize,
        tile_z: usize,
        edges: u8,
    },
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct TerrainChunk {
    data: ChunkData,
}

impl TerrainChunk {
    pub fn from_chunk_data(data: ChunkData) -> Result<Self, TerrainValidationError> {
        let chunk = Self { data };
        chunk.validate()?;
        Ok(chunk)
    }

    pub fn data(&self) -> &ChunkData {
        &self.data
    }

    pub fn validate(&self) -> Result<(), TerrainValidationError> {
        for tile_z in 0..CHUNK_SIDE {
            for tile_x in 0..CHUNK_SIDE {
                let tile = tile_z * CHUNK_SIDE + tile_x;
                let corner_start = tile * terrain_constants::CORNERS_PER_TILE as usize;
                let corners = &self.data.heights[corner_start..corner_start + 4];
                let min = *corners.iter().min().expect("a tile has four corners");
                let max = *corners.iter().max().expect("a tile has four corners");
                let difference = i32::from(max) - i32::from(min);
                if difference > terrain_constants::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS {
                    return Err(TerrainValidationError::InvalidHeightDifference {
                        tile_x,
                        tile_z,
                        difference,
                    });
                }
                if self.data.surface[tile] > terrain_constants::SURFACE_PAVEMENT as u8 {
                    return Err(TerrainValidationError::InvalidSurface {
                        tile_x,
                        tile_z,
                        surface: self.data.surface[tile],
                    });
                }
                if edge_flags_have_unused_bits(self.data.edges[tile]) {
                    return Err(TerrainValidationError::InvalidEdgeFlags {
                        tile_x,
                        tile_z,
                        edges: self.data.edges[tile],
                    });
                }
            }
        }
        Ok(())
    }

    pub fn tile_shape(&self, tile_x: usize, tile_z: usize) -> Option<TileShape> {
        if tile_x >= CHUNK_SIDE || tile_z >= CHUNK_SIDE {
            return None;
        }
        let tile = tile_z * CHUNK_SIDE + tile_x;
        let corner_start = tile * terrain_constants::CORNERS_PER_TILE as usize;
        let corners = &self.data.heights[corner_start..corner_start + 4];
        let min = *corners.iter().min().expect("a tile has four corners");
        let levels = [
            corners[0] - min,
            corners[1] - min,
            corners[2] - min,
            corners[3] - min,
        ];

        if levels == [0, 0, 0, 0] {
            return Some(TileShape::Flat);
        }
        let high_count = levels.iter().filter(|&&level| level == 1).count();
        if high_count == 1 {
            return Some(TileShape::OuterCorner);
        }
        if high_count == 3 {
            return Some(TileShape::InnerCorner);
        }
        if high_count == 2 {
            let high_mask = levels.iter().enumerate().fold(0u8, |mask, (index, level)| {
                mask | (((*level == 1) as u8) << index)
            });
            if high_mask == 0b0011
                || high_mask == 0b1100
                || high_mask == 0b0110
                || high_mask == 0b1001
            {
                return Some(TileShape::Slope);
            }
            if high_mask == 0b0101 || high_mask == 0b1010 {
                return Some(TileShape::Saddle);
            }
        }
        None
    }

    pub fn encoded(&self) -> Result<Vec<u8>, world_format::FormatError> {
        world_format::encode_chunk(&self.data)
    }
}

const _: () = assert!(HEIGHT_COUNT == TILE_COUNT * 4);

fn edge_flags_have_unused_bits(flags: u8) -> bool {
    let bits = terrain_constants::EDGE_BITS_PER_SIDE as u32;
    let side_mask = (1u8 << bits) - 1;
    (0..4).any(|side| {
        let kind = (flags >> (side * bits as usize)) & side_mask;
        kind > terrain_constants::EDGE_RETAINING_WALL as u8
    })
}

pub fn classify_tile(corners: [i16; 4]) -> Option<TileShape> {
    let min = *corners.iter().min()?;
    if corners.iter().any(|&height| {
        i32::from(height) - i32::from(min) > terrain_constants::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS
    }) {
        return None;
    }
    let levels = corners.map(|height| i32::from(height) - i32::from(min));
    if levels == [0, 0, 0, 0] {
        return Some(TileShape::Flat);
    }
    let high_count = levels.iter().filter(|&&level| level == 1).count();
    match high_count {
        1 => Some(TileShape::OuterCorner),
        3 => Some(TileShape::InnerCorner),
        2 => {
            let high_mask = levels.iter().enumerate().fold(0u8, |mask, (index, level)| {
                mask | (((*level == 1) as u8) << index)
            });
            if high_mask == 0b0011
                || high_mask == 0b1100
                || high_mask == 0b0110
                || high_mask == 0b1001
            {
                Some(TileShape::Slope)
            } else if high_mask == 0b0101 || high_mask == 0b1010 {
                Some(TileShape::Saddle)
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_shape(corners: [i16; 4], expected: TileShape) {
        assert_eq!(classify_tile(corners), Some(expected), "{corners:?}");
    }

    #[test]
    fn recognizes_all_supported_tile_shapes() {
        assert_shape([0, 0, 0, 0], TileShape::Flat);
        assert_shape([0, 1, 1, 0], TileShape::Slope);
        assert_shape([0, 0, 1, 0], TileShape::OuterCorner);
        assert_shape([1, 1, 0, 1], TileShape::InnerCorner);
        assert_shape([0, 1, 0, 1], TileShape::Saddle);
    }

    #[test]
    fn rejects_extreme_height_difference_without_overflow() {
        let mut data = ChunkData::default();
        data.heights[0] = i16::MIN;
        data.heights[1] = i16::MAX;
        assert!(TerrainChunk::from_chunk_data(data).is_err());
        assert_eq!(classify_tile([i16::MIN, i16::MAX, 0, 0]), None);
    }

    #[test]
    fn recognizes_every_slope_and_saddle_orientation() {
        for corners in [[0, 0, 1, 1], [1, 1, 0, 0], [0, 1, 1, 0], [1, 0, 0, 1]] {
            assert_shape(corners, TileShape::Slope);
        }
        for corners in [[0, 1, 0, 1], [1, 0, 1, 0]] {
            assert_shape(corners, TileShape::Saddle);
        }
    }

    #[test]
    fn default_chunk_roundtrips_through_world_format() {
        let chunk = TerrainChunk::default();
        let loaded = world_format::decode_chunk(&chunk.encoded().expect("encode default chunk"))
            .expect("decode default chunk");
        assert_eq!(loaded, chunk.data);
    }

    #[test]
    fn rejects_invalid_surface_height_difference_and_edge_flags() {
        let mut chunk = TerrainChunk::default();
        chunk.data.heights[0..4].copy_from_slice(&[0, 1, 2, 0]);
        assert_eq!(
            chunk.validate(),
            Err(TerrainValidationError::InvalidHeightDifference {
                tile_x: 0,
                tile_z: 0,
                difference: 2,
            })
        );

        let mut chunk = TerrainChunk::default();
        chunk.data.surface[0] = terrain_constants::SURFACE_PAVEMENT as u8 + 1;
        assert!(matches!(
            chunk.validate(),
            Err(TerrainValidationError::InvalidSurface { .. })
        ));

        let mut chunk = TerrainChunk::default();
        chunk.data.edges[0] = 0xff;
        assert!(matches!(
            chunk.validate(),
            Err(TerrainValidationError::InvalidEdgeFlags { .. })
        ));
    }
}
