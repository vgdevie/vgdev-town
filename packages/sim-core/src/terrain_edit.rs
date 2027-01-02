use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use world_format::{decode_chunk, encode_chunk, ChunkData, CHUNK_SIDE, TILE_COUNT};

use crate::constants::terrain as terrain_constants;
use crate::terrain::TerrainChunk;
use crate::water::prepare_changes;
use crate::world::{ChunkSource, ChunkWorld, EditRejection, WorldError};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerrainEditOperation {
    Raise,
    Lower,
    Flatten,
    Smooth,
}

/// Inclusive rectangle of global tile coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TileArea {
    pub min_x: i32,
    pub min_z: i32,
    pub max_x: i32,
    pub max_z: i32,
}

impl TileArea {
    pub fn tile(x: i32, z: i32) -> Self {
        Self {
            min_x: x,
            min_z: z,
            max_x: x,
            max_z: z,
        }
    }

    fn contains(self, x: i32, z: i32) -> bool {
        x >= self.min_x && x <= self.max_x && z >= self.min_z && z <= self.max_z
    }

    fn tiles(self) -> impl Iterator<Item = (i32, i32)> {
        (self.min_z..=self.max_z).flat_map(move |z| (self.min_x..=self.max_x).map(move |x| (x, z)))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChunkEdit {
    pub cx: i32,
    pub cz: i32,
    pub before: Vec<u8>,
    pub after: Vec<u8>,
}

/// Tile corner: global tile X, global tile Z, corner index (NW, NE, SE, SW).
type Node = (i32, i32, usize);

const NW: usize = 0;
const NE: usize = 1;
const SE: usize = 2;
const SW: usize = 3;
const NORTH: usize = 0;
const EAST: usize = 1;
const SOUTH: usize = 2;
const WEST: usize = 3;
const EDGE_OFFSETS: [(i32, i32); 4] = [(0, 1), (1, 0), (0, -1), (-1, 0)];
/// For every corner: the edges it lies on and the matching corner of the tile across that edge.
const CORNER_LINKS: [[(usize, usize); 2]; 4] = [
    [(WEST, NE), (NORTH, SW)],
    [(EAST, NW), (NORTH, SE)],
    [(EAST, SW), (SOUTH, NE)],
    [(WEST, SE), (SOUTH, NW)],
];
/// Corners along every edge; `own[i]` meets `other[i]` of the neighbouring tile.
const EDGE_CORNERS: [([usize; 2], [usize; 2]); 4] = [
    ([NW, NE], [SW, SE]),
    ([NE, SE], [NW, SW]),
    ([SE, SW], [NE, NW]),
    ([SW, NW], [SE, NE]),
];
const SIDE: i32 = CHUNK_SIDE as i32;
const CORNERS: usize = terrain_constants::CORNERS_PER_TILE as usize;
const MAX_STEP: i32 = terrain_constants::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS;

fn chunk_of(x: i32, z: i32) -> (i32, i32) {
    (x.div_euclid(SIDE), z.div_euclid(SIDE))
}

fn tile_index(x: i32, z: i32) -> usize {
    (z.rem_euclid(SIDE) * SIDE + x.rem_euclid(SIDE)) as usize
}

fn edge_kind(flags: u8, direction: usize) -> u8 {
    let bits = terrain_constants::EDGE_BITS_PER_SIDE as usize;
    (flags >> (direction * bits)) & ((1 << bits) - 1)
}

fn with_edge_kind(flags: u8, direction: usize, kind: u8) -> u8 {
    let bits = terrain_constants::EDGE_BITS_PER_SIDE as usize;
    let mask = ((1u8 << bits) - 1) << (direction * bits);
    (flags & !mask) | (kind << (direction * bits))
}

fn kind_for_difference(difference: i32) -> u8 {
    if difference == 0 {
        terrain_constants::EDGE_NONE as u8
    } else if difference >= terrain_constants::NATURAL_CLIFF_MIN_STEPS {
        terrain_constants::EDGE_CLIFF as u8
    } else {
        terrain_constants::EDGE_RETAINING_WALL as u8
    }
}

fn neighbor(x: i32, z: i32, direction: usize) -> Option<(i32, i32)> {
    let (dx, dz) = EDGE_OFFSETS[direction];
    Some((x.checked_add(dx)?, z.checked_add(dz)?))
}

fn corner_vertex(x: i32, z: i32, corner: usize) -> (i32, i32) {
    match corner {
        NW => (x, z + 1),
        NE => (x + 1, z + 1),
        SE => (x + 1, z),
        _ => (x, z),
    }
}

/// Working copy of the chunks touched by one edit; chunks are loaded on demand.
struct Patch<'w, S: ChunkSource> {
    world: &'w mut ChunkWorld<S>,
    chunks: BTreeMap<(i32, i32), ChunkData>,
    original: BTreeMap<(i32, i32), (ChunkData, Vec<u8>)>,
    loaded: Vec<(i32, i32)>,
}

impl<S: ChunkSource> Patch<'_, S> {
    fn contains(&self, x: i32, z: i32) -> bool {
        self.world.bounds().contains_tile(x, z)
    }

    fn chunk(&mut self, x: i32, z: i32) -> Result<&mut ChunkData, WorldError> {
        let key = chunk_of(x, z);
        if let std::collections::btree_map::Entry::Vacant(entry) = self.chunks.entry(key) {
            let was_resident = self.world.is_resident(key.0, key.1);
            let encoded = self.world.get(key.0, key.1)?.to_vec();
            if !was_resident {
                self.loaded.push(key);
            }
            let data =
                decode_chunk(&encoded).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
            self.original.insert(key, (data.clone(), encoded));
            entry.insert(data);
        }
        Ok(self.chunks.get_mut(&key).expect("chunk was just loaded"))
    }

    fn height(&mut self, (x, z, corner): Node) -> Result<i32, WorldError> {
        let index = tile_index(x, z) * CORNERS + corner;
        Ok(i32::from(self.chunk(x, z)?.heights[index]))
    }

    fn set_height(&mut self, (x, z, corner): Node, value: i32) -> Result<(), WorldError> {
        let value = i16::try_from(value)
            .map_err(|_| WorldError::EditRejected(EditRejection::TerrainHeightOutOfRange))?;
        let index = tile_index(x, z) * CORNERS + corner;
        self.chunk(x, z)?.heights[index] = value;
        Ok(())
    }

    fn edges(&mut self, x: i32, z: i32) -> Result<u8, WorldError> {
        let index = tile_index(x, z);
        Ok(self.chunk(x, z)?.edges[index])
    }

    fn set_edge(&mut self, x: i32, z: i32, direction: usize, kind: u8) -> Result<(), WorldError> {
        let index = tile_index(x, z);
        let chunk = self.chunk(x, z)?;
        chunk.edges[index] = with_edge_kind(chunk.edges[index], direction, kind);
        Ok(())
    }

    /// Neighbouring tile across an edge if the shared corners must match.
    fn linked(
        &mut self,
        x: i32,
        z: i32,
        direction: usize,
        unflagged: Option<TileArea>,
    ) -> Result<Option<(i32, i32)>, WorldError> {
        let Some((nx, nz)) = neighbor(x, z, direction) else {
            return Ok(None);
        };
        if !self.contains(nx, nz) {
            return Ok(None);
        }
        if unflagged.is_some_and(|area| area.contains(x, z) || area.contains(nx, nz)) {
            return Ok(Some((nx, nz)));
        }
        let own = edge_kind(self.edges(x, z)?, direction);
        let other = edge_kind(self.edges(nx, nz)?, (direction + 2) % 4);
        Ok((own == 0 && other == 0).then_some((nx, nz)))
    }

    fn links(
        &mut self,
        (x, z, corner): Node,
        unflagged: Option<TileArea>,
    ) -> Result<Vec<(Node, i32)>, WorldError> {
        let mut result: Vec<(Node, i32)> = (0..CORNERS)
            .filter(|&other| other != corner)
            .map(|other| ((x, z, other), MAX_STEP))
            .collect();
        for (direction, other) in CORNER_LINKS[corner] {
            if let Some((nx, nz)) = self.linked(x, z, direction, unflagged)? {
                result.push(((nx, nz, other), 0));
            }
        }
        Ok(result)
    }

    /// Bound imposed by the fixed sources (`max(t - d)` upward, `min(t + d)` downward),
    /// computed only where it actually moves the current terrain.
    fn relax(
        &mut self,
        sources: &BTreeMap<Node, i32>,
        upward: bool,
        unflagged: Option<TileArea>,
    ) -> Result<BTreeMap<Node, i32>, WorldError> {
        let key = |value: i32| if upward { value } else { -value };
        let mut best = BTreeMap::new();
        let mut heap: BinaryHeap<(i32, Reverse<Node>)> = sources
            .iter()
            .map(|(&node, &value)| (key(value), Reverse(node)))
            .collect();
        while let Some((ordered, Reverse(node))) = heap.pop() {
            let value = key(ordered);
            if sources.get(&node).or(best.get(&node)) != Some(&value) {
                continue;
            }
            for (next, weight) in self.links(node, unflagged)? {
                if sources.contains_key(&next) {
                    continue;
                }
                let candidate = if upward {
                    value - weight
                } else {
                    value + weight
                };
                let current = self.height(next)?;
                let improves = |other: i32| {
                    if upward {
                        candidate > other
                    } else {
                        candidate < other
                    }
                };
                if !improves(current) || best.get(&next).is_some_and(|&b| !improves(b)) {
                    continue;
                }
                best.insert(next, candidate);
                heap.push((key(candidate), Reverse(next)));
            }
        }
        Ok(best)
    }

    fn smoothed_sources(&mut self, area: TileArea) -> Result<BTreeMap<Node, i32>, WorldError> {
        let width = (area.max_x - area.min_x + 2) as usize;
        let depth = (area.max_z - area.min_z + 2) as usize;
        let mut vertex = |vx: i32, vz: i32| -> Result<(i32, i32), WorldError> {
            let mut sum = 0;
            let mut count = 0;
            for (x, z, corner) in [
                (vx - 1, vz - 1, NE),
                (vx, vz - 1, NW),
                (vx - 1, vz, SE),
                (vx, vz, SW),
            ] {
                if self.contains(x, z) {
                    sum += self.height((x, z, corner))?;
                    count += 1;
                }
            }
            Ok((sum, count))
        };
        let mut levels = vec![0i32; width * depth];
        for row in 0..depth {
            for column in 0..width {
                let vx = area.min_x + column as i32;
                let vz = area.min_z + row as i32;
                let (mut sum, mut count) = (0, 0);
                for dz in -1..=1 {
                    for dx in -1..=1 {
                        let (s, c) = vertex(vx + dx, vz + dz)?;
                        sum += s;
                        count += c;
                    }
                }
                levels[row * width + column] = (2 * sum + count).div_euclid(2 * count);
            }
        }
        // Largest field not above the averages that keeps every tile within one step.
        let mut changed = true;
        while changed {
            changed = false;
            for index in 0..levels.len() {
                let (row, column) = ((index / width) as i32, (index % width) as i32);
                for dz in -1..=1 {
                    for dx in -1..=1 {
                        let (r, c) = (row + dz, column + dx);
                        if r < 0 || c < 0 || r >= depth as i32 || c >= width as i32 {
                            continue;
                        }
                        let limit = levels[r as usize * width + c as usize] + MAX_STEP;
                        if levels[index] > limit {
                            levels[index] = limit;
                            changed = true;
                        }
                    }
                }
            }
        }
        let mut sources = BTreeMap::new();
        for (x, z) in area.tiles() {
            for corner in 0..CORNERS {
                let (vx, vz) = corner_vertex(x, z, corner);
                let index = (vz - area.min_z) as usize * width + (vx - area.min_x) as usize;
                sources.insert((x, z, corner), levels[index]);
            }
        }
        Ok(sources)
    }

    fn apply(
        &mut self,
        operation: TerrainEditOperation,
        area: TileArea,
        amount: i16,
        sharp: bool,
    ) -> Result<Vec<ChunkEdit>, WorldError> {
        let mut sources = BTreeMap::new();
        match operation {
            TerrainEditOperation::Raise | TerrainEditOperation::Lower => {
                let delta = if operation == TerrainEditOperation::Raise {
                    i32::from(amount)
                } else {
                    -i32::from(amount)
                };
                for (x, z) in area.tiles() {
                    for corner in 0..CORNERS {
                        let node = (x, z, corner);
                        sources.insert(node, self.height(node)? + delta);
                    }
                }
            }
            TerrainEditOperation::Flatten => {
                let mut target = i32::MAX;
                for corner in 0..CORNERS {
                    target = target.min(self.height((area.min_x, area.min_z, corner))?);
                }
                for (x, z) in area.tiles() {
                    for corner in 0..CORNERS {
                        sources.insert((x, z, corner), target);
                    }
                }
            }
            TerrainEditOperation::Smooth => sources = self.smoothed_sources(area)?,
        }

        let smoothing = operation == TerrainEditOperation::Smooth;
        let unflagged = smoothing.then_some(area);
        self.apply_sources(&sources, unflagged, !sharp || smoothing, None)?;
        self.edits()
    }

    fn apply_sources(
        &mut self,
        sources: &BTreeMap<Node, i32>,
        unflagged: Option<TileArea>,
        relax: bool,
        wall_boundary: Option<&BTreeSet<(i32, i32)>>,
    ) -> Result<(), WorldError> {
        if let Some(tiles) = wall_boundary {
            for &(x, z) in tiles {
                for (direction, &(dx, dz)) in EDGE_OFFSETS.iter().enumerate() {
                    let (Some(nx), Some(nz)) = (x.checked_add(dx), z.checked_add(dz)) else {
                        continue;
                    };
                    if tiles.contains(&(nx, nz)) || !self.contains(nx, nz) {
                        continue;
                    }
                    if edge_kind(self.edges(x, z)?, direction) != terrain_constants::EDGE_NONE as u8
                        || edge_kind(self.edges(nx, nz)?, (direction + 2) % EDGE_OFFSETS.len())
                            != terrain_constants::EDGE_NONE as u8
                    {
                        continue;
                    }
                    self.set_edge(
                        x,
                        z,
                        direction,
                        terrain_constants::EDGE_RETAINING_WALL as u8,
                    )?;
                    self.set_edge(
                        nx,
                        nz,
                        (direction + 2) % EDGE_OFFSETS.len(),
                        terrain_constants::EDGE_RETAINING_WALL as u8,
                    )?;
                }
            }
        }
        let mut updates = sources.clone();
        if relax {
            let raised = self.relax(sources, true, unflagged)?;
            let lowered = self.relax(sources, false, unflagged)?;
            updates.extend(raised);
            for (node, value) in lowered {
                updates
                    .entry(node)
                    .and_modify(|current| *current = (*current).min(value))
                    .or_insert(value);
            }
        }

        let mut changed_tiles = wall_boundary.cloned().unwrap_or_default();
        for (&node, &value) in &updates {
            if self.height(node)? != value {
                self.set_height(node, value)?;
                changed_tiles.insert((node.0, node.1));
            }
        }
        for &(x, z) in &changed_tiles {
            for (direction, &(own, other)) in EDGE_CORNERS.iter().enumerate() {
                let Some((nx, nz)) = neighbor(x, z, direction) else {
                    continue;
                };
                if !self.contains(nx, nz) {
                    continue;
                }
                let mut difference = 0;
                for (a, b) in own.into_iter().zip(other) {
                    difference =
                        difference.max((self.height((x, z, a))? - self.height((nx, nz, b))?).abs());
                }
                let kind = kind_for_difference(difference);
                self.set_edge(x, z, direction, kind)?;
                self.set_edge(nx, nz, (direction + 2) % 4, kind)?;
            }
        }
        Ok(())
    }

    fn terrain_changes(&self) -> Result<Vec<serde_json::Value>, WorldError> {
        let mut changes = Vec::new();
        for (&(cx, cz), data) in &self.chunks {
            let (original, _) = &self.original[&(cx, cz)];
            for index in 0..TILE_COUNT {
                let start = index * CORNERS;
                let before: [i16; CORNERS] = original.heights[start..start + CORNERS]
                    .try_into()
                    .expect("tile heights have four corners");
                let after: [i16; CORNERS] = data.heights[start..start + CORNERS]
                    .try_into()
                    .expect("tile heights have four corners");
                if before == after {
                    continue;
                }
                let x = i64::from(cx) * i64::from(SIDE) + (index % CHUNK_SIDE) as i64;
                let z = i64::from(cz) * i64::from(SIDE) + (index / CHUNK_SIDE) as i64;
                let (Ok(x), Ok(z)) = (i32::try_from(x), i32::try_from(z)) else {
                    return Err(WorldError::InvalidEdit(
                        "terrain tile is outside int32".into(),
                    ));
                };
                changes.push(serde_json::json!({
                    "tile": [x, z],
                    "before": before,
                    "after": after,
                }));
            }
        }
        Ok(changes)
    }

    fn edits(&self) -> Result<Vec<ChunkEdit>, WorldError> {
        let mut edits = Vec::new();
        for (&(cx, cz), data) in &self.chunks {
            let (original, before) = &self.original[&(cx, cz)];
            if data == original {
                continue;
            }
            TerrainChunk::from_chunk_data(data.clone())
                .map_err(|error| WorldError::InvalidEdit(format!("{error:?}")))?;
            let after = encode_chunk(data).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
            edits.push(ChunkEdit {
                cx,
                cz,
                before: before.clone(),
                after,
            });
        }
        Ok(edits)
    }
}

pub(crate) fn plan_road_height_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    targets: &[((i32, i32), [i16; CORNERS])],
) -> Result<(Vec<ChunkEdit>, Vec<serde_json::Value>), WorldError> {
    let bounds = world.bounds();
    let mut sources = BTreeMap::new();
    for &((x, z), corners) in targets {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::OutsideWorld(x, z));
        }
        for (corner, height) in corners.into_iter().enumerate() {
            sources.insert((x, z, corner), i32::from(height));
        }
    }

    let mut patch = Patch {
        world,
        chunks: BTreeMap::new(),
        original: BTreeMap::new(),
        loaded: Vec::new(),
    };
    let target_tiles = targets
        .iter()
        .map(|&((x, z), _)| (x, z))
        .collect::<BTreeSet<_>>();
    let result = patch
        .apply_sources(&sources, None, true, Some(&target_tiles))
        .and_then(|()| {
            let changes = patch.terrain_changes()?;
            let edits = patch.edits()?;
            Ok((edits, changes))
        });
    let loaded = std::mem::take(&mut patch.loaded);
    for (cx, cz) in loaded {
        patch.world.release(cx, cz);
    }
    result
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn paint_surface(
        &mut self,
        area: TileArea,
        surface: u8,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let max = *terrain_constants::BRUSH_SIZES_TILES.last().unwrap() as u32;
        if surface > terrain_constants::SURFACE_TILE as u8
            || area.min_x > area.max_x
            || area.min_z > area.max_z
            || area.max_x.abs_diff(area.min_x) >= max
            || area.max_z.abs_diff(area.min_z) >= max
        {
            return Err(WorldError::InvalidEdit("invalid surface brush".into()));
        }
        let tiles: Vec<_> = area.tiles().collect();
        let side = CHUNK_SIDE as i32;
        let mut chunks = BTreeMap::new();
        for &(x, z) in &tiles {
            self.require_editable_tile(x, z)?;
            if !self.bounds().contains_tile(x, z) {
                return Err(WorldError::OutsideWorld(x, z));
            }
            chunks
                .entry((x.div_euclid(side), z.div_euclid(side)))
                .or_insert_with(Vec::new)
                .push((x, z));
        }
        let roads = self.road_covered_tiles(&tiles)?;
        let mut placements = BTreeMap::new();
        let mut edits = Vec::new();
        for ((cx, cz), group) in chunks {
            let (before, mut data) = self.load_chunk((cx, cz))?;
            let mask = self.building_occupancy_mask_with_cache(cx, cz, &mut placements, false)?;
            let mut dirty = false;
            for (x, z) in group {
                let i = (z.rem_euclid(side) * side + x.rem_euclid(side)) as usize;
                if !roads.contains(&(x, z))
                    && (mask[i / 8] | data.water_mask[i / 8]) & (1 << (i % 8)) == 0
                    && data.surface[i] != surface
                {
                    data.surface[i] = surface;
                    dirty = true;
                }
            }
            if dirty {
                let after =
                    encode_chunk(&data).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
                edits.push(ChunkEdit {
                    cx,
                    cz,
                    before,
                    after,
                });
            }
        }
        let changed = prepare_changes(self, &edits, true)?;
        for edit in &edits {
            self.put(edit.cx, edit.cz, edit.after.clone())?;
        }
        if !edits.is_empty() {
            self.push_history(edits);
        }
        Ok(changed)
    }

    /// Applies a terrain operation in global tile coordinates, loading neighbouring
    /// chunks on demand, and records it as one undo step. Returns the changed chunks.
    pub fn edit_terrain(
        &mut self,
        operation: TerrainEditOperation,
        area: TileArea,
        amount: i16,
        sharp: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let bounds = self.bounds();
        if area.min_x > area.max_x || area.min_z > area.max_z {
            return Err(WorldError::InvalidEdit(
                "terrain edit area has invalid bounds".into(),
            ));
        }
        for (x, z) in [(area.min_x, area.min_z), (area.max_x, area.max_z)] {
            self.require_editable_tile(x, z)?;
            if !bounds.contains_tile(x, z) {
                return Err(WorldError::OutsideWorld(x, z));
            }
        }
        let mut patch = Patch {
            world: self,
            chunks: BTreeMap::new(),
            original: BTreeMap::new(),
            loaded: Vec::new(),
        };
        let result = patch.apply(operation, area, amount, sharp);
        let loaded = std::mem::take(&mut patch.loaded);
        let committed = result.and_then(|edits| {
            self.validate_edit_chunks(&edits)?;
            let changed = prepare_changes(self, &edits, true)?;
            for edit in &edits {
                self.put(edit.cx, edit.cz, edit.after.clone())?;
            }
            Ok((edits, changed))
        });
        for (cx, cz) in loaded {
            self.release(cx, cz);
        }
        let (edits, changed) = committed?;
        if !edits.is_empty() {
            self.push_history(edits);
        }
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{FlatSource, WorldBounds};

    const BOUNDS: WorldBounds = WorldBounds {
        min_x: -32,
        min_z: -32,
        max_x: 31,
        max_z: 31,
    };

    fn world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(BOUNDS, FlatSource::new().unwrap()).unwrap()
    }

    #[test]
    fn out_of_range_height_is_rejected_without_changing_world_or_history() {
        let mut world = world();
        let original = world.get(0, 0).unwrap().to_vec();
        world
            .edit_terrain(
                TerrainEditOperation::Raise,
                TileArea::tile(5, 5),
                i16::MAX,
                true,
            )
            .unwrap();
        let edited = world.get(0, 0).unwrap().to_vec();
        assert_eq!(
            world.edit_terrain(TerrainEditOperation::Raise, TileArea::tile(5, 5), 1, true),
            Err(WorldError::EditRejected(
                EditRejection::TerrainHeightOutOfRange
            ))
        );
        assert_eq!(world.get(0, 0).unwrap(), edited);
        assert!(world.can_undo() && !world.can_redo());
        world.undo().unwrap();
        assert_eq!(world.get(0, 0).unwrap(), original);
        assert!(!world.can_undo() && world.can_redo());
    }

    #[test]
    fn paint_crosses_seams_skips_occupied_tiles_and_roundtrips() {
        let mut w = world();
        w.build_roads(&[(2, 2, 0), (3, 2, 0)]).unwrap();
        w.paint_water(&[(1, 2)], true).unwrap();
        w.place_building("core:building/test", (1, 1), (4, 2), 0)
            .unwrap();
        let before = w.get(0, 0).unwrap().to_vec();
        let tile = terrain_constants::SURFACE_TILE as u8;
        let area = TileArea {
            min_x: -1,
            min_z: 2,
            max_x: 5,
            max_z: 2,
        };
        assert_eq!(w.paint_surface(area, tile).unwrap(), vec![(-1, 0), (0, 0)]);
        let painted = data(&mut w, 0, 0);
        assert_eq!(
            &painted.surface[2 * CHUNK_SIDE..2 * CHUNK_SIDE + 6],
            &[tile, 0, 0, 0, 0, tile]
        );
        assert_eq!(data(&mut w, -1, 0).surface[3 * CHUNK_SIDE - 1], tile);
        assert!(w.paint_surface(area, tile).unwrap().is_empty());
        let saved = w.modified_chunks();
        let mut restored = world();
        for (cx, cz, bytes) in saved {
            restored.put(cx, cz, bytes).unwrap();
        }
        assert_eq!(data(&mut restored, 0, 0).surface, painted.surface);
        w.undo().unwrap();
        assert_eq!(w.get(0, 0).unwrap(), before);
        assert_eq!(data(&mut w, -1, 0).surface[3 * CHUNK_SIDE - 1], 0);
        w.redo().unwrap();
        assert_eq!(data(&mut w, 0, 0).surface, painted.surface);
    }
    #[test]
    fn paint_refreshes_diagonal_halo_but_not_distant_chunks() {
        let mut w = world();
        assert_eq!(
            w.paint_surface(TileArea::tile(0, 0), 1).unwrap(),
            vec![(-1, -1), (-1, 0), (0, -1), (0, 0)]
        );
        assert_eq!(
            w.paint_surface(TileArea::tile(4, 4), 2).unwrap(),
            vec![(0, 0)]
        );
    }

    fn data(world: &mut ChunkWorld<FlatSource>, cx: i32, cz: i32) -> ChunkData {
        decode_chunk(world.get(cx, cz).unwrap()).unwrap()
    }

    fn corners(world: &mut ChunkWorld<FlatSource>, x: i32, z: i32) -> [i16; 4] {
        let (cx, cz) = chunk_of(x, z);
        let start = tile_index(x, z) * CORNERS;
        data(world, cx, cz).heights[start..start + 4]
            .try_into()
            .unwrap()
    }

    fn edges(world: &mut ChunkWorld<FlatSource>, x: i32, z: i32) -> u8 {
        let (cx, cz) = chunk_of(x, z);
        data(world, cx, cz).edges[tile_index(x, z)]
    }

    /// Every shared corner matches unless the edge is flagged on both sides,
    /// and every flagged edge has a real height difference.
    fn assert_seamless(world: &mut ChunkWorld<FlatSource>) {
        let mut chunks = BTreeMap::new();
        for cz in -2..2 {
            for cx in -2..2 {
                chunks.insert((cx, cz), data(world, cx, cz));
            }
        }
        let height = |x: i32, z: i32, corner: usize| {
            i32::from(chunks[&chunk_of(x, z)].heights[tile_index(x, z) * CORNERS + corner])
        };
        let flags = |x: i32, z: i32| chunks[&chunk_of(x, z)].edges[tile_index(x, z)];
        for z in BOUNDS.min_z..=BOUNDS.max_z {
            for x in BOUNDS.min_x..=BOUNDS.max_x {
                for direction in [NORTH, EAST] {
                    let (nx, nz) = neighbor(x, z, direction).unwrap();
                    if !BOUNDS.contains_tile(nx, nz) {
                        continue;
                    }
                    let (own, other) = EDGE_CORNERS[direction];
                    let difference = own
                        .into_iter()
                        .zip(other)
                        .map(|(a, b)| (height(x, z, a) - height(nx, nz, b)).abs())
                        .max()
                        .unwrap();
                    let own_kind = edge_kind(flags(x, z), direction);
                    let other_kind = edge_kind(flags(nx, nz), (direction + 2) % 4);
                    assert_eq!(own_kind, other_kind, "edge flags differ at ({x}, {z})");
                    assert_eq!(
                        own_kind,
                        kind_for_difference(difference),
                        "edge at ({x}, {z}) direction {direction} with difference {difference}"
                    );
                }
            }
        }
    }

    #[test]
    fn raise_spreads_slope_across_chunk_borders() {
        let mut world = world();
        let changed = world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(0, 0), 1, false)
            .unwrap();
        assert!(
            world.resident.is_empty(),
            "edit must not keep chunks resident"
        );
        assert_eq!(changed, vec![(-1, -1), (-1, 0), (0, -1), (0, 0)]);
        assert_eq!(corners(&mut world, 0, 0), [1, 1, 1, 1]);
        assert_eq!(corners(&mut world, -1, 0), [0, 1, 1, 0]);
        assert_eq!(corners(&mut world, -1, -1), [0, 1, 0, 0]);
        assert_eq!(corners(&mut world, 1, 1), [0, 0, 0, 1]);
        assert_eq!(corners(&mut world, 2, 0), [0, 0, 0, 0]);
        assert_seamless(&mut world);
    }

    #[test]
    fn road_height_changes_keep_retaining_edges_symmetric_across_chunks() {
        let mut world = world();
        let before_left = world.get(0, 0).unwrap().to_vec();
        let before_right = world.get(1, 0).unwrap().to_vec();
        let (edits, changes) =
            plan_road_height_changes(&mut world, &[((15, 0), [1; CORNERS])]).unwrap();
        assert!(edits.iter().any(|edit| (edit.cx, edit.cz) == (0, 0)));
        assert!(edits.iter().any(|edit| (edit.cx, edit.cz) == (1, 0)));
        assert_eq!(changes.len(), 1);
        assert_eq!(world.get(0, 0).unwrap(), before_left);
        assert_eq!(world.get(1, 0).unwrap(), before_right);

        let left = decode_chunk(
            &edits
                .iter()
                .find(|edit| (edit.cx, edit.cz) == (0, 0))
                .unwrap()
                .after,
        )
        .unwrap();
        let right = decode_chunk(
            &edits
                .iter()
                .find(|edit| (edit.cx, edit.cz) == (1, 0))
                .unwrap()
                .after,
        )
        .unwrap();
        let left_flags = left.edges[tile_index(15, 0)];
        let right_flags = right.edges[tile_index(16, 0)];
        assert_eq!(
            edge_kind(left_flags, EAST),
            terrain_constants::EDGE_RETAINING_WALL as u8
        );
        assert_eq!(
            edge_kind(right_flags, WEST),
            terrain_constants::EDGE_RETAINING_WALL as u8
        );
        TerrainChunk::from_chunk_data(left).unwrap();
        TerrainChunk::from_chunk_data(right).unwrap();
    }

    #[test]
    fn large_raise_builds_a_pyramid_and_lower_restores_flat_ground() {
        let mut world = world();
        world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(5, 5), 3, false)
            .unwrap();
        assert_eq!(corners(&mut world, 5, 5), [3, 3, 3, 3]);
        assert_eq!(corners(&mut world, 6, 5), [3, 2, 2, 3]);
        assert_eq!(corners(&mut world, 7, 5), [2, 1, 1, 2]);
        assert_eq!(corners(&mut world, 8, 5), [1, 0, 0, 1]);
        assert_eq!(corners(&mut world, 9, 5), [0, 0, 0, 0]);
        assert_seamless(&mut world);
        world
            .edit_terrain(
                TerrainEditOperation::Lower,
                TileArea {
                    min_x: 0,
                    min_z: 0,
                    max_x: 10,
                    max_z: 10,
                },
                3,
                false,
            )
            .unwrap();
        world
            .edit_terrain(
                TerrainEditOperation::Flatten,
                TileArea {
                    min_x: 0,
                    min_z: 0,
                    max_x: 13,
                    max_z: 13,
                },
                0,
                false,
            )
            .unwrap();
        for (x, z) in [(5, 5), (0, 0), (13, 13)] {
            assert_eq!(corners(&mut world, x, z), [-3, -3, -3, -3]);
        }
        assert_seamless(&mut world);
    }

    #[test]
    fn sharp_edit_flags_edges_on_both_sides_without_touching_neighbours() {
        let mut world = world();
        world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(15, 0), 2, true)
            .unwrap();
        assert_eq!(corners(&mut world, 15, 0), [2, 2, 2, 2]);
        assert_eq!(corners(&mut world, 16, 0), [0, 0, 0, 0]);
        let cliff = terrain_constants::EDGE_CLIFF as u8;
        assert_eq!(edge_kind(edges(&mut world, 15, 0), EAST), cliff);
        assert_eq!(edge_kind(edges(&mut world, 16, 0), WEST), cliff);
        assert_eq!(edge_kind(edges(&mut world, 15, -1), NORTH), cliff);
        assert_eq!(edges(&mut world, 14, -1), 0);
        assert_eq!(edge_kind(edges(&mut world, 15, 0), SOUTH), cliff);
        assert_seamless(&mut world);

        world
            .edit_terrain(TerrainEditOperation::Lower, TileArea::tile(15, 0), 1, true)
            .unwrap();
        let wall = terrain_constants::EDGE_RETAINING_WALL as u8;
        assert_eq!(edge_kind(edges(&mut world, 16, 0), WEST), wall);
        world
            .edit_terrain(TerrainEditOperation::Lower, TileArea::tile(15, 0), 1, false)
            .unwrap();
        assert_eq!(edges(&mut world, 15, 0), 0);
        assert_eq!(edges(&mut world, 16, 0), 0);
        assert_seamless(&mut world);
    }

    #[test]
    fn non_sharp_edit_keeps_existing_cliffs_and_smooth_removes_them() {
        let mut world = world();
        world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(0, 0), 3, true)
            .unwrap();
        world
            .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(1, 0), 1, false)
            .unwrap();
        assert_eq!(corners(&mut world, 0, 0), [3, 3, 3, 3]);
        assert_eq!(corners(&mut world, 1, 0), [1, 1, 1, 1]);
        assert_seamless(&mut world);

        world
            .edit_terrain(
                TerrainEditOperation::Smooth,
                TileArea {
                    min_x: -1,
                    min_z: -1,
                    max_x: 1,
                    max_z: 1,
                },
                0,
                false,
            )
            .unwrap();
        for z in -2..=2 {
            for x in -2..=2 {
                assert_eq!(edges(&mut world, x, z), 0, "tile ({x}, {z})");
            }
        }
        assert_seamless(&mut world);
    }

    #[test]
    fn map_edges_stop_propagation_and_flatten_uses_start_tile() {
        let mut world = world();
        world
            .edit_terrain(
                TerrainEditOperation::Raise,
                TileArea::tile(31, 31),
                2,
                false,
            )
            .unwrap();
        world
            .edit_terrain(
                TerrainEditOperation::Raise,
                TileArea::tile(-32, -32),
                1,
                false,
            )
            .unwrap();
        assert_eq!(corners(&mut world, 31, 31), [2, 2, 2, 2]);
        assert_eq!(corners(&mut world, 30, 30), [1, 2, 1, 1]);
        assert_eq!(corners(&mut world, -32, -32), [1, 1, 1, 1]);
        world
            .edit_terrain(
                TerrainEditOperation::Flatten,
                TileArea {
                    min_x: 30,
                    min_z: 30,
                    max_x: 31,
                    max_z: 31,
                },
                0,
                false,
            )
            .unwrap();
        assert_eq!(corners(&mut world, 31, 31), [1, 1, 1, 1]);
        assert!(matches!(
            world.edit_terrain(TerrainEditOperation::Raise, TileArea::tile(32, 0), 1, false),
            Err(WorldError::OutsideWorld(_, _))
        ));
        assert_seamless(&mut world);
    }

    #[test]
    fn undo_and_redo_restore_every_changed_chunk() {
        let mut world = world();
        let flat = data(&mut world, 0, 0);
        let changed = world
            .edit_terrain(
                TerrainEditOperation::Raise,
                TileArea::tile(16, 16),
                1,
                false,
            )
            .unwrap();
        assert_eq!(changed, vec![(0, 0), (0, 1), (1, 0), (1, 1)]);
        let raised = data(&mut world, 0, 0);
        assert_eq!(world.undo().unwrap(), changed);
        assert_eq!(data(&mut world, 0, 0), flat);
        assert_eq!(corners(&mut world, 16, 16), [0, 0, 0, 0]);
        assert_eq!(world.redo().unwrap(), changed);
        assert_eq!(data(&mut world, 0, 0), raised);
        assert_eq!(world.redo().unwrap(), Vec::new());
        assert_seamless(&mut world);
    }

    #[test]
    fn source_failure_aborts_without_partial_changes() {
        struct Missing;
        impl ChunkSource for Missing {
            fn load(&self, cx: i32, _: i32) -> Result<Vec<u8>, WorldError> {
                if cx < 0 {
                    Err(WorldError::Source("missing".into()))
                } else {
                    Ok(TerrainChunk::default().encoded().unwrap())
                }
            }
        }
        let mut world = ChunkWorld::new(BOUNDS, Missing).unwrap();
        assert_eq!(
            world.edit_terrain(TerrainEditOperation::Raise, TileArea::tile(0, 5), 1, false),
            Err(WorldError::Source("missing".into()))
        );
        assert!(world.resident.is_empty());
        assert!(world.modified.is_empty());
        assert_eq!(world.undo().unwrap(), Vec::new());
    }

    fn random_session(steps: usize, check: bool) -> Vec<Vec<u8>> {
        let mut world = world();
        let mut seed = 0x4d595df4d0f33173u64;
        let mut next = |limit: u64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) % limit
        };
        for step in 0..steps {
            let x = next(64) as i32 - 32;
            let z = next(64) as i32 - 32;
            let area = TileArea {
                min_x: x,
                min_z: z,
                max_x: (x + next(3) as i32).min(BOUNDS.max_x),
                max_z: (z + next(3) as i32).min(BOUNDS.max_z),
            };
            let operation = match next(4) {
                0 => TerrainEditOperation::Raise,
                1 => TerrainEditOperation::Lower,
                2 => TerrainEditOperation::Flatten,
                _ => TerrainEditOperation::Smooth,
            };
            let amount = next(3) as i16 + 1;
            let sharp = next(5) == 0;
            world
                .edit_terrain(operation, area, amount, sharp)
                .expect("random terrain edit must stay valid");
            if check && step % 500 == 0 {
                assert_seamless(&mut world);
            }
            if next(20) == 0 {
                world.undo().unwrap();
            }
        }
        if check {
            assert_seamless(&mut world);
        }
        let mut result = Vec::new();
        for cz in -2..2 {
            for cx in -2..2 {
                result.push(world.get(cx, cz).unwrap().to_vec());
            }
        }
        result
    }

    #[test]
    fn ten_thousand_random_edits_keep_valid_seamless_terrain() {
        random_session(10_000, true);
    }

    #[test]
    fn edits_are_deterministic() {
        assert_eq!(random_session(500, false), random_session(500, false));
    }
}
