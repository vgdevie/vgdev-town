//! Persistent suppression of generated vegetation on built or edited tiles.
use std::collections::{BTreeMap, BTreeSet};

use world_format::{decode_chunk, encode_chunk, CHUNK_SIDE};

use crate::terrain::TerrainChunk;
use crate::terrain_edit::ChunkEdit;
use crate::world::{BuildingErrorCode, ChunkSource, ChunkWorld, WorldError};

pub(crate) fn prepare_suppression<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
) -> Result<Vec<ChunkEdit>, WorldError> {
    let side = CHUNK_SIDE as i32;
    let mut by_chunk = BTreeMap::<(i32, i32), BTreeSet<usize>>::new();
    for &(x, z) in tiles {
        if !world.bounds().contains_tile(x, z) {
            return Err(WorldError::OutsideWorld(x, z));
        }
        let chunk = (x.div_euclid(side), z.div_euclid(side));
        if !world.is_resident(chunk.0, chunk.1) {
            return Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded));
        }
        let index = (z.rem_euclid(side) * side + x.rem_euclid(side)) as usize;
        by_chunk.entry(chunk).or_default().insert(index);
    }

    let mut edits = Vec::new();
    for ((cx, cz), indices) in by_chunk {
        let before = world.get(cx, cz)?.to_vec();
        let mut data =
            decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        TerrainChunk::from_chunk_data(data.clone())
            .map_err(|error| WorldError::InvalidChunk(format!("{error:?}")))?;
        let mut changed = false;
        for index in indices {
            let byte = &mut data.vegetation_suppression[index / u8::BITS as usize];
            let bit = 1 << (index % u8::BITS as usize);
            changed |= *byte & bit == 0;
            *byte |= bit;
        }
        if changed {
            let after =
                encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            edits.push(ChunkEdit {
                cx,
                cz,
                before,
                after,
            });
        }
    }
    Ok(edits)
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn clear_procedural_trees(
        &mut self,
        tiles: &[(i32, i32)],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let edits = prepare_suppression(self, tiles)?;
        let mut changed = Vec::with_capacity(edits.len());
        for edit in &edits {
            self.put(edit.cx, edit.cz, edit.after.clone())?;
            changed.push((edit.cx, edit.cz));
        }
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

    #[test]
    fn suppression_is_atomic_and_restored_across_chunks_and_history() {
        let bounds = WorldBounds {
            min_x: -16,
            min_z: -16,
            max_x: 15,
            max_z: 15,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let before_left = world.get(-1, 0).unwrap().to_vec();
        let before_right = world.get(0, 0).unwrap().to_vec();
        assert_eq!(
            world.clear_procedural_trees(&[(-1, 0), (0, 0)]).unwrap(),
            vec![(-1, 0), (0, 0)]
        );
        let after_left = world.get(-1, 0).unwrap().to_vec();
        let after_right = world.get(0, 0).unwrap().to_vec();
        assert_ne!(before_left, after_left);
        assert_ne!(before_right, after_right);
        assert!(world.clear_procedural_trees(&[(-1, 0)]).unwrap().is_empty());
        world.release(-1, 0);
        assert_eq!(world.get(-1, 0).unwrap(), after_left);
        assert_eq!(world.undo().unwrap(), vec![(-1, 0), (0, 0)]);
        assert_eq!(world.get(-1, 0).unwrap(), before_left);
        assert_eq!(world.get(0, 0).unwrap(), before_right);
        assert_eq!(world.redo().unwrap(), vec![(-1, 0), (0, 0)]);
        assert_eq!(world.get(-1, 0).unwrap(), after_left);
        assert_eq!(world.get(0, 0).unwrap(), after_right);
        let exported = world.modified_chunks();
        let mut reloaded = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        for (cx, cz, bytes) in exported {
            reloaded.put(cx, cz, bytes).unwrap();
        }
        assert_eq!(reloaded.get(-1, 0).unwrap(), after_left);
        assert_eq!(reloaded.get(0, 0).unwrap(), after_right);

        world.release(-1, 0);
        assert_eq!(
            world.clear_procedural_trees(&[(0, 1), (-1, 1)]),
            Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded))
        );
        assert_eq!(world.get(0, 0).unwrap(), after_right);
    }

    #[test]
    fn invalid_source_chunk_cannot_cause_a_partial_commit() {
        struct InvalidSource {
            good: Vec<u8>,
            bad: Vec<u8>,
        }
        impl ChunkSource for InvalidSource {
            fn load(&self, cx: i32, _cz: i32) -> Result<Vec<u8>, WorldError> {
                Ok(if cx == 0 { &self.good } else { &self.bad }.clone())
            }
        }
        let good = world_format::ChunkData::default();
        let mut bad = good.clone();
        bad.surface[0] = u8::MAX;
        let source = InvalidSource {
            good: encode_chunk(&good).unwrap(),
            bad: encode_chunk(&bad).unwrap(),
        };
        let bounds = WorldBounds {
            min_x: 0,
            min_z: 0,
            max_x: CHUNK_SIDE as i32 * 2 - 1,
            max_z: CHUNK_SIDE as i32 - 1,
        };
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        let before = world.get(0, 0).unwrap().to_vec();
        world.get(1, 0).unwrap();
        assert!(world
            .clear_procedural_trees(&[(0, 0), (CHUNK_SIDE as i32, 0)])
            .is_err());
        assert_eq!(world.get(0, 0).unwrap(), before);
        assert!(!world.can_undo());
    }
}
