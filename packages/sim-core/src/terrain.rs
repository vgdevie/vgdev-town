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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerrainEditOperation {
    Raise,
    Lower,
    Flatten,
    Smooth,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerrainEditArea {
    pub min_x: usize,
    pub min_z: usize,
    pub max_x: usize,
    pub max_z: usize,
}

impl TerrainEditArea {
    pub fn tile(tile_x: usize, tile_z: usize) -> Self {
        Self {
            min_x: tile_x,
            min_z: tile_z,
            max_x: tile_x,
            max_z: tile_z,
        }
    }

    pub fn clamp(self) -> Self {
        Self {
            min_x: self.min_x.min(CHUNK_SIDE - 1),
            min_z: self.min_z.min(CHUNK_SIDE - 1),
            max_x: self.max_x.min(CHUNK_SIDE - 1),
            max_z: self.max_z.min(CHUNK_SIDE - 1),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerrainEditResult {
    pub before: ChunkData,
    pub after: ChunkData,
}

#[derive(Default)]
pub struct TerrainHistory {
    undo: Vec<TerrainEditResult>,
    redo: Vec<TerrainEditResult>,
}

impl TerrainHistory {
    pub fn apply(&mut self, before: ChunkData, after: ChunkData) -> TerrainEditResult {
        let result = TerrainEditResult { before, after };
        self.undo.push(result.clone());
        self.redo.clear();
        result
    }

    pub fn undo(&mut self) -> Option<ChunkData> {
        let result = self.undo.pop()?;
        self.redo.push(result.clone());
        Some(result.before)
    }

    pub fn redo(&mut self) -> Option<ChunkData> {
        let result = self.redo.pop()?;
        self.undo.push(result.clone());
        Some(result.after)
    }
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

    pub fn edit(
        &mut self,
        operation: TerrainEditOperation,
        area: TerrainEditArea,
        amount: i16,
        sharp: bool,
        target_height: i16,
    ) -> Result<TerrainEditResult, TerrainValidationError> {
        let before = self.data.clone();
        let area = area.clamp();
        for tile_z in area.min_z..=area.max_z {
            for tile_x in area.min_x..=area.max_x {
                let tile = tile_z * CHUNK_SIDE + tile_x;
                let start = tile * 4;
                match operation {
                    TerrainEditOperation::Raise => {
                        for height in &mut self.data.heights[start..start + 4] {
                            *height = (*height).saturating_add(amount);
                        }
                    }
                    TerrainEditOperation::Lower => {
                        for height in &mut self.data.heights[start..start + 4] {
                            *height = (*height).saturating_sub(amount);
                        }
                    }
                    TerrainEditOperation::Flatten => {
                        self.data.heights[start..start + 4].fill(target_height);
                    }
                    TerrainEditOperation::Smooth => {
                        let mut sum = 0i32;
                        for height in &self.data.heights[start..start + 4] {
                            sum += i32::from(*height);
                        }
                        let average = (sum + 2) / 4;
                        let mut min = i16::MAX;
                        let mut max = i16::MIN;
                        for height in &mut self.data.heights[start..start + 4] {
                            *height =
                                average.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16;
                            min = min.min(*height);
                            max = max.max(*height);
                        }
                        let _ = (min, max);
                    }
                }
            }
        }
        if sharp {
            self.update_sharp_edges();
        } else {
            self.propagate_slope(area);
        }
        self.validate()?;
        Ok(TerrainEditResult {
            before,
            after: self.data.clone(),
        })
    }

    fn propagate_slope(&mut self, area: TerrainEditArea) {
        for tile_z in area.min_z.saturating_sub(1)..=(area.max_z + 1).min(CHUNK_SIDE - 1) {
            for tile_x in area.min_x.saturating_sub(1)..=(area.max_x + 1).min(CHUNK_SIDE - 1) {
                let tile = tile_z * CHUNK_SIDE + tile_x;
                let start = tile * 4;
                let mut corners = [0i16; 4];
                corners.copy_from_slice(&self.data.heights[start..start + 4]);
                let mut sorted = corners.map(i32::from);
                sorted.sort_unstable();
                if sorted[3] - sorted[0]
                    <= terrain_constants::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS as i16 as i32
                {
                    continue;
                }
                let median = sorted[1];
                let lower =
                    median - terrain_constants::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS as i16 as i32;
                for height in &mut corners {
                    *height = i32::from(*height).clamp(lower, lower + 1) as i16;
                }
                self.data.heights[start..start + 4].copy_from_slice(&corners);
            }
        }
    }

    fn update_sharp_edges(&mut self) {
        for tile_z in 0..CHUNK_SIDE {
            for tile_x in 0..CHUNK_SIDE {
                let tile = tile_z * CHUNK_SIDE + tile_x;
                let mut flags = 0u8;
                for (direction, neighbor) in [
                    (
                        0usize,
                        tile_z
                            .checked_add(1)
                            .filter(|&z| z < CHUNK_SIDE)
                            .map(|z| z * CHUNK_SIDE + tile_x),
                    ),
                    (
                        1usize,
                        tile_x
                            .checked_add(1)
                            .filter(|&x| x < CHUNK_SIDE)
                            .map(|x| tile_z * CHUNK_SIDE + x),
                    ),
                    (
                        2usize,
                        tile_z.checked_sub(1).map(|z| z * CHUNK_SIDE + tile_x),
                    ),
                    (
                        3usize,
                        tile_x.checked_sub(1).map(|x| tile_z * CHUNK_SIDE + x),
                    ),
                ] {
                    if let Some(neighbor) = neighbor {
                        let kind = required_edge_kind(&self.data, tile, neighbor, direction);
                        if kind != terrain_constants::EDGE_NONE as u8 {
                            flags |= kind
                                << (direction * terrain_constants::EDGE_BITS_PER_SIDE as usize);
                        }
                    }
                }
                self.data.edges[tile] = flags;
            }
        }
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

fn required_edge_kind(data: &ChunkData, tile: usize, neighbor: usize, direction: usize) -> u8 {
    let start = tile * 4;
    let neighbor_start = neighbor * 4;
    let (own, other): ([usize; 2], [usize; 2]) = match direction {
        0 => ([0, 1], [2, 3]),
        1 => ([1, 2], [0, 3]),
        2 => ([2, 3], [0, 1]),
        _ => ([0, 3], [1, 2]),
    };
    let difference = own
        .into_iter()
        .zip(other)
        .map(|(own_corner, neighbor_corner)| {
            (i32::from(data.heights[start + own_corner])
                - i32::from(data.heights[neighbor_start + neighbor_corner]))
            .abs()
        })
        .max()
        .unwrap_or(0);
    if difference >= terrain_constants::NATURAL_CLIFF_MIN_STEPS {
        terrain_constants::EDGE_CLIFF as u8
    } else if difference > 0 {
        terrain_constants::EDGE_RETAINING_WALL as u8
    } else {
        terrain_constants::EDGE_NONE as u8
    }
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
    fn undo_and_redo_restore_exact_chunk_data() {
        let mut chunk = TerrainChunk::default();
        let before = chunk.data().clone();
        let result = chunk
            .edit(
                TerrainEditOperation::Raise,
                TerrainEditArea::tile(3, 5),
                1,
                false,
                0,
            )
            .expect("raise is valid");
        assert_ne!(before, result.after);

        let mut history = TerrainHistory::default();
        history.apply(before.clone(), result.after.clone());
        assert_eq!(history.undo(), Some(before));
        assert_eq!(history.redo(), Some(result.after));
    }

    #[test]
    fn sharp_edit_marks_matching_retaining_or_cliff_edges() {
        let mut chunk = TerrainChunk::default();
        let start = 0;
        chunk.data.heights[start..start + 4].copy_from_slice(&[0, 0, 0, 0]);
        let neighbor = CHUNK_SIDE;
        let neighbor_start = neighbor * 4;
        chunk.data.heights[neighbor_start..neighbor_start + 4].copy_from_slice(&[2, 2, 2, 2]);

        chunk.update_sharp_edges();
        assert_eq!(
            chunk.data.edges[0] & 0b11,
            terrain_constants::EDGE_CLIFF as u8
        );
        assert_eq!(
            (chunk.data.edges[neighbor] >> 4) & 0b11,
            terrain_constants::EDGE_CLIFF as u8
        );
    }

    #[test]
    fn repeated_edits_are_deterministic() {
        fn run() -> ChunkData {
            let mut chunk = TerrainChunk::default();
            for step in 0..100usize {
                let tile_x = (step * 17 + 3) % CHUNK_SIDE;
                let tile_z = (step * 11 + 7) % CHUNK_SIDE;
                chunk
                    .edit(
                        match step % 3 {
                            0 => TerrainEditOperation::Raise,
                            1 => TerrainEditOperation::Lower,
                            _ => TerrainEditOperation::Flatten,
                        },
                        TerrainEditArea::tile(tile_x, tile_z),
                        1,
                        step % 5 == 0,
                        (step % 7) as i16 - 3,
                    )
                    .expect("deterministic edit sequence is valid");
            }
            chunk.data().clone()
        }

        assert_eq!(run(), run());
    }

    #[test]
    fn ten_thousand_random_edits_keep_valid_tile_shapes() {
        let mut chunk = TerrainChunk::default();
        let mut seed = 0x4d595df4d0f33173u64;
        let mut history = TerrainHistory::default();
        for step in 0..10_000 {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let tile_x = ((seed >> 32) as usize) % CHUNK_SIDE;
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let tile_z = ((seed >> 32) as usize) % CHUNK_SIDE;
            let operation = match step % 3 {
                0 => TerrainEditOperation::Raise,
                1 => TerrainEditOperation::Lower,
                _ => TerrainEditOperation::Flatten,
            };
            let area = TerrainEditArea::tile(tile_x, tile_z);
            let amount = 1;
            let target = ((step % 7) as i16) - 3;
            let result = chunk
                .edit(operation, area, amount, false, target)
                .expect("random terrain edit must keep valid shapes");
            history.apply(result.before, result.after);
            chunk.validate().expect("chunk remains valid");
        }
        assert!(history.undo().is_some());
        assert!(history.redo().is_some());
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
