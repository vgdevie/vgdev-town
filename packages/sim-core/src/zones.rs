use std::collections::{BTreeMap, BTreeSet};

use world_format::{
    decode_chunk, decode_zones_section, encode_chunk, encode_zones_section, ZoneSection, CHUNK_SIDE,
};

use crate::constants::{world_format as limits, zones};
use crate::terrain_edit::ChunkEdit;
use crate::world::{ChunkSource, ChunkWorld, EditRejection, WorldError};

fn zone_index(x: i32, z: i32) -> usize {
    (z.rem_euclid(CHUNK_SIDE as i32) * CHUNK_SIDE as i32
        + x.rem_euclid(CHUNK_SIDE as i32)) as usize
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{FlatSource, WorldBounds};

    fn world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(
            WorldBounds {
                min_x: 0,
                min_z: 0,
                max_x: 15,
                max_z: 15,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn zone_set_clear_and_history_roundtrip() {
        let mut world = world();
        world
            .set_zone((1, 2), (3, 4), "residential", "medium")
            .unwrap();
        let chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let ZoneSection::V1(codes) = decode_zones_section(&chunk.zones).unwrap() else {
            panic!("zones must use v1");
        };
        assert_eq!(
            codes[2 * CHUNK_SIDE + 1],
            zones::RESIDENTIAL_MEDIUM as u8
        );
        world.undo().unwrap();
        let restored = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert!(restored.zones.is_empty());
        world.redo().unwrap();
        let redone = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert!(!redone.zones.is_empty());
        world.clear_zone((1, 2), (3, 4)).unwrap();
        let cleared = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert!(cleared.zones.is_empty());
    }

    #[test]
    fn water_clears_zone_in_the_same_history_step() {
        let mut world = world();
        world.set_zone((2, 2), (2, 2), "mixed", "one").unwrap();
        world.paint_water(&[(2, 2)], true).unwrap();
        let chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let ZoneSection::V1(codes) = decode_zones_section(&chunk.zones).unwrap() else {
            panic!("zones must use v1");
        };
        assert_eq!(codes[2 * CHUNK_SIDE + 2], 0);
        world.undo().unwrap();
        let restored = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let ZoneSection::V1(codes) = decode_zones_section(&restored.zones).unwrap() else {
            panic!("zones must use v1");
        };
        assert_eq!(codes[2 * CHUNK_SIDE + 2], zones::MIXED as u8);
    }

    #[test]
    fn unknown_zones_version_is_rejected_for_zone_edit() {
        let mut world = world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.zones = vec![2, 1, 2, 3];
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let error = world
            .set_zone((1, 1), (1, 1), "office", "high")
            .unwrap_err();
        assert_eq!(
            error.rejection().map(|(code, _)| code),
            Some("unsupported_zones_version")
        );
    }
}

fn chunk_of(x: i32, z: i32) -> (i32, i32) {
    (
        x.div_euclid(CHUNK_SIDE as i32),
        z.div_euclid(CHUNK_SIDE as i32),
    )
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn set_zone(
        &mut self,
        rect_min: (i32, i32),
        rect_max: (i32, i32),
        zone: &str,
        density: &str,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let code = match (zone, density) {
            ("residential", "low") => zones::RESIDENTIAL_LOW,
            ("residential", "medium") => zones::RESIDENTIAL_MEDIUM,
            ("residential", "high") => zones::RESIDENTIAL_HIGH,
            ("commercial", "low") => zones::COMMERCIAL_LOW,
            ("commercial", "high") => zones::COMMERCIAL_HIGH,
            ("office", "low") => zones::OFFICE_LOW,
            ("office", "high") => zones::OFFICE_HIGH,
            ("industrial", "low") => zones::INDUSTRIAL_LOW,
            ("industrial", "high") => zones::INDUSTRIAL_HIGH,
            ("logistics", "one") => zones::LOGISTICS,
            ("mixed", "one") => zones::MIXED,
            _ => return Err(WorldError::InvalidEdit("invalid zone pair".into())),
        } as u8;
        self.paint_zone(rect_min, rect_max, Some(code))
    }

    pub fn clear_zone(
        &mut self,
        rect_min: (i32, i32),
        rect_max: (i32, i32),
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.paint_zone(rect_min, rect_max, None)
    }

    fn paint_zone(
        &mut self,
        rect_min: (i32, i32),
        rect_max: (i32, i32),
        code: Option<u8>,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let min_x = rect_min.0.min(rect_max.0);
        let max_x = rect_min.0.max(rect_max.0);
        let min_z = rect_min.1.min(rect_max.1);
        let max_z = rect_min.1.max(rect_max.1);
        if max_x - min_x + 1 > limits::ZONE_RECT_MAX_TILES
            || max_z - min_z + 1 > limits::ZONE_RECT_MAX_TILES
        {
            return Err(WorldError::EditRejected(EditRejection::ZoneRectTooLarge));
        }
        for z in min_z..=max_z {
            for x in min_x..=max_x {
                self.require_editable_tile(x, z)?;
            }
        }

        let mut before_by_chunk: BTreeMap<(i32, i32), Vec<u8>> = BTreeMap::new();
        let mut updates: BTreeMap<(i32, i32), BTreeMap<usize, u8>> = BTreeMap::new();
        let mut painted = false;
        for z in min_z..=max_z {
            for x in min_x..=max_x {
                if !self.bounds().contains_tile(x, z) {
                    continue;
                }
                let water = {
                    let data = decode_chunk(self.get(chunk_of(x, z).0, chunk_of(x, z).1)?)
                        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                    let index = zone_index(x, z);
                    data.water_mask[index / 8] & (1 << (index % 8)) != 0
                };
                if water || !self.road_pieces_at(x, z)?.is_empty() {
                    continue;
                }
                painted = true;
                let key = chunk_of(x, z);
                before_by_chunk.entry(key).or_insert_with(|| {
                    self.get(key.0, key.1).unwrap_or_default().to_vec()
                });
                updates.entry(key).or_default().insert(zone_index(x, z), code.unwrap_or(0));
            }
        }
        if !painted {
            return Err(WorldError::EditRejected(EditRejection::ZoneNothingToPaint));
        }

        let mut edits = Vec::new();
        for (key, local) in updates {
            let before = before_by_chunk.remove(&key).unwrap_or_default();
            let mut data =
                decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let section = decode_zones_section(&data.zones)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let mut codes = match section {
                ZoneSection::V1(codes) => codes,
                ZoneSection::Unknown(_) => {
                    return Err(WorldError::EditRejected(
                        EditRejection::UnsupportedZonesVersion,
                    ));
                }
            };
            for (index, value) in local {
                codes[index] = value;
            }
            data.zones = encode_zones_section(&ZoneSection::V1(codes))
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let after =
                encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            if before != after {
                edits.push(ChunkEdit {
                    cx: key.0,
                    cz: key.1,
                    before,
                    after,
                });
            }
        }
        if edits.is_empty() {
            return Ok(Vec::new());
        }
        let changed = edits.iter().map(|edit| (edit.cx, edit.cz)).collect();
        self.validate_edit_chunks(&edits)?;
        for edit in &edits {
            self.put(edit.cx, edit.cz, edit.after.clone())?;
        }
        self.push_history(edits);
        Ok(changed)
    }

    pub(crate) fn clear_zones_at_tiles(
        &mut self,
        tiles: &BTreeSet<(i32, i32)>,
    ) -> Result<Vec<ChunkEdit>, WorldError> {
        let mut keys: BTreeMap<(i32, i32), BTreeSet<usize>> = BTreeMap::new();
        for &(x, z) in tiles {
            if self.bounds().contains_tile(x, z) {
                let key = chunk_of(x, z);
                if self.is_resident(key.0, key.1) {
                    keys.entry(key).or_default().insert(zone_index(x, z));
                }
            }
        }
        let mut edits = Vec::new();
        for (key, indexes) in keys {
            let before = self.get(key.0, key.1)?.to_vec();
            let mut data =
                decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let section = decode_zones_section(&data.zones)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let mut codes = match section {
                ZoneSection::V1(codes) => codes,
                ZoneSection::Unknown(_) => continue,
            };
            for index in indexes {
                codes[index] = 0;
            }
            data.zones = encode_zones_section(&ZoneSection::V1(codes))
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let after =
                encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            if before != after {
                edits.push(ChunkEdit {
                    cx: key.0,
                    cz: key.1,
                    before,
                    after,
                });
            }
        }
        Ok(edits)
    }
}
