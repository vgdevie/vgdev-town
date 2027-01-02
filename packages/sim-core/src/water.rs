use std::collections::{BTreeMap, BTreeSet};

use world_format::{
    decode_chunk, decode_zones_section, encode_chunk, encode_zones_section, ChunkData, ZoneSection,
    CHUNK_SIDE, TILE_COUNT,
};

use crate::constants::{terrain, water};
use crate::terrain::TerrainChunk;
use crate::terrain_edit::ChunkEdit;
use crate::world::{BuildingErrorCode, ChunkSource, ChunkWorld, WorldError};

const SIDE: i32 = CHUNK_SIDE as i32;
const CORNERS: usize = terrain::CORNERS_PER_TILE as usize;
fn chunk_of(x: i32, z: i32) -> (i32, i32) {
    (x.div_euclid(SIDE), z.div_euclid(SIDE))
}

fn index_of(x: i32, z: i32) -> usize {
    (z.rem_euclid(SIDE) * SIDE + x.rem_euclid(SIDE)) as usize
}

fn has_water(data: &ChunkData, index: usize) -> bool {
    data.water_mask[index / u8::BITS as usize] & (1 << (index % u8::BITS as usize)) != 0
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WaterSurface {
    Flat,
    Slope,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DropKind {
    Rapid,
    Waterfall,
}

/// A rational position on an edge, from its first corner to its second.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct EdgePosition {
    pub numerator: i32,
    pub denominator: i32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DropSegment {
    pub start: EdgePosition,
    pub end: EdgePosition,
    /// True if this tile is higher; false if the neighbour is higher.
    pub own_is_higher: bool,
    pub kind: DropKind,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WaterEdge {
    /// North or east: each shared edge has exactly one owner.
    pub neighbor: (i32, i32),
    pub segments: Vec<DropSegment>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WaterTile {
    pub corners: [i16; 4],
    pub surface: WaterSurface,
    pub flow: (i8, i8),
    pub depth: u8,
    pub drops: Vec<WaterEdge>,
}

struct Reader<'a, S: ChunkSource> {
    world: &'a mut ChunkWorld<S>,
    chunks: BTreeMap<(i32, i32), ChunkData>,
    loaded: Vec<(i32, i32)>,
}

impl<'a, S: ChunkSource> Reader<'a, S> {
    fn new(world: &'a mut ChunkWorld<S>, chunks: BTreeMap<(i32, i32), ChunkData>) -> Self {
        Self {
            world,
            chunks,
            loaded: Vec::new(),
        }
    }

    fn chunk(&mut self, x: i32, z: i32) -> Result<&ChunkData, WorldError> {
        let key = chunk_of(x, z);
        if let std::collections::btree_map::Entry::Vacant(entry) = self.chunks.entry(key) {
            let resident = self.world.is_resident(key.0, key.1);
            let bytes = self.world.get(key.0, key.1)?.to_vec();
            if !resident {
                self.loaded.push(key);
            }
            let data = decode_chunk(&bytes).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
            TerrainChunk::from_chunk_data(data.clone())
                .map_err(|e| WorldError::InvalidChunk(format!("{e:?}")))?;
            entry.insert(data);
        }
        Ok(&self.chunks[&key])
    }

    fn contains(&self, x: i32, z: i32) -> bool {
        self.world.bounds().contains_tile(x, z)
    }

    fn wet(&mut self, x: i32, z: i32) -> Result<bool, WorldError> {
        Ok(has_water(self.chunk(x, z)?, index_of(x, z)))
    }

    fn describe(&mut self, x: i32, z: i32) -> Result<Option<WaterTile>, WorldError> {
        if !self.contains(x, z) {
            return Err(WorldError::OutsideWorld(chunk_of(x, z).0, chunk_of(x, z).1));
        }
        let index = index_of(x, z);
        let data = self.chunk(x, z)?;
        if !has_water(data, index) {
            return Ok(None);
        }
        let corners: [i16; 4] = data.heights[index * CORNERS..index * CORNERS + CORNERS]
            .try_into()
            .expect("four terrain corners");
        let [nw, ne, se, sw] = corners.map(i32::from);
        let flow = (
            (nw + sw - ne - se).signum() as i8,
            (sw + se - nw - ne).signum() as i8,
        );
        let surface = if corners.iter().all(|&h| h == corners[0]) {
            WaterSurface::Flat
        } else {
            WaterSurface::Slope
        };
        let mut nearest = None;
        let radius = water::DEPTH_SEARCH_RADIUS_TILES;
        for dz in -radius..=radius {
            for dx in -radius..=radius {
                let distance = dx.abs() + dz.abs();
                if distance == 0 || distance > radius || nearest.is_some_and(|n| distance >= n) {
                    continue;
                }
                let (Some(nx), Some(nz)) = (x.checked_add(dx), z.checked_add(dz)) else {
                    continue;
                };
                if self.contains(nx, nz) && !self.wet(nx, nz)? {
                    nearest = Some(distance);
                }
            }
        }
        let depth = match nearest {
            Some(distance) if distance <= water::SHALLOW_MAX_DISTANCE_TILES => 1,
            Some(distance) if distance <= water::MEDIUM_MAX_DISTANCE_TILES => 2,
            _ => 3,
        };
        let mut drops = Vec::new();
        for (dx, dz, own, other) in [(0, 1, [0, 1], [3, 2]), (1, 0, [1, 2], [0, 3])] {
            let (Some(nx), Some(nz)) = (x.checked_add(dx), z.checked_add(dz)) else {
                continue;
            };
            if !self.contains(nx, nz) || !self.wet(nx, nz)? {
                continue;
            }
            let data = self.chunk(nx, nz)?;
            let start = index_of(nx, nz) * CORNERS;
            let a = i32::from(corners[own[0]]) - i32::from(data.heights[start + other[0]]);
            let b = i32::from(corners[own[1]]) - i32::from(data.heights[start + other[1]]);
            if a == 0 && b == 0 {
                continue;
            }
            let kind = if a.abs().max(b.abs()) >= water::WATERFALL_MIN_STEPS {
                DropKind::Waterfall
            } else {
                DropKind::Rapid
            };
            let zero = EdgePosition {
                numerator: 0,
                denominator: 1,
            };
            let one = EdgePosition {
                numerator: 1,
                denominator: 1,
            };
            let segments = if a.signum() * b.signum() < 0 {
                let crossing = EdgePosition {
                    numerator: a.abs(),
                    denominator: a.abs() + b.abs(),
                };
                vec![
                    DropSegment {
                        start: zero,
                        end: crossing,
                        own_is_higher: a > 0,
                        kind,
                    },
                    DropSegment {
                        start: crossing,
                        end: one,
                        own_is_higher: b > 0,
                        kind,
                    },
                ]
            } else {
                vec![DropSegment {
                    start: zero,
                    end: one,
                    own_is_higher: a.max(b) > 0,
                    kind,
                }]
            };
            drops.push(WaterEdge {
                neighbor: (nx, nz),
                segments,
            });
        }
        Ok(Some(WaterTile {
            corners,
            surface,
            flow,
            depth,
            drops,
        }))
    }
}

impl<S: ChunkSource> Drop for Reader<'_, S> {
    fn drop(&mut self) {
        for &(cx, cz) in &self.loaded {
            self.world.release(cx, cz);
        }
    }
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn water_tile(&mut self, x: i32, z: i32) -> Result<Option<WaterTile>, WorldError> {
        Reader::new(self, BTreeMap::new()).describe(x, z)
    }

    pub fn water_render_tiles(
        &mut self,
        cx: i32,
        cz: i32,
    ) -> Result<Vec<(i32, i32, WaterTile)>, WorldError> {
        let bounds = self.bounds();
        if !bounds.contains_chunk(cx, cz) {
            return Err(WorldError::OutsideWorld(cx, cz));
        }
        let halo = i64::from(water::RENDER_HALO_TILES);
        let start_x = i64::from(cx) * i64::from(SIDE);
        let start_z = i64::from(cz) * i64::from(SIDE);
        let min_x = (start_x - halo).max(i64::from(bounds.min_x));
        let min_z = (start_z - halo).max(i64::from(bounds.min_z));
        let max_x = (start_x + i64::from(SIDE) - 1 + halo).min(i64::from(bounds.max_x));
        let max_z = (start_z + i64::from(SIDE) - 1 + halo).min(i64::from(bounds.max_z));
        let mut reader = Reader::new(self, BTreeMap::new());
        let mut tiles = Vec::new();
        for z in min_z..=max_z {
            for x in min_x..=max_x {
                let (x, z) = (x as i32, z as i32);
                if let Some(tile) = reader.describe(x, z)? {
                    tiles.push((x, z, tile));
                }
            }
        }
        Ok(tiles)
    }

    pub fn paint_water(
        &mut self,
        tiles: &[(i32, i32)],
        add: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        for &(x, z) in tiles {
            self.require_editable_tile(x, z)?;
        }
        if add {
            for &(x, z) in tiles {
                if self.bounds().contains_tile(x, z)
                    && self
                        .building_at(x, z)?
                        .is_some_and(|placed| !self.is_filler(&placed))
                {
                    return Err(WorldError::Building(BuildingErrorCode::FootprintOccupied));
                }
            }
        }
        let mut reader = Reader::new(self, BTreeMap::new());
        let mut originals = BTreeMap::new();
        for &(x, z) in tiles {
            if !reader.contains(x, z) {
                return Err(WorldError::OutsideWorld(chunk_of(x, z).0, chunk_of(x, z).1));
            }
            let key = chunk_of(x, z);
            if let std::collections::btree_map::Entry::Vacant(entry) = originals.entry(key) {
                entry.insert(reader.chunk(x, z)?.clone());
            }
            let index = index_of(x, z);
            let data = reader.chunks.get_mut(&key).expect("loaded chunk");
            let bit = 1 << (index % u8::BITS as usize);
            if add {
                data.water_mask[index / u8::BITS as usize] |= bit;
                let section = decode_zones_section(&data.zones)
                    .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                if let ZoneSection::V1(mut zones) = section {
                    let zone_index =
                        z.rem_euclid(SIDE) as usize * CHUNK_SIDE + x.rem_euclid(SIDE) as usize;
                    zones[zone_index] = 0;
                    data.zones = encode_zones_section(&ZoneSection::V1(zones))
                        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                }
            } else {
                data.water_mask[index / u8::BITS as usize] &= !bit;
            }
        }
        let mut edits = Vec::new();
        let mut zoned = Vec::new();
        for (key, before) in originals {
            let after = &reader.chunks[&key];
            if before.zones != after.zones {
                zoned.push(key);
            }
            if before != *after {
                edits.push(ChunkEdit {
                    cx: key.0,
                    cz: key.1,
                    before: encode_chunk(&before)
                        .map_err(|e| WorldError::InvalidChunk(e.to_string()))?,
                    after: encode_chunk(after)
                        .map_err(|e| WorldError::InvalidChunk(e.to_string()))?,
                });
            }
        }
        drop(reader);
        self.validate_edit_chunks(&edits)?;
        let changed = prepare_changes(self, &edits, true)?;
        for edit in &edits {
            let resident = self.is_resident(edit.cx, edit.cz);
            self.put(edit.cx, edit.cz, edit.after.clone())?;
            if !resident {
                self.release(edit.cx, edit.cz);
            }
        }
        self.zone_changes.extend(zoned);
        if !edits.is_empty() {
            self.push_history(edits);
        }
        Ok(changed)
    }
}

/// Validate the complete post-edit visual neighbourhood before changing world state.
pub(crate) fn prepare_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    edits: &[ChunkEdit],
    after: bool,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let mut overlay = BTreeMap::new();
    let mut affected = BTreeSet::new();
    let bounds = world.bounds();
    for edit in edits {
        let before =
            decode_chunk(&edit.before).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let next =
            decode_chunk(&edit.after).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        TerrainChunk::from_chunk_data(if after { next.clone() } else { before.clone() })
            .map_err(|e| WorldError::InvalidChunk(format!("{e:?}")))?;
        for index in 0..TILE_COUNT {
            let mask_changed = has_water(&before, index) != has_water(&next, index);
            let start = index * CORNERS;
            let terrain_changed = before.heights[start..start + CORNERS]
                != next.heights[start..start + CORNERS]
                || before.edges[index] != next.edges[index];
            let surface_changed = before.surface[index] != next.surface[index];
            if !mask_changed && !terrain_changed && !surface_changed {
                continue;
            }
            let x = i64::from(edit.cx) * i64::from(SIDE) + (index % CHUNK_SIDE) as i64;
            let z = i64::from(edit.cz) * i64::from(SIDE) + (index / CHUNK_SIDE) as i64;
            let radius = if mask_changed {
                water::DEPTH_SEARCH_RADIUS_TILES
            } else {
                1
            };
            for dz in -radius..=radius {
                for dx in -radius..=radius {
                    if dx.abs() + dz.abs() > radius
                        && !(surface_changed && dx.abs() == 1 && dz.abs() == 1)
                    {
                        continue;
                    }
                    let (Ok(tx), Ok(tz)) = (
                        i32::try_from(x + i64::from(dx)),
                        i32::try_from(z + i64::from(dz)),
                    ) else {
                        continue;
                    };
                    if bounds.contains_tile(tx, tz) {
                        affected.insert((tx, tz));
                    }
                }
            }
        }
        overlay.insert((edit.cx, edit.cz), if after { next } else { before });
    }
    let mut reader = Reader::new(world, overlay);
    for &(x, z) in &affected {
        reader.describe(x, z)?;
    }
    Ok(affected
        .into_iter()
        .map(|(x, z)| chunk_of(x, z))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terrain_edit::{TerrainEditOperation, TileArea};
    use crate::world::{FlatSource, WorldBounds};
    use std::cell::Cell;
    use std::rc::Rc;

    const BOUNDS: WorldBounds = WorldBounds {
        min_x: -32,
        min_z: -32,
        max_x: 31,
        max_z: 31,
    };

    fn flat() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(BOUNDS, FlatSource::new().unwrap()).unwrap()
    }

    fn set_tile<S: ChunkSource>(
        world: &mut ChunkWorld<S>,
        x: i32,
        z: i32,
        corners: [i16; 4],
        wet: bool,
    ) {
        let (cx, cz) = chunk_of(x, z);
        let mut data = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
        let index = index_of(x, z);
        data.heights[index * CORNERS..index * CORNERS + CORNERS].copy_from_slice(&corners);
        let bit = 1 << (index % u8::BITS as usize);
        if wet {
            data.water_mask[index / u8::BITS as usize] |= bit;
        } else {
            data.water_mask[index / u8::BITS as usize] &= !bit;
        }
        world.put(cx, cz, encode_chunk(&data).unwrap()).unwrap();
    }

    #[test]
    fn render_batch_uses_real_halo_and_matches_individual_water_tiles() {
        let bounds = WorldBounds {
            min_x: -16,
            min_z: -16,
            max_x: 31,
            max_z: 31,
        };
        let mut source = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        set_tile(&mut source, 15, 0, [2; 4], true);
        set_tile(&mut source, 16, 0, [0; 4], true);
        let mut snapshot = ChunkWorld::new(bounds, crate::MissingRenderChunk).unwrap();
        snapshot
            .put(0, 0, source.get(0, 0).unwrap().to_vec())
            .unwrap();
        assert!(matches!(
            snapshot.water_render_tiles(0, 0),
            Err(WorldError::Source(_))
        ));
        for cz in -1..=1 {
            for cx in -1..=1 {
                snapshot
                    .put(cx, cz, source.get(cx, cz).unwrap().to_vec())
                    .unwrap();
            }
        }
        let batch = snapshot.water_render_tiles(0, 0).unwrap();
        assert_eq!(batch.len(), 2);
        for (x, z, tile) in batch {
            assert_eq!(source.water_tile(x, z).unwrap(), Some(tile));
        }
        snapshot.modified.remove(&(1, 0));
        snapshot.resident.remove(&(1, 0));
        assert!(matches!(
            snapshot.water_render_tiles(0, 0),
            Err(WorldError::Source(_))
        ));
    }

    #[test]
    fn golden_depths_flat_slopes_and_saddle() {
        let mut world = flat();
        let tiles: Vec<_> = (-5..=5)
            .flat_map(|z| (-5..=5).map(move |x| (x, z)))
            .collect();
        world.paint_water(&tiles, true).unwrap();
        for (x, depth) in [(5, 1), (4, 2), (3, 2), (2, 3), (0, 3)] {
            assert_eq!(world.water_tile(x, 0).unwrap().unwrap().depth, depth);
        }
        let cases = [
            ([0, 0, 0, 0], WaterSurface::Flat, (0, 0)),
            ([1, 0, 0, 1], WaterSurface::Slope, (1, 0)),
            ([0, 1, 1, 0], WaterSurface::Slope, (-1, 0)),
            ([0, 0, 1, 1], WaterSurface::Slope, (0, 1)),
            ([1, 1, 0, 0], WaterSurface::Slope, (0, -1)),
            ([1, 0, 1, 0], WaterSurface::Slope, (0, 0)),
            ([1, 0, 0, 0], WaterSurface::Slope, (1, -1)),
        ];
        for (corners, surface, flow) in cases {
            set_tile(&mut world, 0, 0, corners, true);
            let tile = world.water_tile(0, 0).unwrap().unwrap();
            assert_eq!(
                (tile.corners, tile.surface, tile.flow),
                (corners, surface, flow)
            );
        }
    }

    #[test]
    fn golden_three_drops_crossing_edges_and_chunk_seams() {
        let mut world = flat();
        for (x, level) in [(14, 5), (15, 4), (16, 2), (17, 0)] {
            set_tile(&mut world, x, 0, [level; 4], true);
        }
        let first = world.water_tile(14, 0).unwrap().unwrap().drops;
        let second = world.water_tile(15, 0).unwrap().unwrap().drops;
        let third = world.water_tile(16, 0).unwrap().unwrap().drops;
        assert_eq!(first[0].segments[0].kind, DropKind::Rapid);
        assert_eq!(second[0].neighbor, (16, 0));
        assert_eq!(second[0].segments[0].kind, DropKind::Waterfall);
        assert_eq!(third[0].segments[0].kind, DropKind::Waterfall);
        assert!(world.water_tile(17, 0).unwrap().unwrap().drops.is_empty());

        set_tile(&mut world, 15, 2, [0, 1, 0, 0], true);
        set_tile(&mut world, 16, 2, [0, 0, 0, 1], true);
        let edge = &world.water_tile(15, 2).unwrap().unwrap().drops[0];
        assert_eq!(edge.segments.len(), 2);
        assert_eq!(
            edge.segments[0].end,
            EdgePosition {
                numerator: 1,
                denominator: 2
            }
        );
        assert_eq!(edge.segments[1].start, edge.segments[0].end);
        assert!(edge.segments[0].own_is_higher);
        assert!(!edge.segments[1].own_is_higher);
    }

    #[test]
    fn paint_undo_redo_and_terrain_preserve_opaque_data_and_notify_neighbors() {
        let mut world = flat();
        let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        data.bed_overrides = vec![0, 255, 7, 42];
        world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();
        let changed = world.paint_water(&[(15, 0)], true).unwrap();
        assert!(changed.contains(&(1, 0)));
        assert!(changed.contains(&(0, -1)));
        let after = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert_eq!(after.heights, data.heights);
        assert_eq!(after.bed_overrides, data.bed_overrides);
        assert!(world.water_tile(15, 0).unwrap().is_some());
        world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(15, 0), 2, true)
            .unwrap();
        assert_eq!(world.water_tile(15, 0).unwrap().unwrap().corners, [2; 4]);
        assert!(world.undo().unwrap().contains(&(1, 0)));
        assert_eq!(world.water_tile(15, 0).unwrap().unwrap().corners, [0; 4]);
        assert!(world.undo().unwrap().contains(&(1, 0)));
        assert!(world.water_tile(15, 0).unwrap().is_none());
        world.redo().unwrap();
        world.redo().unwrap();
        assert_eq!(world.water_tile(15, 0).unwrap().unwrap().corners, [2; 4]);
        world.paint_water(&[(15, 0)], false).unwrap();
        assert!(world.water_tile(15, 0).unwrap().is_none());
        world.undo().unwrap();
        assert!(world.water_tile(15, 0).unwrap().is_some());
        assert_eq!(
            decode_chunk(world.get(0, 0).unwrap())
                .unwrap()
                .bed_overrides,
            data.bed_overrides
        );
    }

    #[test]
    fn map_boundary_is_not_a_shore_and_water_does_not_create_walls() {
        let bounds = WorldBounds {
            min_x: 0,
            min_z: 0,
            max_x: 0,
            max_z: 0,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        world.paint_water(&[(0, 0)], true).unwrap();
        assert_eq!(world.water_tile(0, 0).unwrap().unwrap().depth, 3);
        assert_eq!(
            decode_chunk(world.get(0, 0).unwrap()).unwrap().edges[index_of(0, 0)],
            0
        );
    }

    #[test]
    fn painting_water_next_to_existing_wall_notifies_both_sides_without_changing_it() {
        let mut world = flat();
        world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(15, 0), 2, true)
            .unwrap();
        let before = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let changed = world.paint_water(&[(16, 0)], true).unwrap();
        assert!(changed.contains(&(0, 0)));
        assert!(changed.contains(&(1, 0)));
        let after = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert_eq!(after.edges, before.edges);
        assert_ne!(after.edges[index_of(15, 0)], 0);
    }

    #[test]
    fn one_tile_water_edit_scenario_for_device_benchmark() {
        let mut world = flat();
        let tiles: Vec<_> = (-5..=5)
            .flat_map(|z| (10..=20).map(move |x| (x, z)))
            .collect();
        world.paint_water(&tiles, true).unwrap();
        assert_eq!(world.water_tile(15, 0).unwrap().unwrap().depth, 3);
        let changed = world.paint_water(&[(16, 0)], false).unwrap();
        assert!(changed.contains(&(0, 0)) && changed.contains(&(1, 0)));
        assert_eq!(world.water_tile(15, 0).unwrap().unwrap().depth, 1);
        assert!(world.water_tile(16, 0).unwrap().is_none());
    }

    #[test]
    fn order_of_loading_does_not_change_results() {
        let mut a = flat();
        let mut b = flat();
        for key in [(0, 0), (1, 0), (0, -1)] {
            a.get(key.0, key.1).unwrap();
        }
        for key in [(0, -1), (1, 0), (0, 0)] {
            b.get(key.0, key.1).unwrap();
        }
        let tiles = [(15, 0), (16, 0), (15, -1)];
        assert_eq!(
            a.paint_water(&tiles, true).unwrap(),
            b.paint_water(&tiles, true).unwrap()
        );
        a.release(1, 0);
        b.release(0, 0);
        for (x, z) in tiles {
            assert_eq!(a.water_tile(x, z).unwrap(), b.water_tile(x, z).unwrap());
        }
    }

    #[test]
    fn source_failure_does_not_commit_or_consume_history() {
        struct Source {
            fail: Rc<Cell<bool>>,
            flat: FlatSource,
        }
        impl ChunkSource for Source {
            fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
                if self.fail.get() && (cx, cz) == (1, 0) {
                    return Err(WorldError::Source("missing".into()));
                }
                self.flat.load(cx, cz)
            }
        }
        let fail = Rc::new(Cell::new(false));
        let source = Source {
            fail: fail.clone(),
            flat: FlatSource::new().unwrap(),
        };
        let mut world = ChunkWorld::new(BOUNDS, source).unwrap();
        world.paint_water(&[(15, 0)], true).unwrap();
        fail.set(true);
        let before = world.get(0, 0).unwrap().to_vec();
        assert!(matches!(
            world.paint_water(&[(15, 0)], false),
            Err(WorldError::Source(_))
        ));
        assert!(matches!(world.undo(), Err(WorldError::Source(_))));
        assert_eq!(world.get(0, 0).unwrap(), before);
        fail.set(false);
        world.undo().unwrap();
        assert!(world.water_tile(15, 0).unwrap().is_none());
    }
}
