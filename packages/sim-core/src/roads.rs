use std::collections::{BTreeMap, BTreeSet};

use world_format::{
    decode_chunk, decode_roads_section, encode_chunk, encode_roads_section, ChunkData,
    RoadPieceInstance, RoadSection, CHUNK_SIDE,
};

use crate::terrain_edit::ChunkEdit;
use crate::world::{ChunkSource, ChunkWorld, WorldError};

const NORTH: usize = 0;
const EAST: usize = 1;
const SOUTH: usize = 2;
const WEST: usize = 3;
const ONEWAY_REVERSE: u8 = 1 << 2;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RoadBuild {
    pub x: i32,
    pub z: i32,
    pub base_height: i16,
    pub one_way: bool,
}

fn local_of(value: i32) -> u8 {
    value.rem_euclid(CHUNK_SIDE as i32) as u8
}

fn local2_id_for(neighbors: [bool; 4]) -> (&'static str, u8) {
    let count = neighbors.iter().filter(|&&present| present).count();
    match count {
        0 | 1 => {
            let direction = neighbors
                .iter()
                .position(|&present| present)
                .unwrap_or(SOUTH);
            let rotation = match direction {
                NORTH => 2,
                EAST => 3,
                SOUTH => 0,
                WEST => 1,
                _ => 0,
            };
            ("core:local_2/dead_end", rotation)
        }
        2 if neighbors[NORTH] && neighbors[SOUTH] => ("core:local_2/straight", 0),
        2 if neighbors[EAST] && neighbors[WEST] => ("core:local_2/straight", 1),
        2 => {
            let pair = [
                neighbors[NORTH] && neighbors[EAST],
                neighbors[EAST] && neighbors[SOUTH],
                neighbors[SOUTH] && neighbors[WEST],
                neighbors[WEST] && neighbors[NORTH],
            ];
            let rotation = pair.iter().position(|&present| present).unwrap_or(0) as u8;
            ("core:local_2/turn_90", rotation)
        }
        3 => {
            let missing = neighbors
                .iter()
                .position(|&present| !present)
                .unwrap_or(SOUTH);
            let rotation = match missing {
                SOUTH => 0,
                WEST => 1,
                NORTH => 2,
                EAST => 3,
                _ => 0,
            };
            ("core:local_2/t", rotation)
        }
        _ => ("core:local_2/x", 0),
    }
}

fn is_local2(id: &str) -> bool {
    id == "core:local_2/straight"
        || id == "core:local_2/dead_end"
        || id == "core:local_2/turn_90"
        || id == "core:local_2/t"
        || id == "core:local_2/x"
        || id.starts_with("core:local_2/")
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn build_roads(
        &mut self,
        builds: &[(i32, i32, i16)],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if builds.is_empty() {
            return Ok(Vec::new());
        }
        let builds: Vec<RoadBuild> = builds
            .iter()
            .map(|&(x, z, base_height)| RoadBuild {
                x,
                z,
                base_height,
                one_way: false,
            })
            .collect();
        apply_road_patch(self, &builds, None)
    }

    pub fn remove_roads(&mut self, tiles: &[(i32, i32)]) -> Result<Vec<(i32, i32)>, WorldError> {
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        apply_removal_patch(self, tiles)
    }

    pub fn set_road_oneway(
        &mut self,
        tiles: &[(i32, i32)],
        base_height: i16,
        reversed: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        apply_oneway_patch(self, tiles, base_height, reversed)
    }
}

fn checked_extent(
    min_x: i32,
    min_z: i32,
    max_x: i32,
    max_z: i32,
    bounds: crate::world::WorldBounds,
) -> Result<(i32, i32, i32, i32), WorldError> {
    for &(x, z) in &[(min_x, min_z), (max_x, max_z)] {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
    }
    Ok((min_x, min_z, max_x, max_z))
}

fn add_chunk_keys(keys: &mut BTreeSet<(i32, i32)>, min_x: i32, min_z: i32, max_x: i32, max_z: i32) {
    let min_cx = min_x.div_euclid(CHUNK_SIDE as i32);
    let max_cx = max_x.div_euclid(CHUNK_SIDE as i32);
    let min_cz = min_z.div_euclid(CHUNK_SIDE as i32);
    let max_cz = max_z.div_euclid(CHUNK_SIDE as i32);
    for cz in (min_cz - 1)..=(max_cz + 1) {
        for cx in (min_cx - 1)..=(max_cx + 1) {
            keys.insert((cx, cz));
        }
    }
}

#[derive(Clone, Debug)]
struct GlobalRoadPiece {
    cx: i32,
    cz: i32,
    id: String,
    piece: RoadPieceInstance,
}

type RoadEditSnapshot = (BTreeMap<(i32, i32), ChunkData>, Vec<GlobalRoadPiece>);

fn existing_global_pieces<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    keys: &BTreeSet<(i32, i32)>,
) -> Result<RoadEditSnapshot, WorldError> {
    let mut chunks = BTreeMap::new();
    let mut pieces = Vec::new();
    for &(cx, cz) in keys {
        if !world.bounds().contains_chunk(cx, cz) {
            continue;
        }
        let encoded = world.get(cx, cz)?.to_vec();
        let data = decode_chunk(&encoded).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let section = decode_roads_section(&data.roads)
            .map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        for piece in section.pieces {
            let id = section
                .ids
                .get(usize::from(piece.id_index))
                .map(String::as_str)
                .unwrap_or("");
            pieces.push(GlobalRoadPiece {
                cx,
                cz,
                id: id.to_owned(),
                piece: RoadPieceInstance {
                    x: piece.x,
                    z: piece.z,
                    ..piece
                },
            });
        }
        chunks.insert((cx, cz), data);
    }
    Ok((chunks, pieces))
}

fn global_position(cx: i32, cz: i32, piece: &RoadPieceInstance) -> (i32, i32) {
    (
        cx * CHUNK_SIDE as i32 + i32::from(piece.x),
        cz * CHUNK_SIDE as i32 + i32::from(piece.z),
    )
}

fn neighbors_for_local(pieces: &[GlobalRoadPiece], x: i32, z: i32, height: i16) -> [bool; 4] {
    let mut result = [false; 4];
    for &(dx, dz, direction) in &[(0, 1, NORTH), (1, 0, EAST), (0, -1, SOUTH), (-1, 0, WEST)] {
        let nx = x + dx;
        let nz = z + dz;
        result[direction] = pieces.iter().any(|global| {
            let (px, pz) = global_position(global.cx, global.cz, &global.piece);
            px == nx && pz == nz && global.piece.base_height == height && is_local2(&global.id)
        });
    }
    result
}

fn recalc_local_piece(
    x: i32,
    z: i32,
    height: i16,
    flags: u8,
    pieces: &[GlobalRoadPiece],
) -> Option<(i32, i32, String, RoadPieceInstance)> {
    let cx = x.div_euclid(CHUNK_SIDE as i32);
    let cz = z.div_euclid(CHUNK_SIDE as i32);
    let lx = x.rem_euclid(CHUNK_SIDE as i32) as u8;
    let lz = z.rem_euclid(CHUNK_SIDE as i32) as u8;
    let neighbors = neighbors_for_local(pieces, x, z, height);
    let (id, mut rotation) = local2_id_for(neighbors);
    rotation &= 3;
    Some((
        cx,
        cz,
        id.to_owned(),
        RoadPieceInstance {
            id_index: 0,
            x: lx,
            z: lz,
            rot_mirror: rotation,
            base_height: height,
            flags,
            regional_id: 0,
            overrides_index: 0xffff,
        },
    ))
}

fn commit_road_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    original_chunks: &BTreeMap<(i32, i32), ChunkData>,
    pieces: &[GlobalRoadPiece],
    touched: &BTreeSet<(i32, i32)>,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let mut edits = Vec::new();
    let mut changed = Vec::new();
    for &(cx, cz) in touched {
        if !world.bounds().contains_chunk(cx, cz) {
            continue;
        }
        let Some(original) = original_chunks.get(&(cx, cz)) else {
            continue;
        };
        let original_section = decode_roads_section(&original.roads)
            .map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let mut ids = original_section.ids.clone();
        for global in pieces
            .iter()
            .filter(|global| global.cx == cx && global.cz == cz)
        {
            if !ids.iter().any(|id| id == &global.id) {
                ids.push(global.id.clone());
            }
        }
        ids.sort();
        ids.dedup();
        let mut encoded_pieces = Vec::new();
        for global in pieces
            .iter()
            .filter(|global| global.cx == cx && global.cz == cz)
        {
            let id_index = ids
                .iter()
                .position(|id| id == &global.id)
                .ok_or_else(|| WorldError::InvalidEdit("road id table error".into()))?;
            let id_index = u16::try_from(id_index)
                .map_err(|_| WorldError::InvalidEdit("too many road ids".into()))?;
            encoded_pieces.push(RoadPieceInstance {
                id_index,
                ..global.piece
            });
        }
        encoded_pieces.sort_by_key(|piece| (piece.z, piece.x, piece.base_height, piece.id_index));
        let section = RoadSection {
            ids,
            pieces: encoded_pieces,
            overrides: original_section.overrides,
        };
        let roads =
            encode_roads_section(&section).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let mut next = original.clone();
        next.roads = roads;
        let after = encode_chunk(&next).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let before = world.get(cx, cz)?.to_vec();
        if before != after {
            edits.push(ChunkEdit {
                cx,
                cz,
                before,
                after: after.clone(),
            });
            changed.push((cx, cz));
        }
    }
    for edit in &edits {
        world.put(edit.cx, edit.cz, edit.after.clone())?;
    }
    if !edits.is_empty() {
        world.push_history(edits);
    }
    changed.sort_by_key(|&(cx, cz)| (cx, cz));
    Ok(changed)
}

fn apply_road_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    builds: &[RoadBuild],
    one_way: Option<bool>,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    let mut min_x = i32::MAX;
    let mut min_z = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_z = i32::MIN;
    let mut heights = BTreeSet::new();
    for build in builds {
        if !bounds.contains_tile(build.x, build.z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
        min_x = min_x.min(build.x);
        min_z = min_z.min(build.z);
        max_x = max_x.max(build.x);
        max_z = max_z.max(build.z);
        heights.insert(build.base_height);
    }
    let _ = checked_extent(min_x, min_z, max_x, max_z, bounds)?;
    let region_min_x = min_x.saturating_sub(1);
    let region_min_z = min_z.saturating_sub(1);
    let region_max_x = max_x.saturating_add(1);
    let region_max_z = max_z.saturating_add(1);
    let mut touched = BTreeSet::new();
    add_chunk_keys(
        &mut touched,
        region_min_x,
        region_min_z,
        region_max_x,
        region_max_z,
    );
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;

    for build in builds {
        let same_level = pieces.iter().position(|global| {
            let (x, z) = global_position(global.cx, global.cz, &global.piece);
            x == build.x
                && z == build.z
                && global.piece.base_height == build.base_height
                && is_local2(&global.id)
        });
        if let Some(index) = same_level {
            pieces.remove(index);
        }
        let occupied = pieces.iter().any(|global| {
            let (x, z) = global_position(global.cx, global.cz, &global.piece);
            x == build.x && z == build.z && global.piece.base_height == build.base_height
        });
        if occupied {
            continue;
        }
        let cx = build.x.div_euclid(CHUNK_SIDE as i32);
        let cz = build.z.div_euclid(CHUNK_SIDE as i32);
        pieces.push(GlobalRoadPiece {
            cx,
            cz,
            id: "core:local_2/straight".to_owned(),
            piece: RoadPieceInstance {
                id_index: 0,
                x: local_of(build.x),
                z: local_of(build.z),
                rot_mirror: 0,
                base_height: build.base_height,
                flags: if build.one_way || one_way.unwrap_or(false) {
                    ONEWAY_REVERSE
                } else {
                    0
                },
                regional_id: 0,
                overrides_index: 0xffff,
            },
        });
    }

    for height in heights {
        let mut occupied: BTreeSet<(i32, i32)> = pieces
            .iter()
            .filter(|global| {
                let (x, z) = global_position(global.cx, global.cz, &global.piece);
                is_local2(&global.id)
                    && global.piece.base_height == height
                    && x >= region_min_x
                    && x <= region_max_x
                    && z >= region_min_z
                    && z <= region_max_z
            })
            .map(|global| global_position(global.cx, global.cz, &global.piece))
            .collect();
        pieces.retain(|global| {
            let (x, z) = global_position(global.cx, global.cz, &global.piece);
            !(is_local2(&global.id)
                && global.piece.base_height == height
                && x >= region_min_x
                && x <= region_max_x
                && z >= region_min_z
                && z <= region_max_z)
        });
        for build in builds {
            if build.base_height == height {
                occupied.insert((build.x, build.z));
            }
        }
        for (x, z) in occupied {
            let flags = pieces
                .iter()
                .find(|global| {
                    let (px, pz) = global_position(global.cx, global.cz, &global.piece);
                    px == x
                        && pz == z
                        && global.piece.base_height == height
                        && is_local2(&global.id)
                })
                .map(|global| global.piece.flags)
                .unwrap_or_else(|| {
                    builds
                        .iter()
                        .find(|build| build.x == x && build.z == z)
                        .map(|build| if build.one_way { ONEWAY_REVERSE } else { 0 })
                        .unwrap_or(0)
                });
            if let Some((cx, cz, id, piece)) = recalc_local_piece(x, z, height, flags, &pieces) {
                pieces.push(GlobalRoadPiece { cx, cz, id, piece });
            }
        }
    }

    commit_road_changes(world, &original_chunks, &pieces, &touched)
}

fn apply_removal_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    let mut min_x = i32::MAX;
    let mut min_z = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_z = i32::MIN;
    let mut heights = BTreeSet::new();
    for &(x, z) in tiles {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
        min_x = min_x.min(x);
        min_z = min_z.min(z);
        max_x = max_x.max(x);
        max_z = max_z.max(z);
    }
    let mut touched = BTreeSet::new();
    add_chunk_keys(
        &mut touched,
        min_x.saturating_sub(1),
        min_z.saturating_sub(1),
        max_x.saturating_add(1),
        max_z.saturating_add(1),
    );
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;
    pieces.retain(|global| {
        let (x, z) = global_position(global.cx, global.cz, &global.piece);
        if tiles.contains(&(x, z)) && is_local2(&global.id) {
            heights.insert(global.piece.base_height);
            false
        } else {
            true
        }
    });
    let region_min_x = min_x.saturating_sub(1);
    let region_min_z = min_z.saturating_sub(1);
    let region_max_x = max_x.saturating_add(1);
    let region_max_z = max_z.saturating_add(1);
    for height in heights {
        let occupied: BTreeSet<(i32, i32)> = pieces
            .iter()
            .filter(|global| {
                let (x, z) = global_position(global.cx, global.cz, &global.piece);
                is_local2(&global.id)
                    && global.piece.base_height == height
                    && x >= region_min_x
                    && x <= region_max_x
                    && z >= region_min_z
                    && z <= region_max_z
                    && !tiles.contains(&(x, z))
            })
            .map(|global| global_position(global.cx, global.cz, &global.piece))
            .collect();
        pieces.retain(|global| {
            let (x, z) = global_position(global.cx, global.cz, &global.piece);
            !(is_local2(&global.id)
                && global.piece.base_height == height
                && x >= region_min_x
                && x <= region_max_x
                && z >= region_min_z
                && z <= region_max_z)
        });
        for (x, z) in occupied {
            let flags = pieces
                .iter()
                .find(|global| {
                    let (px, pz) = global_position(global.cx, global.cz, &global.piece);
                    px == x
                        && pz == z
                        && global.piece.base_height == height
                        && is_local2(&global.id)
                })
                .map(|global| global.piece.flags)
                .unwrap_or(0);
            if let Some((cx, cz, id, piece)) = recalc_local_piece(x, z, height, flags, &pieces) {
                pieces.push(GlobalRoadPiece { cx, cz, id, piece });
            }
        }
    }
    commit_road_changes(world, &original_chunks, &pieces, &touched)
}

fn apply_oneway_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
    height: i16,
    reversed: bool,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    let mut min_x = i32::MAX;
    let mut min_z = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_z = i32::MIN;
    for &(x, z) in tiles {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
        min_x = min_x.min(x);
        min_z = min_z.min(z);
        max_x = max_x.max(x);
        max_z = max_z.max(z);
    }
    let mut touched = BTreeSet::new();
    add_chunk_keys(&mut touched, min_x, min_z, max_x, max_z);
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;
    for global in &mut pieces {
        let (x, z) = global_position(global.cx, global.cz, &global.piece);
        if tiles.contains(&(x, z)) && global.piece.base_height == height && is_local2(&global.id) {
            if reversed {
                global.piece.flags |= ONEWAY_REVERSE;
            } else {
                global.piece.flags &= !ONEWAY_REVERSE;
            }
        }
    }
    commit_road_changes(world, &original_chunks, &pieces, &touched)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{FlatSource, WorldBounds};

    fn road_world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(
            WorldBounds {
                min_x: -64,
                min_z: -64,
                max_x: 63,
                max_z: 63,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap()
    }

    fn road_ids(
        world: &mut ChunkWorld<FlatSource>,
        cx: i32,
        cz: i32,
    ) -> Vec<(i32, i32, i16, String)> {
        let encoded = world.get(cx, cz).unwrap();
        let data = decode_chunk(encoded).unwrap();
        let section = decode_roads_section(&data.roads).unwrap();
        section
            .pieces
            .iter()
            .map(|piece| {
                (
                    cx * CHUNK_SIDE as i32 + i32::from(piece.x),
                    cz * CHUNK_SIDE as i32 + i32::from(piece.z),
                    piece.base_height,
                    section
                        .ids
                        .get(usize::from(piece.id_index))
                        .cloned()
                        .unwrap_or_default(),
                )
            })
            .collect()
    }

    #[test]
    fn autotiles_5x5_neighbors_and_crosses_chunk_border() {
        let mut world = road_world();
        let builds: Vec<(i32, i32, i16)> = (0..5)
            .flat_map(|z| (0..5).map(move |x| (x, z, 0)))
            .collect();
        world.build_roads(&builds).unwrap();
        let left = road_ids(&mut world, 0, 0);
        assert_eq!(left.len(), 25);
        assert!(left
            .iter()
            .all(|(_, _, _, id)| id.contains("core:local_2/")));

        let mut border_world = road_world();
        border_world.build_roads(&[(15, 0, 0), (16, 0, 0)]).unwrap();
        assert_eq!(road_ids(&mut border_world, 0, 0).len(), 1);
        assert_eq!(road_ids(&mut border_world, 1, 0).len(), 1);
        border_world.remove_roads(&[(15, 0)]).unwrap();
        assert!(road_ids(&mut border_world, 0, 0).is_empty());
        assert_eq!(road_ids(&mut border_world, 1, 0).len(), 1);
    }

    #[test]
    fn road_build_remove_and_undo_redo_are_deterministic() {
        let mut world = road_world();
        let mut encoded_steps = Vec::new();
        for x in 0..20 {
            world.build_roads(&[(x, 0, 0)]).unwrap();
            let chunk = world.get(0, 0).unwrap().to_vec();
            encoded_steps.push(chunk);
        }
        for _ in 0..20 {
            world.undo().unwrap();
        }
        assert!(
            decode_roads_section(&decode_chunk(world.get(0, 0).unwrap()).unwrap().roads)
                .unwrap()
                .pieces
                .is_empty()
        );
        for _ in 0..20 {
            world.redo().unwrap();
        }
        assert_eq!(world.get(0, 0).unwrap().to_vec(), encoded_steps[19]);
    }
}
