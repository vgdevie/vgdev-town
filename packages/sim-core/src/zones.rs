//! Zone layer of the world chunks.
// spec: 17#хранение

use std::collections::{BTreeMap, BTreeSet};

use world_format::{
    decode_chunk, decode_zones_section, encode_chunk, encode_zones_section, ChunkData, ZoneSection,
    CHUNK_SIDE,
};

use crate::constants::{world_format as limits, zones};
use crate::terrain_edit::ChunkEdit;
use crate::world::{ChunkSource, ChunkWorld, EditRejection, WorldError};

const SIDE: i32 = CHUNK_SIDE as i32;

fn zone_index(x: i32, z: i32) -> usize {
    (z.rem_euclid(SIDE) * SIDE + x.rem_euclid(SIDE)) as usize
}

fn chunk_of(x: i32, z: i32) -> (i32, i32) {
    (x.div_euclid(SIDE), z.div_euclid(SIDE))
}

fn invalid(error: impl std::fmt::Display) -> WorldError {
    WorldError::InvalidChunk(error.to_string())
}

/// Writes `values` into the zone section; `None` means the section version is unknown.
fn write_zones(data: &mut ChunkData, values: &[(usize, u8)]) -> Result<Option<()>, WorldError> {
    let ZoneSection::V1(mut codes) = decode_zones_section(&data.zones).map_err(invalid)? else {
        return Ok(None);
    };
    for &(index, code) in values {
        codes[index] = code;
    }
    data.zones = encode_zones_section(&ZoneSection::V1(codes)).map_err(invalid)?;
    Ok(Some(()))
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
        self.apply_atomic_edit(|world| world.paint_zone(rect_min, rect_max, code))
    }

    pub fn clear_zone(
        &mut self,
        rect_min: (i32, i32),
        rect_max: (i32, i32),
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.apply_atomic_edit(|world| world.paint_zone(rect_min, rect_max, 0))
    }

    /// Chunks whose zones changed by editing roads, water or zones since the last call.
    pub fn take_zone_changes(&mut self) -> Vec<(i32, i32)> {
        std::mem::take(&mut self.zone_changes).into_iter().collect()
    }

    fn paint_zone(
        &mut self,
        rect_min: (i32, i32),
        rect_max: (i32, i32),
        code: u8,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let (min_x, max_x) = (rect_min.0.min(rect_max.0), rect_min.0.max(rect_max.0));
        let (min_z, max_z) = (rect_min.1.min(rect_max.1), rect_min.1.max(rect_max.1));
        let limit = i64::from(limits::ZONE_RECT_MAX_TILES);
        if i64::from(max_x) - i64::from(min_x) >= limit
            || i64::from(max_z) - i64::from(min_z) >= limit
        {
            return Err(WorldError::EditRejected(EditRejection::ZoneRectTooLarge));
        }
        let mut tiles = Vec::new();
        for z in min_z..=max_z {
            for x in min_x..=max_x {
                self.require_editable_tile(x, z)?;
                if self.bounds().contains_tile(x, z) {
                    tiles.push((x, z));
                }
            }
        }
        let roads = self.road_covered_tiles(&tiles)?;

        let mut chunks = BTreeMap::new();
        for (x, z) in tiles {
            let key = chunk_of(x, z);
            if let std::collections::btree_map::Entry::Vacant(entry) = chunks.entry(key) {
                let (before, data) = self.load_chunk(key)?;
                entry.insert((before, data, Vec::new()));
            }
            let (_, data, values) = chunks.get_mut(&key).expect("chunk was just loaded");
            let index = zone_index(x, z);
            let water = data.water_mask[index / 8] & (1 << (index % 8)) != 0;
            if !water && !roads.contains(&(x, z)) {
                values.push((index, code));
            }
        }
        if chunks.values().all(|(_, _, values)| values.is_empty()) {
            return Err(WorldError::EditRejected(EditRejection::ZoneNothingToPaint));
        }

        let mut density_changes = BTreeSet::new();
        let mut painted = BTreeSet::new();
        let mut placements = BTreeMap::new();
        let mut origins = BTreeSet::new();
        let mut edits = Vec::new();
        for ((cx, cz), (before, mut data, values)) in chunks {
            if values.is_empty() {
                continue;
            }
            if code != 0 {
                self.building_occupancy_mask_with_cache(cx, cz, &mut placements, false)?;
                if let ZoneSection::V1(previous) =
                    decode_zones_section(&data.zones).map_err(invalid)?
                {
                    for &(index, _) in &values {
                        if previous[index] != 0 && previous[index] != code {
                            density_changes.insert((
                                cx * SIDE + index as i32 % SIDE,
                                cz * SIDE + index as i32 / SIDE,
                            ));
                        }
                    }
                }
                painted.extend(values.iter().map(|&(index, _)| {
                    (
                        cx * SIDE + index as i32 % SIDE,
                        cz * SIDE + index as i32 / SIDE,
                    )
                }));
            } else {
                let ZoneSection::V1(previous) =
                    decode_zones_section(&data.zones).map_err(invalid)?
                else {
                    return Err(WorldError::EditRejected(
                        EditRejection::UnsupportedZonesVersion,
                    ));
                };
                for &(index, _) in &values {
                    if previous[index] == 0 {
                        continue;
                    }
                    let x = cx * SIDE + index as i32 % SIDE;
                    let z = cz * SIDE + index as i32 / SIDE;
                    if let Some(building) = self.building_at(x, z)? {
                        if self.growth_asset(&building.asset_id).is_some_and(|asset| {
                            asset.category_zone().is_some() || asset.category.starts_with("filler/")
                        }) {
                            origins.insert(building.origin);
                        }
                    }
                }
            }
            write_zones(&mut data, &values)?.ok_or(WorldError::EditRejected(
                EditRejection::UnsupportedZonesVersion,
            ))?;
            let after = encode_chunk(&data).map_err(invalid)?;
            if before != after {
                edits.push(ChunkEdit {
                    cx,
                    cz,
                    before,
                    after,
                });
            }
        }
        if edits.is_empty() {
            return Ok(Vec::new());
        }
        let mut fillers = Vec::new();
        if let Some((kind, _)) = crate::growth_plan::zone_of(code) {
            for building in placements.values().flatten() {
                if !crate::growth_plan::footprint(building).any(|tile| painted.contains(&tile)) {
                    continue;
                }
                let asset = self.growth_asset(&building.asset_id);
                if self.is_filler(building) {
                    if !asset.is_some_and(|a| a.fills(kind)) {
                        fillers.push(building.clone());
                    }
                } else if asset.and_then(|a| a.category_zone()).map(|z| z.0) != Some(kind) {
                    return Err(WorldError::Building(
                        crate::world::BuildingErrorCode::FootprintOccupied,
                    ));
                }
            }
        }
        self.validate_edit_chunks(&edits)?;
        for edit in &edits {
            let resident = self.is_resident(edit.cx, edit.cz);
            self.put(edit.cx, edit.cz, edit.after.clone())?;
            if !resident {
                self.release(edit.cx, edit.cz);
            }
        }
        let mut changed: BTreeSet<_> = edits.iter().map(|edit| (edit.cx, edit.cz)).collect();
        self.zone_changes.extend(&changed);
        self.push_history(edits);
        for building in placements.values().flatten() {
            for tile in crate::growth_plan::footprint(building) {
                if density_changes.contains(&tile) {
                    self.note_density_change(tile, code);
                }
            }
        }
        self.evict_buildings(&fillers)?;
        for (x, z) in origins {
            changed.extend(self.remove_building(x, z)?);
        }
        Ok(changed.into_iter().collect())
    }

    pub(crate) fn load_chunk(
        &mut self,
        (cx, cz): (i32, i32),
    ) -> Result<(Vec<u8>, ChunkData), WorldError> {
        let resident = self.is_resident(cx, cz);
        let encoded = self.get(cx, cz)?.to_vec();
        if !resident {
            self.release(cx, cz);
        }
        let data = decode_chunk(&encoded).map_err(invalid)?;
        Ok((encoded, data))
    }

    /// Erases zones under `tiles` as part of `edits`; unknown section versions stay untouched.
    pub(crate) fn clear_zones_under(
        &mut self,
        edits: &mut Vec<ChunkEdit>,
        tiles: &BTreeSet<(i32, i32)>,
    ) -> Result<(), WorldError> {
        self.write_zones_under(edits, tiles, 0)
    }

    pub(crate) fn write_zones_under(
        &mut self,
        edits: &mut Vec<ChunkEdit>,
        tiles: &BTreeSet<(i32, i32)>,
        code: u8,
    ) -> Result<(), WorldError> {
        let mut chunks = BTreeMap::<(i32, i32), Vec<(usize, u8)>>::new();
        for &(x, z) in tiles {
            if self.bounds().contains_tile(x, z) {
                chunks
                    .entry(chunk_of(x, z))
                    .or_default()
                    .push((zone_index(x, z), code));
            }
        }
        for ((cx, cz), values) in chunks {
            let position = edits.iter().position(|edit| edit.cx == cx && edit.cz == cz);
            let (before, mut data) = match position {
                Some(index) => {
                    let after = &edits[index].after;
                    (after.clone(), decode_chunk(after).map_err(invalid)?)
                }
                None => self.load_chunk((cx, cz))?,
            };
            let old_zones = data.zones.clone();
            if write_zones(&mut data, &values)?.is_none() || data.zones == old_zones {
                continue;
            }
            let after = encode_chunk(&data).map_err(invalid)?;
            match position {
                Some(index) => edits[index].after = after,
                None => edits.push(ChunkEdit {
                    cx,
                    cz,
                    before,
                    after,
                }),
            }
            self.zone_changes.insert((cx, cz));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::roads::RoadHeightMode;
    use crate::world::{FlatSource, WorldBounds};

    fn world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(
            WorldBounds {
                min_x: 0,
                min_z: 0,
                max_x: 31,
                max_z: 15,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap()
    }

    fn zone_at(world: &mut ChunkWorld<FlatSource>, x: i32, z: i32) -> u8 {
        let (cx, cz) = chunk_of(x, z);
        let chunk = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
        let ZoneSection::V1(codes) = decode_zones_section(&chunk.zones).unwrap() else {
            panic!("zones must use v1");
        };
        codes[zone_index(x, z)]
    }

    #[test]
    fn zone_set_clear_and_history_roundtrip() {
        let mut world = world();
        world
            .set_zone((1, 2), (3, 4), "residential", "medium")
            .unwrap();
        let medium = zones::RESIDENTIAL_MEDIUM as u8;
        assert_eq!(zone_at(&mut world, 3, 4), medium);
        world.undo().unwrap();
        assert_eq!(zone_at(&mut world, 3, 4), 0);
        world.redo().unwrap();
        assert_eq!(zone_at(&mut world, 3, 4), medium);
        world.clear_zone((1, 2), (3, 4)).unwrap();
        assert_eq!(zone_at(&mut world, 3, 4), 0);
    }

    #[test]
    fn water_clears_zone_in_the_same_history_step() {
        let mut world = world();
        world.set_zone((2, 2), (2, 2), "mixed", "one").unwrap();
        world.take_zone_changes();
        world.paint_water(&[(2, 2)], true).unwrap();
        assert_eq!(world.take_zone_changes(), vec![(0, 0)]);
        assert_eq!(zone_at(&mut world, 2, 2), 0);
        world.undo().unwrap();
        assert_eq!(zone_at(&mut world, 2, 2), zones::MIXED as u8);
    }

    #[test]
    fn road_clears_zone_across_chunks_in_the_same_history_step() {
        let mut world = world();
        world.set_zone((12, 4), (20, 6), "office", "low").unwrap();
        world.take_zone_changes();
        world
            .build_road_path(&[(10, 5), (22, 5)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(world.take_zone_changes(), vec![(0, 0), (1, 0)]);
        let office = zones::OFFICE_LOW as u8;
        for x in [12, 15, 16, 20] {
            assert_eq!(zone_at(&mut world, x, 5), 0, "tile {x}");
            assert_eq!(zone_at(&mut world, x, 4), office, "tile {x}");
        }
        world.undo().unwrap();
        assert_eq!(zone_at(&mut world, 16, 5), office);
        world.redo().unwrap();
        assert_eq!(zone_at(&mut world, 16, 5), 0);
    }

    #[test]
    fn zone_painting_skips_roads_and_rejects_bad_rectangles() {
        let mut world = world();
        world.build_roads(&[(2, 2, 0), (3, 2, 0)]).unwrap();
        let code = |result: Result<Vec<(i32, i32)>, WorldError>| {
            result.unwrap_err().rejection().unwrap().0
        };
        assert_eq!(
            code(world.set_zone((2, 2), (3, 2), "logistics", "one")),
            "zone_nothing_to_paint"
        );
        assert_eq!(
            code(world.clear_zone((0, 0), (64, 0))),
            "zone_rect_too_large"
        );
        world.set_zone((2, 2), (4, 2), "logistics", "one").unwrap();
        assert_eq!(zone_at(&mut world, 2, 2), 0);
        assert_eq!(zone_at(&mut world, 4, 2), zones::LOGISTICS as u8);
    }

    #[test]
    fn unknown_zones_version_is_preserved_and_rejects_zone_edits() {
        let mut world = world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.zones = vec![2, 1, 2, 3];
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let error = world
            .set_zone((1, 1), (1, 1), "office", "high")
            .unwrap_err();
        assert_eq!(error.rejection().unwrap().0, "unsupported_zones_version");
        world.build_roads(&[(1, 1, 0)]).unwrap();
        let chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert_eq!(chunk.zones, vec![2, 1, 2, 3]);
    }
}
