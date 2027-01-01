//! Building placement, removal and lookup in chunk data, with footprint validation.
use std::collections::{BTreeMap, BTreeSet};

use world_format::{
    decode_buildings_section, decode_chunk, encode_buildings_section, encode_chunk,
    valid_building_asset_id, BuildingInstance, BuildingSection, ChunkData, CHUNK_SIDE,
};

use crate::constants::{building, terrain};
use crate::terrain_edit::ChunkEdit;
use crate::vegetation::prepare_suppression;
use crate::world::{BuildingErrorCode, ChunkSource, ChunkWorld, EditRejection, WorldError};

const SIDE: i32 = CHUNK_SIDE as i32;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacedBuilding {
    pub asset_id: String,
    pub origin: (i32, i32),
    pub size: (u8, u8),
    pub rotation: u8,
    pub base_height: i16,
    pub flags: u8,
}

impl PlacedBuilding {
    /// The building as `building.info` reports it. `size` is at rotation 0.
    pub fn info_json(&self) -> String {
        self.info_value().to_string()
    }
    pub(crate) fn info_value(&self) -> serde_json::Value {
        serde_json::json!({
            "origin": [self.origin.0, self.origin.1],
            "assetId": self.asset_id,
            "size": [self.size.0, self.size.1],
            "rotation": self.rotation,
            "baseHeight": self.base_height,
            "auto": self.flags & building::AUTO_FLAG as u8 != 0,
        })
    }

    pub(crate) fn dimensions(&self) -> (i32, i32) {
        let (width, depth) = self.size;
        if self.rotation % 2 == 0 {
            (i32::from(width), i32::from(depth))
        } else {
            (i32::from(depth), i32::from(width))
        }
    }

    fn tiles(&self) -> Result<Vec<(i32, i32)>, WorldError> {
        let (width, depth) = self.dimensions();
        let mut tiles = Vec::new();
        for dz in 0..depth {
            for dx in 0..width {
                let x = self
                    .origin
                    .0
                    .checked_add(dx)
                    .ok_or(WorldError::Building(BuildingErrorCode::OutsideWorld))?;
                let z = self
                    .origin
                    .1
                    .checked_add(dz)
                    .ok_or(WorldError::Building(BuildingErrorCode::OutsideWorld))?;
                tiles.push((x, z));
            }
        }
        Ok(tiles)
    }
}

fn chunk_of(x: i32, z: i32) -> (i32, i32) {
    (x.div_euclid(SIDE), z.div_euclid(SIDE))
}

fn tile_index(x: i32, z: i32) -> usize {
    (z.rem_euclid(SIDE) * SIDE + x.rem_euclid(SIDE)) as usize
}

fn section(data: &ChunkData) -> Result<(Vec<String>, Vec<BuildingInstance>), WorldError> {
    match decode_buildings_section(&data.buildings)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?
    {
        BuildingSection::V1 { ids, instances } => Ok((ids, instances)),
        BuildingSection::Unknown(_) => {
            Err(WorldError::Building(BuildingErrorCode::UnsupportedVersion))
        }
    }
}

fn placements(cx: i32, cz: i32, data: &ChunkData) -> Result<Vec<PlacedBuilding>, WorldError> {
    let (ids, instances) = section(data)?;
    Ok(instances
        .into_iter()
        .map(|instance| PlacedBuilding {
            asset_id: ids[usize::from(instance.id_index)].clone(),
            origin: (
                cx * SIDE + i32::from(instance.x),
                cz * SIDE + i32::from(instance.z),
            ),
            size: (instance.width, instance.depth),
            rotation: instance.rotation,
            base_height: instance.base_height,
            flags: instance.flags,
        })
        .collect())
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn building_occupancy_mask(&mut self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
        self.building_occupancy_mask_with_cache(cx, cz, &mut BTreeMap::new(), false)
    }

    /// `ignore_fillers` answers whether player construction is blocked rather than what stands there.
    pub(crate) fn building_occupancy_mask_with_cache(
        &mut self,
        cx: i32,
        cz: i32,
        placements_by_chunk: &mut BTreeMap<(i32, i32), Vec<PlacedBuilding>>,
        ignore_fillers: bool,
    ) -> Result<Vec<u8>, WorldError> {
        let bounds = self.bounds();
        if !bounds.contains_chunk(cx, cz) {
            return Err(WorldError::OutsideWorld(cx, cz));
        }
        let x0 = i64::from(cx) * i64::from(SIDE);
        let z0 = i64::from(cz) * i64::from(SIDE);
        let min_x =
            (x0 - i64::from(building::MAX_FOOTPRINT_TILES) + 1).max(i64::from(bounds.min_x));
        let min_z =
            (z0 - i64::from(building::MAX_FOOTPRINT_TILES) + 1).max(i64::from(bounds.min_z));
        let max_x = (x0 + i64::from(SIDE) - 1).min(i64::from(bounds.max_x));
        let max_z = (z0 + i64::from(SIDE) - 1).min(i64::from(bounds.max_z));
        let mut mask = vec![0u8; world_format::WATER_MASK_BYTES];
        for source_z in min_z.div_euclid(i64::from(SIDE))..=max_z.div_euclid(i64::from(SIDE)) {
            for source_x in min_x.div_euclid(i64::from(SIDE))..=max_x.div_euclid(i64::from(SIDE)) {
                let source_x = source_x as i32;
                let source_z = source_z as i32;
                let key = (source_x, source_z);
                if let std::collections::btree_map::Entry::Vacant(entry) =
                    placements_by_chunk.entry(key)
                {
                    let resident = self.is_resident(source_x, source_z);
                    let bytes = self.get(source_x, source_z)?.to_vec();
                    if !resident {
                        self.release(source_x, source_z);
                    }
                    let data = decode_chunk(&bytes)
                        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                    entry.insert(placements(source_x, source_z, &data)?);
                }
                for placed in &placements_by_chunk[&key] {
                    if ignore_fillers && self.is_filler(placed) {
                        continue;
                    }
                    for (x, z) in placed.tiles()? {
                        if chunk_of(x, z) == (cx, cz) && bounds.contains_tile(x, z) {
                            let index = tile_index(x, z);
                            mask[index / u8::BITS as usize] |= 1 << (index % u8::BITS as usize);
                        }
                    }
                }
            }
        }
        Ok(mask)
    }

    pub fn building_at(&mut self, x: i32, z: i32) -> Result<Option<PlacedBuilding>, WorldError> {
        let bounds = self.bounds();
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::Building(BuildingErrorCode::OutsideWorld));
        }
        let min_x = (i64::from(x) - i64::from(building::MAX_FOOTPRINT_TILES) + 1)
            .max(i64::from(bounds.min_x));
        let min_z = (i64::from(z) - i64::from(building::MAX_FOOTPRINT_TILES) + 1)
            .max(i64::from(bounds.min_z));
        let mut found = None;
        for cz in (min_z as i32).div_euclid(SIDE)..=z.div_euclid(SIDE) {
            for cx in (min_x as i32).div_euclid(SIDE)..=x.div_euclid(SIDE) {
                let resident = self.is_resident(cx, cz);
                let bytes = self.get(cx, cz)?.to_vec();
                if !resident {
                    self.release(cx, cz);
                }
                let data = decode_chunk(&bytes)
                    .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                for placed in placements(cx, cz, &data)? {
                    let (width, depth) = placed.dimensions();
                    if i64::from(x) >= i64::from(placed.origin.0)
                        && i64::from(x) < i64::from(placed.origin.0) + i64::from(width)
                        && i64::from(z) >= i64::from(placed.origin.1)
                        && i64::from(z) < i64::from(placed.origin.1) + i64::from(depth)
                        && found.replace(placed).is_some()
                    {
                        return Err(WorldError::InvalidChunk("overlapping buildings".into()));
                    }
                }
            }
        }
        Ok(found)
    }

    pub fn preview_building(
        &mut self,
        asset_id: &str,
        size: (u8, u8),
        origin: (i32, i32),
        rotation: u8,
    ) -> Result<PlacedBuilding, WorldError> {
        if !valid_building_asset_id(asset_id)
            || size.0 == 0
            || size.1 == 0
            || i32::from(size.0) > building::MAX_FOOTPRINT_TILES
            || i32::from(size.1) > building::MAX_FOOTPRINT_TILES
            || rotation > 3
        {
            return Err(WorldError::EditRejected(EditRejection::InvalidBuilding));
        }
        let mut placed = PlacedBuilding {
            asset_id: asset_id.to_owned(),
            origin,
            size,
            rotation,
            base_height: 0,
            flags: 0,
        };
        let tiles = placed.tiles()?;
        let mut chunks = BTreeSet::new();
        for &(x, z) in &tiles {
            if !self.bounds().contains_tile(x, z) {
                return Err(WorldError::Building(BuildingErrorCode::OutsideWorld));
            }
            self.require_editable_tile(x, z)?;
            chunks.insert(chunk_of(x, z));
        }
        if chunks.iter().any(|&(cx, cz)| !self.is_resident(cx, cz)) {
            return Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded));
        }
        let mut min_height = i16::MAX;
        let mut max_height = i16::MIN;
        for &(x, z) in &tiles {
            if self
                .building_at(x, z)?
                .is_some_and(|other| !self.is_filler(&other))
            {
                return Err(WorldError::Building(BuildingErrorCode::FootprintOccupied));
            }
            if !self.road_pieces_at(x, z)?.is_empty() {
                return Err(WorldError::Building(BuildingErrorCode::RoadOnFootprint));
            }
            let (cx, cz) = chunk_of(x, z);
            let data = decode_chunk(self.get(cx, cz)?)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let index = tile_index(x, z);
            if data.water_mask[index / u8::BITS as usize] & (1 << (index % u8::BITS as usize)) != 0
            {
                return Err(WorldError::Building(BuildingErrorCode::WaterOnFootprint));
            }
            let offset = index * terrain::CORNERS_PER_TILE as usize;
            for &height in &data.heights[offset..offset + terrain::CORNERS_PER_TILE as usize] {
                min_height = min_height.min(height);
                max_height = max_height.max(height);
            }
        }
        if i32::from(max_height) - i32::from(min_height)
            > terrain::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS
        {
            return Err(WorldError::Building(BuildingErrorCode::TerraceNotSupported));
        }
        placed.base_height = max_height;
        let (cx, cz) = chunk_of(origin.0, origin.1);
        let data = decode_chunk(self.get(cx, cz)?)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let (ids, instances) = section(&data)?;
        if instances.len() >= building::MAX_BUILDINGS_PER_CHUNK as usize {
            return Err(WorldError::EditRejected(EditRejection::TooManyBuildings));
        }
        if !ids.iter().any(|id| id == asset_id) && ids.len() >= u16::MAX as usize {
            return Err(WorldError::EditRejected(
                EditRejection::TooManyBuildingTypes,
            ));
        }
        Ok(placed)
    }

    pub fn place_building(
        &mut self,
        asset_id: &str,
        size: (u8, u8),
        origin: (i32, i32),
        rotation: u8,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let placed = self.preview_building(asset_id, size, origin, rotation)?;
        let tiles = placed.tiles()?;
        let chunks: BTreeSet<_> = tiles.iter().map(|&(x, z)| chunk_of(x, z)).collect();
        // Nature on the footprint is cleared in the same history step as the building.
        let mut edits = prepare_suppression(self, &tiles)?;
        if let Some(asset) = self.growth_asset(asset_id) {
            let code = asset
                .category_zone()
                .map_or(0, crate::growth_plan::zone_code);
            self.write_zones_under(&mut edits, &tiles.iter().copied().collect(), code)?;
        }
        let (cx, cz) = chunk_of(origin.0, origin.1);
        let origin_edit = edits.iter().position(|edit| edit.cx == cx && edit.cz == cz);
        let before = self.get(cx, cz)?.to_vec();
        let base = origin_edit.map_or_else(|| before.clone(), |index| edits[index].after.clone());
        let mut data =
            decode_chunk(&base).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let (mut ids, mut instances) = section(&data)?;
        if instances.len() >= building::MAX_BUILDINGS_PER_CHUNK as usize {
            return Err(WorldError::EditRejected(EditRejection::TooManyBuildings));
        }
        let id_index = match ids.iter().position(|id| id == asset_id) {
            Some(index) => index,
            None => {
                ids.push(asset_id.to_owned());
                ids.len() - 1
            }
        };
        instances.push(BuildingInstance {
            id_index: u16::try_from(id_index)
                .map_err(|_| WorldError::EditRejected(EditRejection::TooManyBuildingTypes))?,
            x: origin.0.rem_euclid(SIDE) as u8,
            z: origin.1.rem_euclid(SIDE) as u8,
            width: size.0,
            depth: size.1,
            rotation,
            base_height: placed.base_height,
            flags: 0,
        });
        data.buildings = encode_buildings_section(&BuildingSection::V1 { ids, instances })
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let after =
            encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        match origin_edit {
            Some(index) => edits[index].after = after,
            None => edits.push(ChunkEdit {
                cx,
                cz,
                before,
                after,
            }),
        }
        for edit in &edits {
            self.put(edit.cx, edit.cz, edit.after.clone())?;
        }
        self.push_history(edits);
        Ok(chunks.into_iter().collect())
    }

    pub fn remove_building(&mut self, x: i32, z: i32) -> Result<Vec<(i32, i32)>, WorldError> {
        if !self.bounds().contains_tile(x, z) {
            return Err(WorldError::Building(BuildingErrorCode::OutsideWorld));
        }
        self.require_editable_tile(x, z)?;
        let Some(placed) = self.building_at(x, z)? else {
            return Ok(Vec::new());
        };
        let tiles = placed.tiles()?;
        for &(x, z) in &tiles {
            self.require_editable_tile(x, z)?;
        }
        let chunks: BTreeSet<_> = tiles.iter().map(|&(x, z)| chunk_of(x, z)).collect();
        if chunks.iter().any(|&(cx, cz)| !self.is_resident(cx, cz)) {
            return Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded));
        }
        for &(tx, tz) in &tiles {
            if self.building_at(tx, tz)?.as_ref() != Some(&placed) {
                return Err(WorldError::InvalidChunk(
                    "inconsistent building footprint".into(),
                ));
            }
        }
        let (cx, cz) = chunk_of(placed.origin.0, placed.origin.1);
        let before = self.get(cx, cz)?.to_vec();
        let mut data =
            decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let (mut ids, mut instances) = section(&data)?;
        let removed_id = instances
            .iter()
            .find(|entry| {
                entry.x == placed.origin.0.rem_euclid(SIDE) as u8
                    && entry.z == placed.origin.1.rem_euclid(SIDE) as u8
            })
            .ok_or_else(|| WorldError::InvalidChunk("building origin missing".into()))?
            .id_index;
        instances.retain(|entry| {
            entry.x != placed.origin.0.rem_euclid(SIDE) as u8
                || entry.z != placed.origin.1.rem_euclid(SIDE) as u8
        });
        if !instances.iter().any(|entry| entry.id_index == removed_id) {
            ids.remove(usize::from(removed_id));
            for entry in &mut instances {
                if entry.id_index > removed_id {
                    entry.id_index -= 1;
                }
            }
        }
        data.buildings = encode_buildings_section(&BuildingSection::V1 { ids, instances })
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let after =
            encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        self.put(cx, cz, after.clone())?;
        self.note_player_removal(&placed);
        self.push_history(vec![ChunkEdit {
            cx,
            cz,
            before,
            after,
        }]);
        Ok(chunks.into_iter().collect())
    }
}

pub(crate) fn changed_building_chunks(
    bounds: crate::world::WorldBounds,
    cx: i32,
    cz: i32,
    before: &ChunkData,
    after: &ChunkData,
) -> Result<BTreeSet<(i32, i32)>, WorldError> {
    let mut changed = BTreeSet::new();
    if before.buildings == after.buildings {
        return Ok(changed);
    }
    for placed in placements(cx, cz, before)?
        .into_iter()
        .chain(placements(cx, cz, after)?)
    {
        for (x, z) in placed.tiles()? {
            if bounds.contains_tile(x, z) {
                changed.insert(chunk_of(x, z));
            }
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{FlatSource, WorldBounds};

    fn world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(
            WorldBounds {
                min_x: -32,
                min_z: -32,
                max_x: 31,
                max_z: 31,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn rotations_cross_negative_chunk_boundaries_and_restore_history() {
        for rotation in 0..4 {
            let mut world = world();
            for cz in [-1, 0] {
                for cx in [-1, 0] {
                    world.get(cx, cz).unwrap();
                }
            }
            let changed = world
                .place_building("core:building/test", (3, 2), (-1, -1), rotation)
                .unwrap();
            assert_eq!(changed.len(), 4);
            let (width, depth) = if rotation % 2 == 0 { (3, 2) } else { (2, 3) };
            for z in -1..-1 + depth {
                for x in -1..-1 + width {
                    assert_eq!(world.building_at(x, z).unwrap().unwrap().origin, (-1, -1));
                    let mask = world
                        .building_occupancy_mask(x.div_euclid(SIDE), z.div_euclid(SIDE))
                        .unwrap();
                    let index = tile_index(x, z);
                    assert_ne!(mask[index / 8] & (1 << (index % 8)), 0);
                }
            }
            world.release(-1, -1);
            assert!(world.building_at(0, 0).unwrap().is_some());
            let info = world.building_at(0, 0).unwrap().unwrap().info_json();
            assert!(info.contains("\"origin\":[-1,-1]"), "{info}");
            assert!(info.contains("\"size\":[3,2]"), "{info}");
            assert!(info.contains("\"auto\":false"), "{info}");
            world.get(-1, -1).unwrap();
            world.remove_building(0, 0).unwrap();
            assert!(world.building_at(0, 0).unwrap().is_none());
            assert_eq!(world.undo().unwrap().len(), 4);
            assert!(world.building_at(0, 0).unwrap().is_some());
            assert_eq!(world.redo().unwrap().len(), 4);
            assert!(world.building_at(0, 0).unwrap().is_none());
        }
    }

    #[test]
    fn largest_footprint_reaches_two_chunks_from_its_origin_chunk() {
        let mut world = world();
        for cz in -2..=0 {
            for cx in -2..=0 {
                world.get(cx, cz).unwrap();
            }
        }
        let changed = world
            .place_building("core:building/test", (20, 20), (-17, -17), 0)
            .unwrap();
        assert_eq!(changed.len(), 9);
        world.release(-2, -2);
        assert_eq!(world.building_at(2, 2).unwrap().unwrap().origin, (-17, -17));
        let mask = world.building_occupancy_mask(0, 0).unwrap();
        let index = tile_index(2, 2);
        assert_ne!(mask[index / 8] & (1 << (index % 8)), 0);
        assert!(world.building_at(3, 2).unwrap().is_none());
        world.get(-2, -2).unwrap();
        world.remove_building(2, 2).unwrap();
        assert!(world.building_at(2, 2).unwrap().is_none());
    }

    #[test]
    fn placement_clears_nature_on_the_footprint_in_one_history_step() {
        let mut world = world();
        for cz in [-1, 0] {
            for cx in [-1, 0] {
                world.get(cx, cz).unwrap();
            }
        }
        let suppressed = |world: &mut ChunkWorld<FlatSource>, x: i32, z: i32| {
            let data =
                decode_chunk(world.get(x.div_euclid(SIDE), z.div_euclid(SIDE)).unwrap()).unwrap();
            let index = tile_index(x, z);
            data.vegetation_suppression[index / 8] & (1 << (index % 8)) != 0
        };
        world
            .place_building("core:building/test", (3, 2), (-1, -1), 0)
            .unwrap();
        for z in -1..1 {
            for x in -1..2 {
                assert!(suppressed(&mut world, x, z));
            }
        }
        assert!(!suppressed(&mut world, 2, 0));
        assert!(!suppressed(&mut world, -2, -1));
        world.undo().unwrap();
        assert!(world.building_at(0, 0).unwrap().is_none());
        assert!(!suppressed(&mut world, -1, -1));
        assert!(!suppressed(&mut world, 1, 0));
        world.redo().unwrap();
        assert!(world.building_at(0, 0).unwrap().is_some());
        assert!(suppressed(&mut world, 1, 0));
        world.remove_building(0, 0).unwrap();
        assert!(suppressed(&mut world, -1, -1));
    }

    #[test]
    fn preview_does_not_change_chunks_or_history_and_matches_placement() {
        let mut world = world();
        world.get(0, 0).unwrap();
        let before = world.get(0, 0).unwrap().to_vec();
        let preview = world
            .preview_building("core:building/test", (2, 1), (0, 0), 0)
            .unwrap();
        assert_eq!(before, world.get(0, 0).unwrap());
        assert!(!world.can_undo());
        world
            .place_building("core:building/test", (2, 1), (0, 0), 0)
            .unwrap();
        assert_eq!(world.building_at(0, 0).unwrap().unwrap(), preview);
        assert_eq!(
            world.preview_building("core:building/test", (1, 1), (0, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::FootprintOccupied))
        );
    }

    #[test]
    fn placement_is_atomic_for_unloaded_water_roads_and_existing_buildings() {
        let mut world = world();
        world.get(-1, 0).unwrap();
        assert_eq!(
            world.preview_building("core:building/test", (2, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded))
        );
        assert_eq!(
            world.place_building("core:building/test", (2, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded))
        );
        world.get(0, 0).unwrap();
        world.paint_water(&[(0, 0)], true).unwrap();
        assert_eq!(
            world.preview_building("core:building/test", (2, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::WaterOnFootprint))
        );
        assert_eq!(
            world.place_building("core:building/test", (2, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::WaterOnFootprint))
        );
        world.paint_water(&[(0, 0)], false).unwrap();
        world.build_roads(&[(0, 0, 0)]).unwrap();
        assert_eq!(
            world.preview_building("core:building/test", (2, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::RoadOnFootprint))
        );
        assert_eq!(
            world.place_building("core:building/test", (2, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::RoadOnFootprint))
        );
        world.remove_roads(&[(0, 0)]).unwrap();
        world
            .place_building("core:building/test", (2, 1), (-1, 0), 0)
            .unwrap();
        assert_eq!(
            world.place_building("core:building/test", (1, 1), (0, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::FootprintOccupied))
        );
        assert_eq!(world.building_at(-1, 0).unwrap().unwrap().size, (2, 1));
        assert_eq!(
            world.paint_water(&[(1, 0), (0, 0)], true),
            Err(WorldError::Building(BuildingErrorCode::FootprintOccupied))
        );
        assert_eq!(
            decode_chunk(world.get(0, 0).unwrap()).unwrap().water_mask[0] & 2,
            0
        );
        assert_eq!(
            world.build_roads(&[(0, 0, 0)]),
            Err(WorldError::Building(BuildingErrorCode::FootprintOccupied))
        );
        assert_eq!(
            world.place_road_pieces(&[crate::roads::PlacedRoad {
                id: "core:street/straight".into(),
                x: 0,
                z: 0,
                rot_mirror: 0,
                base_height: 0,
                flags: 0,
                regional_id: 0,
                overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
            }]),
            Err(WorldError::Building(BuildingErrorCode::FootprintOccupied))
        );
        assert!(world.road_pieces_at(0, 0).unwrap().is_empty());
        let preview = world
            .preview_road(
                &[(0, 0)],
                "street",
                crate::roads::RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "footprint_occupied");
        assert_eq!(
            world.place_building("core:building/test", (1, 1), (32, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::OutsideWorld))
        );
    }

    #[test]
    fn unknown_versions_preserve_bytes_and_block_building_operations() {
        let mut world = world();
        let bytes = world.get(0, 0).unwrap().to_vec();
        let mut chunk = decode_chunk(&bytes).unwrap();
        chunk.buildings = vec![2, 17, 99];
        let unknown = encode_chunk(&chunk).unwrap();
        world.put(0, 0, unknown.clone()).unwrap();
        assert_eq!(world.get(0, 0).unwrap(), unknown);
        assert_eq!(
            world.building_at(0, 0),
            Err(WorldError::Building(BuildingErrorCode::UnsupportedVersion))
        );
        assert_eq!(
            world.place_building("core:building/test", (1, 1), (0, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::UnsupportedVersion))
        );
        assert_eq!(world.get(0, 0).unwrap(), unknown);
    }

    #[test]
    fn extreme_coordinates_do_not_overflow() {
        for origin in [i32::MIN, i32::MAX] {
            let bounds = WorldBounds {
                min_x: origin,
                min_z: origin,
                max_x: origin,
                max_z: origin,
            };
            let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
            let chunk = chunk_of(origin, origin);
            world.get(chunk.0, chunk.1).unwrap();
            world
                .place_building("core:building/test", (1, 1), (origin, origin), 0)
                .unwrap();
            assert!(world.building_at(origin, origin).unwrap().is_some());
            assert!(world.building_occupancy_mask(chunk.0, chunk.1).is_ok());
            if origin == i32::MAX {
                assert_eq!(
                    world.place_building("core:building/test", (2, 1), (origin, origin), 0),
                    Err(WorldError::Building(BuildingErrorCode::OutsideWorld))
                );
            }
        }
    }

    #[test]
    fn masks_are_independent_of_chunk_load_order() {
        let chunks = [(-1, -1), (-1, 0), (0, -1), (0, 0)];
        let mut world = world();
        for &(cx, cz) in &chunks {
            world.get(cx, cz).unwrap();
        }
        world
            .place_building("core:building/test", (3, 2), (-1, -1), 1)
            .unwrap();
        let expected: Vec<_> = chunks
            .iter()
            .map(|&(cx, cz)| world.building_occupancy_mask(cx, cz).unwrap())
            .collect();
        for &(cx, cz) in &chunks {
            world.release(cx, cz);
        }
        for &(cx, cz) in chunks.iter().rev() {
            world.get(cx, cz).unwrap();
        }
        for (index, &(cx, cz)) in chunks.iter().enumerate() {
            assert_eq!(
                world.building_occupancy_mask(cx, cz).unwrap(),
                expected[index]
            );
        }
    }

    #[test]
    fn building_rejects_a_partial_road_at_any_height() {
        let mut world = world();
        world.get(-1, 0).unwrap();
        world
            .place_road_pieces(&[crate::roads::PlacedRoad {
                id: "core:test_triangle/north_east_half".into(),
                x: -1,
                z: 0,
                rot_mirror: 0,
                base_height: 2,
                flags: 0,
                regional_id: 0,
                overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
            }])
            .unwrap();
        assert_eq!(
            world.place_building("core:building/test", (1, 1), (-1, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::RoadOnFootprint))
        );
    }

    #[test]
    fn terrain_height_limit_and_id_table_survive_removal() {
        let mut world = world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.heights[4..8].fill(2);
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        assert_eq!(
            world.place_building("core:building/a", (2, 1), (0, 0), 0),
            Err(WorldError::Building(BuildingErrorCode::TerraceNotSupported))
        );
        chunk.heights[4..8].fill(0);
        chunk.heights[0] = 1;
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        world
            .place_building("core:building/a", (1, 1), (0, 0), 0)
            .unwrap();
        assert_eq!(world.building_at(0, 0).unwrap().unwrap().base_height, 1);
        world
            .place_building("core:building/b", (1, 1), (1, 0), 0)
            .unwrap();
        world.remove_building(0, 0).unwrap();
        assert_eq!(
            world.building_at(1, 0).unwrap().unwrap().asset_id,
            "core:building/b"
        );
        world.undo().unwrap();
        assert_eq!(
            world.building_at(0, 0).unwrap().unwrap().asset_id,
            "core:building/a"
        );
    }

    #[test]
    fn preview_rejects_a_new_type_when_the_id_table_is_full() {
        let mut world = world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.buildings = encode_buildings_section(&BuildingSection::V1 {
            ids: vec!["core:building/old".to_owned(); u16::MAX as usize],
            instances: Vec::new(),
        })
        .unwrap();
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        assert!(world
            .preview_building("core:building/old", (1, 1), (0, 0), 0)
            .is_ok());
        assert_eq!(
            world.preview_building("core:building/new", (1, 1), (0, 0), 0),
            Err(WorldError::EditRejected(
                EditRejection::TooManyBuildingTypes
            ))
        );
    }
}
