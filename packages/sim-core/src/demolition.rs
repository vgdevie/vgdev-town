//! Area demolition of roads, buildings, manual props and edge overrides.
use std::collections::BTreeSet;

use serde::Serialize;
use world_format::{decode_chunk, encode_chunk, EdgeSide, CHUNK_SIDE};

use crate::buildings::PlacedBuilding;
use crate::layers::TileLayer;
use crate::props::remove_manual_props_in_chunk;
use crate::terrain_edit::ChunkEdit;
use crate::world::{BuildingErrorCode, ChunkSource, ChunkWorld, EditRejection, WorldError};

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DemolitionCounts {
    pub road_pieces: usize,
    pub buildings: usize,
    pub props: usize,
    pub markers: usize,
    pub edge_overrides: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DemolitionResult {
    pub changed_chunks: Vec<(i32, i32)>,
    pub removed: DemolitionCounts,
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub(crate) fn demolish_area(
        &mut self,
        min: (i32, i32),
        max: (i32, i32),
        layer: TileLayer,
    ) -> Result<DemolitionResult, WorldError> {
        let bounds = self.bounds();
        if min.0 > max.0 || min.1 > max.1 {
            return Err(WorldError::InvalidEdit(
                "demolition area minimum exceeds maximum".into(),
            ));
        }
        self.require_editable_tile(min.0, min.1)?;
        self.require_editable_tile(max.0, max.1)?;
        if !bounds.contains_tile(min.0, min.1) || !bounds.contains_tile(max.0, max.1) {
            return Err(WorldError::Building(BuildingErrorCode::OutsideWorld));
        }
        let width = i64::from(max.0) - i64::from(min.0) + 1;
        let height = i64::from(max.1) - i64::from(min.1) + 1;
        let area_size = width.checked_mul(height).ok_or(WorldError::EditRejected(
            EditRejection::DemolishAreaTooLarge,
        ))?;
        if area_size > i64::from(crate::constants::build_tools::DEMOLISH_MAX_TILES) {
            return Err(WorldError::EditRejected(
                EditRejection::DemolishAreaTooLarge,
            ));
        }

        let tiles = area_tiles(min, max, area_size as usize);
        let (min_cx, min_cz) = chunk_of(min);
        let (max_cx, max_cz) = chunk_of(max);
        let chunk_keys = (min_cx..=max_cx)
            .flat_map(|cx| (min_cz..=max_cz).map(move |cz| (cx, cz)))
            .collect::<Vec<_>>();
        for &(cx, cz) in &chunk_keys {
            if !self.is_resident(cx, cz) {
                return Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded));
            }
        }

        self.apply_atomic_edit(|world| {
            let mut changed_chunks = BTreeSet::new();
            let mut removed = DemolitionCounts::default();

            let (road_chunks, road_pieces) = world.remove_roads_in_layer(&tiles, layer)?;
            changed_chunks.extend(road_chunks);
            removed.road_pieces = road_pieces;

            let buildings = collect_buildings(world, &tiles)?;
            for building in &buildings {
                changed_chunks.extend(world.remove_building(building.origin.0, building.origin.1)?);
            }
            removed.buildings = buildings.len();

            let (props, prop_chunks) = remove_manual_props(world, min, max, &chunk_keys)?;
            removed.props = props;
            changed_chunks.extend(prop_chunks);

            changed_chunks.extend(world.clear_procedural_trees(&tiles)?);

            let markers = world
                .trip_markers()
                .into_iter()
                .filter(|marker| {
                    marker.x >= min.0 && marker.x <= max.0 && marker.z >= min.1 && marker.z <= max.1
                })
                .collect::<Vec<_>>();
            for marker in &markers {
                changed_chunks.extend(world.remove_trip_marker(marker.x, marker.z)?);
            }
            removed.markers = markers.len();

            let (overrides, override_chunks) = remove_edge_overrides(world, min, max, &chunk_keys)?;
            removed.edge_overrides = overrides;
            changed_chunks.extend(override_chunks);

            Ok(DemolitionResult {
                changed_chunks: changed_chunks.into_iter().collect(),
                removed,
            })
        })
    }
}

fn area_tiles(min: (i32, i32), max: (i32, i32), capacity: usize) -> Vec<(i32, i32)> {
    let mut tiles = Vec::with_capacity(capacity);
    for z in min.1..=max.1 {
        for x in min.0..=max.0 {
            tiles.push((x, z));
        }
    }
    tiles
}

fn chunk_of(tile: (i32, i32)) -> (i32, i32) {
    (
        tile.0.div_euclid(CHUNK_SIDE as i32),
        tile.1.div_euclid(CHUNK_SIDE as i32),
    )
}

fn collect_buildings<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
) -> Result<Vec<PlacedBuilding>, WorldError> {
    let mut buildings = Vec::new();
    for &(x, z) in tiles {
        if let Some(building) = world.building_at(x, z)? {
            if !buildings.contains(&building) {
                buildings.push(building);
            }
        }
    }
    Ok(buildings)
}

fn remove_manual_props<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    min: (i32, i32),
    max: (i32, i32),
    chunks: &[(i32, i32)],
) -> Result<(usize, BTreeSet<(i32, i32)>), WorldError> {
    let side = CHUNK_SIDE as i32;
    let mut removed = 0;
    let mut changed_chunks = BTreeSet::new();
    for &(cx, cz) in chunks {
        let origin_x = i64::from(cx) * i64::from(side);
        let origin_z = i64::from(cz) * i64::from(side);
        let local_min = (
            u8::try_from((i64::from(min.0).max(origin_x) - origin_x) as i32)
                .expect("local x is within a chunk"),
            u8::try_from((i64::from(min.1).max(origin_z) - origin_z) as i32)
                .expect("local z is within a chunk"),
        );
        let local_max = (
            u8::try_from((i64::from(max.0).min(origin_x + i64::from(side) - 1) - origin_x) as i32)
                .expect("local x is within a chunk"),
            u8::try_from((i64::from(max.1).min(origin_z + i64::from(side) - 1) - origin_z) as i32)
                .expect("local z is within a chunk"),
        );
        let before = world.get(cx, cz)?.to_vec();
        let mut chunk =
            decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let removed_here = remove_manual_props_in_chunk(&mut chunk, local_min, local_max)?;
        if removed_here == 0 {
            continue;
        }
        let after =
            encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        world.put(cx, cz, after.clone())?;
        world.push_history(vec![ChunkEdit {
            cx,
            cz,
            before,
            after,
        }]);
        removed += removed_here;
        changed_chunks.insert((cx, cz));
    }
    Ok((removed, changed_chunks))
}

fn remove_edge_overrides<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    min: (i32, i32),
    max: (i32, i32),
    chunks: &[(i32, i32)],
) -> Result<(usize, BTreeSet<(i32, i32)>), WorldError> {
    let side = CHUNK_SIDE as i32;
    let mut removed = 0;
    let mut changed_chunks = BTreeSet::new();
    for &(cx, cz) in chunks {
        let before = world.get(cx, cz)?.to_vec();
        let mut chunk =
            decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let origin_x = cx * side;
        let origin_z = cz * side;
        let previous = chunk.edge_overrides.len();
        chunk.edge_overrides.retain(|entry| {
            let x = origin_x + i32::from(entry.tile_index % CHUNK_SIDE as u16);
            let z = origin_z + i32::from(entry.tile_index / CHUNK_SIDE as u16);
            let neighbor = match entry.side {
                EdgeSide::North => z.checked_add(1).map(|z| (x, z)),
                EdgeSide::East => x.checked_add(1).map(|x| (x, z)),
                EdgeSide::South => z.checked_sub(1).map(|z| (x, z)),
                EdgeSide::West => x.checked_sub(1).map(|x| (x, z)),
            };
            let Some((neighbor_x, neighbor_z)) = neighbor else {
                return true;
            };
            !(x >= min.0
                && x <= max.0
                && z >= min.1
                && z <= max.1
                && neighbor_x >= min.0
                && neighbor_x <= max.0
                && neighbor_z >= min.1
                && neighbor_z <= max.1)
        });
        let removed_here = previous - chunk.edge_overrides.len();
        if removed_here == 0 {
            continue;
        }
        let after =
            encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        world.put(cx, cz, after.clone())?;
        world.push_history(vec![ChunkEdit {
            cx,
            cz,
            before,
            after,
        }]);
        removed += removed_here;
        changed_chunks.insert((cx, cz));
    }
    Ok((removed, changed_chunks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::roads::PlacedRoad;
    use crate::world::{FlatSource, WorldBounds};
    use world_format::{
        decode_manual_props, encode_manual_props, EdgeOverride, EdgeWallType, ManualProp,
        ManualProps, TripMarker, TripMarkerKind,
    };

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

    #[test]
    fn area_removal_is_atomic_across_roads_buildings_props_trees_markers_and_walls() {
        let mut world = world();
        world.get(0, 0).unwrap();
        world.get(1, 0).unwrap();
        world
            .build_road_path(
                &[(15, 2), (18, 2)],
                "street",
                crate::roads::RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        world
            .place_building("core:building/test", (4, 2), (14, 0), 0)
            .unwrap();
        world
            .place_trip_marker(TripMarker {
                x: 18,
                z: 3,
                kind: TripMarkerKind::Home,
                size: 2,
            })
            .unwrap();

        let mut chunk = decode_chunk(world.get(1, 0).unwrap()).unwrap();
        chunk.manual_props = encode_manual_props(&ManualProps::V1(vec![ManualProp {
            asset_id: "core:prop/tree".into(),
            x: 2,
            z: 1,
            cell_x: 0,
            cell_z: 0,
            rotation: 0,
        }]))
        .unwrap();
        let edge_index = CHUNK_SIDE as u16;
        chunk.edges[usize::from(edge_index)] |= (crate::constants::terrain::EDGE_RETAINING_WALL
            as u8)
            << (EdgeSide::East as usize * crate::constants::terrain::EDGE_BITS_PER_SIDE as usize);
        chunk.edge_overrides.push(EdgeOverride {
            tile_index: edge_index,
            side: EdgeSide::East,
            wall_type: EdgeWallType::Cliff,
        });
        world.put(1, 0, encode_chunk(&chunk).unwrap()).unwrap();
        world.clear_history();

        let chunks_before =
            [(0, 0), (1, 0)].map(|(cx, cz)| (cx, cz, world.get(cx, cz).unwrap().to_vec()));
        let markers_before = world.trip_markers();
        let result = world
            .demolish_area((15, 0), (18, 3), TileLayer::Upper)
            .unwrap();
        assert!(result.removed.road_pieces > 0);
        assert_eq!(result.removed.buildings, 1);
        assert_eq!(result.removed.props, 1);
        assert_eq!(result.removed.markers, 1);
        assert_eq!(result.removed.edge_overrides, 1);
        assert_eq!(world.trip_markers(), Vec::<TripMarker>::new());
        assert!(world.building_at(15, 0).unwrap().is_none());
        assert!(world.road_pieces_at(16, 2).unwrap().is_empty());
        let removed_chunk = decode_chunk(world.get(1, 0).unwrap()).unwrap();
        assert_eq!(
            decode_manual_props(&removed_chunk.manual_props).unwrap(),
            ManualProps::V1(Vec::new())
        );
        assert!(removed_chunk.edge_overrides.is_empty());

        let after = world.modified_chunks();
        let chunks_after =
            [(0, 0), (1, 0)].map(|(cx, cz)| (cx, cz, world.get(cx, cz).unwrap().to_vec()));
        assert_eq!(
            result.changed_chunks.into_iter().collect::<BTreeSet<_>>(),
            BTreeSet::from([(0, 0), (1, 0)])
        );
        assert_eq!(world.undo().unwrap().len(), 2);
        for (cx, cz, bytes) in &chunks_before {
            assert_eq!(world.get(*cx, *cz).unwrap(), bytes);
        }
        assert_eq!(world.trip_markers(), markers_before);
        assert_eq!(world.redo().unwrap().len(), 2);
        assert_eq!(world.modified_chunks(), after);
        for (cx, cz, bytes) in &chunks_after {
            assert_eq!(world.get(*cx, *cz).unwrap(), bytes);
        }
        assert!(world.trip_markers().is_empty());
    }

    #[test]
    fn area_removal_deletes_connected_highways_and_the_selected_bridge_level() {
        let mut world = world();
        world.get(0, 0).unwrap();
        world.get(1, 0).unwrap();
        let highway = |x| PlacedRoad {
            id: "core:highway/straight".into(),
            x,
            z: 3,
            rot_mirror: 1,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        let mut lower_bridge = PlacedRoad {
            id: "core:street_oneway/straight".into(),
            x: 16,
            z: 6,
            rot_mirror: 0,
            base_height: 0,
            flags: crate::constants::roads::BRIDGE_FLAG as u8,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        let mut upper_bridge = lower_bridge.clone();
        lower_bridge.base_height = 2;
        upper_bridge.base_height = 5;
        world
            .place_road_pieces(&[
                highway(14),
                highway(15),
                highway(16),
                lower_bridge,
                upper_bridge,
            ])
            .unwrap();
        world.clear_history();

        assert_eq!(world.road_pieces_at(16, 6).unwrap().len(), 2);
        let result = world
            .demolish_area((15, 3), (16, 6), TileLayer::Upper)
            .unwrap();

        assert_eq!(result.removed.road_pieces, 3);
        assert_eq!(world.road_pieces_at(14, 3).unwrap().len(), 1);
        assert!(world.road_pieces_at(15, 3).unwrap().is_empty());
        assert!(world.road_pieces_at(16, 3).unwrap().is_empty());
        let remaining = world.road_pieces_at(16, 6).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].base_height, 2);
        assert!(world.can_undo());
        world.undo().unwrap();
        assert_eq!(world.road_pieces_at(16, 6).unwrap().len(), 2);
        assert_eq!(world.road_pieces_at(15, 3).unwrap().len(), 1);
        world.redo().unwrap();
        assert_eq!(world.road_pieces_at(16, 6).unwrap().len(), 1);

        let result = world
            .demolish_area((16, 6), (16, 6), TileLayer::Lower)
            .unwrap();
        assert_eq!(result.removed.road_pieces, 1);
        assert!(world.road_pieces_at(16, 6).unwrap().is_empty());
    }

    #[test]
    fn under_bridge_layer_selects_the_bridge_or_the_street_below_and_keeps_outside_ramps() {
        use crate::roads::RoadLevelOptions;
        let ground = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let bridge = RoadLevelOptions {
            start_level: 1,
            ..ground
        };
        let mut world = world();
        world.get(0, 0).unwrap();
        world.get(1, 0).unwrap();
        world
            .build_road_path_levels(&[(2, 4), (12, 4)], "street", ground)
            .unwrap();
        world
            .build_road_path_levels(&[(7, 1), (7, 12)], "street", bridge)
            .unwrap();
        world.clear_history();
        let pieces = |world: &mut ChunkWorld<FlatSource>, x, z| {
            let mut heights = world
                .road_pieces_at(x, z)
                .unwrap()
                .into_iter()
                .map(|road| road.base_height)
                .collect::<Vec<_>>();
            heights.sort();
            heights
        };
        let ramps = (1..=12)
            .flat_map(|z| world.road_pieces_at(7, z).unwrap())
            .filter(|road| road.id.ends_with("/slope"))
            .collect::<Vec<_>>();
        assert!(!ramps.is_empty());
        let crossing = pieces(&mut world, 7, 4);
        assert_eq!(crossing.len(), 2);
        assert_eq!(crossing[0], 0);
        let bridge_height = crossing[1];
        assert!(bridge_height > 0);
        let before = [(0, 0), (1, 0)].map(|(cx, cz)| world.get(cx, cz).unwrap().to_vec());

        let upper = world
            .demolish_area((7, 4), (7, 4), TileLayer::Upper)
            .unwrap();
        assert_eq!(upper.removed.road_pieces, 1);
        assert_eq!(pieces(&mut world, 7, 4), [0]);
        assert_eq!(pieces(&mut world, 7, 5), [bridge_height]);
        for ramp in &ramps {
            assert!(world.road_pieces_at(ramp.x, ramp.z).unwrap().contains(ramp));
        }
        world.undo().unwrap();
        for (bytes, (cx, cz)) in before.iter().zip([(0, 0), (1, 0)]) {
            assert_eq!(world.get(cx, cz).unwrap(), bytes);
        }

        let lower = world
            .demolish_area((7, 4), (7, 4), TileLayer::Lower)
            .unwrap();
        assert_eq!(lower.removed.road_pieces, 1);
        assert_eq!(pieces(&mut world, 7, 4), [bridge_height]);
        assert_eq!(pieces(&mut world, 6, 4), [0]);
        world.undo().unwrap();

        let mixed = world
            .demolish_area((6, 3), (8, 5), TileLayer::Lower)
            .unwrap();
        assert_eq!(mixed.removed.road_pieces, 5);
        assert_eq!(pieces(&mut world, 7, 4), [bridge_height]);
        for tile in [(6, 4), (8, 4), (7, 3), (7, 5)] {
            assert!(pieces(&mut world, tile.0, tile.1).is_empty(), "{tile:?}");
        }
        assert_eq!(pieces(&mut world, 5, 4), [0]);
        for ramp in &ramps {
            assert!(world.road_pieces_at(ramp.x, ramp.z).unwrap().contains(ramp));
        }
        world.undo().unwrap();
        for (bytes, (cx, cz)) in before.iter().zip([(0, 0), (1, 0)]) {
            assert_eq!(world.get(cx, cz).unwrap(), bytes);
        }
    }

    #[test]
    fn area_rejects_gate_removal_and_unloaded_chunks_without_partial_changes() {
        let mut active = world();
        active.get(0, 0).unwrap();
        let regional = PlacedRoad {
            id: "core:regional/dead_end".into(),
            x: 0,
            z: 0,
            rot_mirror: 0,
            base_height: 0,
            flags: crate::constants::world_format::ROAD_REGIONAL_FLAG as u8,
            regional_id: 1,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        active.place_road_pieces(&[regional]).unwrap();
        active.clear_history();
        let before = active.modified_chunks();
        assert!(matches!(
            active.demolish_area((0, 0), (0, 0), TileLayer::Upper),
            Err(WorldError::EditRejected(EditRejection::RegionalGate))
        ));
        assert_eq!(active.modified_chunks(), before);
        assert!(!active.can_undo());

        let mut unloaded = world();
        assert!(matches!(
            unloaded.demolish_area((0, 0), (0, 0), TileLayer::Upper),
            Err(WorldError::Building(BuildingErrorCode::ChunkNotLoaded))
        ));
    }

    #[test]
    fn area_size_is_limited_before_chunk_access() {
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: 0,
                min_z: 0,
                max_x: 64,
                max_z: 63,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap();
        assert!(matches!(
            world.demolish_area((0, 0), (64, 63), TileLayer::Upper),
            Err(WorldError::EditRejected(
                EditRejection::DemolishAreaTooLarge
            ))
        ));
    }
}
