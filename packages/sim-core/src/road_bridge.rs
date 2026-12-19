use super::*;

type SelectedBridgePier = ((i32, i32), bool);

pub(super) fn select_bridge_pier(
    bounds: crate::world::WorldBounds,
    index: &CatalogIndex,
    road: &PlacedRoad,
    direction: (i32, i32),
    existing: &[GlobalRoadPiece],
    mut building_occupies: impl FnMut((i32, i32)) -> Result<bool, WorldError>,
) -> Result<Option<SelectedBridgePier>, WorldError> {
    let tile = (road.x, road.z);
    let shape = definition(index, road)?;
    let mut candidates = Vec::new();
    if is_diagonal_shape(shape) {
        // A diagonal deck crosses only a corner of each tile: its column stands
        // on its own tile, or on a run neighbour of a full diagonal, both
        // under the deck axis.
        candidates.push((tile, false));
        if shape.shape == "diag" {
            let mut neighbours = shape
                .connectors
                .iter()
                .filter_map(|connector| {
                    let (x, z) = side_offset(connector.side);
                    Some((tile.0.checked_add(x)?, tile.1.checked_add(z)?))
                })
                .collect::<Vec<_>>();
            neighbours.sort_unstable();
            candidates.extend(neighbours.into_iter().map(|candidate| (candidate, false)));
        }
    } else {
        candidates = straight_pier_candidates(index, road, direction, existing)?;
    }
    let mut seen = BTreeSet::new();
    for (candidate, shared) in candidates {
        if !seen.insert(candidate) || !bounds.contains_tile(candidate.0, candidate.1) {
            continue;
        }
        if building_occupies(candidate)? {
            continue;
        }
        let mut blocked = false;
        for piece in existing {
            let other = piece.placed();
            if footprint_tiles(index, &other)?.contains(&candidate)
                && (other.base_height < road.base_height
                    || (other.base_height == road.base_height
                        && other.flags & crate::constants::roads::BRIDGE_FLAG as u8 == 0))
            {
                blocked = true;
                break;
            }
        }
        if !blocked {
            return Ok(Some((candidate, shared)));
        }
    }
    Ok(None)
}

fn side_offset(side: RoadSide) -> (i32, i32) {
    match side {
        RoadSide::North => (0, 1),
        RoadSide::South => (0, -1),
        RoadSide::East => (1, 0),
        RoadSide::West => (-1, 0),
    }
}

fn straight_pier_candidates(
    index: &CatalogIndex,
    road: &PlacedRoad,
    direction: (i32, i32),
    existing: &[GlobalRoadPiece],
) -> Result<Vec<SelectedBridgePier>, WorldError> {
    let tile = (road.x, road.z);
    let (dx, dz) = direction;
    let mut adjacent = [(-dz, dx), (dz, -dx)]
        .into_iter()
        .filter_map(|(x, z)| Some((tile.0.checked_add(x)?, tile.1.checked_add(z)?)))
        .collect::<Vec<_>>();
    adjacent.sort_unstable();
    let mut candidates = Vec::new();
    for candidate in &adjacent {
        for piece in existing {
            let other = piece.placed();
            if other.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                && other.base_height == road.base_height
                && footprint_tiles(index, &other)?.contains(candidate)
                && !compute_road_merges(&[road.clone(), other])?
                    .seams
                    .is_empty()
            {
                candidates.push((*candidate, true));
                break;
            }
        }
    }
    candidates.push((tile, false));
    candidates.extend(adjacent.into_iter().map(|candidate| (candidate, false)));
    let mut longitudinal = [(-dx, -dz), (dx, dz)]
        .into_iter()
        .filter_map(|(x, z)| Some((tile.0.checked_add(x)?, tile.1.checked_add(z)?)))
        .collect::<Vec<_>>();
    longitudinal.sort_unstable();
    candidates.extend(longitudinal.into_iter().map(|candidate| (candidate, false)));
    Ok(candidates)
}

pub(super) fn is_pier_station(tile: (i32, i32), direction: (i32, i32)) -> bool {
    let coordinate = if direction.0 == 0 { tile.1 } else { tile.0 };
    coordinate.rem_euclid(crate::constants::roads::BRIDGE_PIER_SPACING_TILES) == 0
}

/// 45° pieces whose deck crosses a corner triangle of the tile.
pub(super) fn is_diagonal_shape(shape: &RoadPiece) -> bool {
    matches!(shape.shape.as_str(), "diag" | "diag_in")
}

/// Pier station of a bridge piece. A diagonal staircase advances `x + z` or
/// `x - z` by one per tile, so it keeps the straight rule of one station per
/// `BRIDGE_PIER_SPACING_TILES` path tiles.
pub(super) fn is_piece_pier_station(
    shape: &RoadPiece,
    tile: (i32, i32),
    direction: (i32, i32),
) -> bool {
    if !is_diagonal_shape(shape) {
        return is_pier_station(tile, direction);
    }
    let has = |side| {
        shape
            .connectors
            .iter()
            .any(|connector| connector.side == side)
    };
    let coordinate = if (has(RoadSide::North) && has(RoadSide::West))
        || (has(RoadSide::South) && has(RoadSide::East))
    {
        tile.0 + tile.1
    } else {
        tile.0 - tile.1
    };
    coordinate.rem_euclid(crate::constants::roads::BRIDGE_PIER_SPACING_TILES) == 0
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeRenderParts {
    piers: Vec<BridgeRenderPier>,
    abutments: Vec<BridgeRenderAbutment>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeRenderPier {
    x: i32,
    z: i32,
    deck_x: i32,
    deck_z: i32,
    bottom_steps: f64,
    top_steps: f64,
    column: bool,
    beam: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeRenderAbutment {
    x: i32,
    z: i32,
    dx: i32,
    dz: i32,
    ground_steps: f64,
    deck_steps: f64,
}

impl<S: ChunkSource> ChunkWorld<S> {
    #[cfg(test)]
    pub(crate) fn bridge_render_parts(
        &mut self,
        cx: i32,
        cz: i32,
    ) -> Result<BridgeRenderParts, WorldError> {
        self.bridge_render_parts_with_occupancy(cx, cz, Self::building_occupies)
    }

    pub(crate) fn bridge_render_parts_with_occupancy(
        &mut self,
        cx: i32,
        cz: i32,
        mut building_occupies: impl FnMut(&mut Self, (i32, i32)) -> Result<bool, WorldError>,
    ) -> Result<BridgeRenderParts, WorldError> {
        if !self.is_resident(cx, cz) {
            return Err(WorldError::Source(format!(
                "render chunk ({cx}, {cz}) is missing"
            )));
        }

        let keys = (-1..=1)
            .flat_map(|dz| (-1..=1).map(move |dx| (cx + dx, cz + dz)))
            .filter(|&(x, z)| self.is_resident(x, z))
            .collect();
        let (chunks, existing) = existing_global_pieces(self, &keys)?;
        let index = catalog()?;
        let mut result = BridgeRenderParts {
            piers: Vec::new(),
            abutments: Vec::new(),
        };
        let bridge_flag = crate::constants::roads::BRIDGE_FLAG as u8;
        for piece in &existing {
            let road = piece.placed();
            if piece.cx != cx || piece.cz != cz || road.flags & bridge_flag == 0 {
                continue;
            }
            let shape = definition(index, &road)?;
            let direction = if road.rot_mirror & 1 == 0 {
                (0, 1)
            } else {
                (1, 0)
            };
            let diagonal = is_diagonal_shape(shape);
            let offsets = if !matches!(shape.shape.as_str(), "straight" | "dead_end" | "slope") {
                shape
                    .connectors
                    .iter()
                    .map(|connector| match connector.side {
                        RoadSide::North => (0, 1),
                        RoadSide::South => (0, -1),
                        RoadSide::East => (1, 0),
                        RoadSide::West => (-1, 0),
                    })
                    .collect::<Vec<_>>()
            } else {
                vec![(-direction.0, -direction.1), (direction.0, direction.1)]
            };
            let mut ends = Vec::new();
            for (dx, dz) in offsets {
                let Some(adjacent) = road.x.checked_add(dx).zip(road.z.checked_add(dz)) else {
                    continue;
                };
                let mut neighbor = None;
                for other in existing.iter().map(GlobalRoadPiece::placed) {
                    if other.x == adjacent.0
                        && other.z == adjacent.1
                        && roads_connected(&road, &other)?
                    {
                        neighbor = Some(other);
                        break;
                    }
                }
                let adjacent_key = (
                    adjacent.0.div_euclid(CHUNK_SIDE as i32),
                    adjacent.1.div_euclid(CHUNK_SIDE as i32),
                );
                if neighbor
                    .as_ref()
                    .is_some_and(|other| other.flags & bridge_flag == 0)
                    || (neighbor.is_none()
                        && self.bounds().contains_tile(adjacent.0, adjacent.1)
                        && chunks.contains_key(&adjacent_key))
                {
                    ends.push((dx, dz));
                }
            }
            let ground_at = |tile: (i32, i32)| -> Result<f64, WorldError> {
                let key = (
                    tile.0.div_euclid(CHUNK_SIDE as i32),
                    tile.1.div_euclid(CHUNK_SIDE as i32),
                );
                let data = chunks.get(&key).ok_or_else(|| {
                    WorldError::Source(format!("bridge terrain at {tile:?} is missing"))
                })?;
                let offset = (tile.1.rem_euclid(CHUNK_SIDE as i32) as usize * CHUNK_SIDE
                    + tile.0.rem_euclid(CHUNK_SIDE as i32) as usize)
                    * crate::constants::terrain::CORNERS_PER_TILE as usize;
                data.heights[offset..offset + crate::constants::terrain::CORNERS_PER_TILE as usize]
                    .iter()
                    .map(|&height| f64::from(height))
                    .reduce(f64::min)
                    .ok_or_else(|| WorldError::InvalidChunk("bridge terrain has no corners".into()))
            };
            let low = shape
                .connectors
                .iter()
                .map(|connector| connector.height_steps)
                .min()
                .ok_or_else(|| WorldError::InvalidChunk("bridge has no connectors".into()))?;
            let high = shape
                .connectors
                .iter()
                .map(|connector| connector.height_steps)
                .max()
                .ok_or_else(|| WorldError::InvalidChunk("bridge has no connectors".into()))?;
            let top_steps = f64::from(road.base_height) + f64::from(low + high) / 2.0;
            if shape.shape == "slope"
                || (ends.is_empty() && is_piece_pier_station(shape, (road.x, road.z), direction))
            {
                if let Some(((x, z), shared)) = select_bridge_pier(
                    self.bounds(),
                    index,
                    &road,
                    direction,
                    &existing,
                    |tile| building_occupies(self, tile),
                )? {
                    let mut column_owner = (road.x, road.z);
                    let mut reciprocal = false;
                    for other in existing.iter().map(GlobalRoadPiece::placed) {
                        if other == road
                            || other.flags & bridge_flag == 0
                            || other.base_height != road.base_height
                            || (other.rot_mirror & 1) != (road.rot_mirror & 1)
                            || (other.x - x).abs() + (other.z - z).abs() > 1
                        {
                            continue;
                        }
                        let other_shape = definition(index, &other)?;
                        if other_shape
                            .connectors
                            .iter()
                            .map(|connector| connector.height_steps)
                            .min()
                            != Some(low)
                            || other_shape
                                .connectors
                                .iter()
                                .map(|connector| connector.height_steps)
                                .max()
                                != Some(high)
                        {
                            continue;
                        }
                        if let Some((selected, _)) = select_bridge_pier(
                            self.bounds(),
                            index,
                            &other,
                            direction,
                            &existing,
                            |tile| building_occupies(self, tile),
                        )? {
                            if selected == (x, z) {
                                column_owner = column_owner.min((other.x, other.z));
                            }
                            if (other.x, other.z) == (x, z) && selected == (road.x, road.z) {
                                reciprocal = true;
                            }
                        }
                    }
                    result.piers.push(BridgeRenderPier {
                        x,
                        z,
                        deck_x: road.x,
                        deck_z: road.z,
                        bottom_steps: ground_at((x, z))?,
                        top_steps,
                        column: column_owner == (road.x, road.z),
                        // A diagonal column already stands under the deck axis.
                        beam: !diagonal
                            && (road.x, road.z) != (x, z)
                            && (!shared || !reciprocal || (road.x, road.z) < (x, z)),
                    });
                }
            }
            for (dx, dz) in ends.into_iter().filter(|_| shape.shape != "slope") {
                let edge_height = shape
                    .connectors
                    .iter()
                    .find(|connector| match connector.side {
                        RoadSide::North => dz == 1,
                        RoadSide::South => dz == -1,
                        RoadSide::East => dx == 1,
                        RoadSide::West => dx == -1,
                    })
                    .map(|connector| connector.height_steps);
                let edge_height = match edge_height {
                    Some(height) => height,
                    None if low == high => low,
                    None => {
                        return Err(WorldError::InvalidChunk(
                            "sloped bridge end has no connector".into(),
                        ))
                    }
                };
                result.abutments.push(BridgeRenderAbutment {
                    x: road.x,
                    z: road.z,
                    dx,
                    dz,
                    ground_steps: ground_at((road.x, road.z))?,
                    deck_steps: f64::from(road.base_height) + f64::from(edge_height),
                });
            }
        }
        Ok(result)
    }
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
    fn crossing_support_moves_off_the_lower_road_and_survives_reload() {
        let mut world = world();
        let ground = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: true,
            join: true,
        };
        world
            .build_road_path_levels(&[(-5, 0), (5, 0)], "highway", ground)
            .unwrap();
        let bridge = RoadLevelOptions {
            start_level: 1,
            end_level: 1,
            ..ground
        };
        let path = [(0, -5), (0, 5)];
        let preview = world.preview_road_levels(&path, "street", bridge).unwrap();
        world
            .build_road_path_levels(&path, "street", bridge)
            .unwrap();
        let parts = world.bridge_render_parts(0, -1).unwrap();
        let mut piers = parts.piers.iter().collect::<Vec<_>>();
        let positive = world.bridge_render_parts(0, 0).unwrap();
        piers.extend(positive.piers.iter());
        assert!(piers.iter().all(|pier| pier.z != 0));
        assert!(piers.iter().any(|pier| pier.deck_z == 0 && pier.z == -1));
        let actual = piers
            .iter()
            .map(|pier| (pier.x, pier.z))
            .collect::<BTreeSet<_>>();
        let expected = preview.bridges[0]["piers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tile| {
                (
                    tile[0].as_i64().unwrap() as i32,
                    tile[1].as_i64().unwrap() as i32,
                )
            })
            .collect::<BTreeSet<_>>();
        assert_eq!(actual, expected);
        for cz in [-1, 0] {
            let before = serde_json::to_value(world.bridge_render_parts(0, cz).unwrap()).unwrap();
            let encoded = world.get(0, cz).unwrap().to_vec();
            world.release(0, cz);
            world.put(0, cz, encoded).unwrap();
            assert_eq!(
                before,
                serde_json::to_value(world.bridge_render_parts(0, cz).unwrap()).unwrap()
            );
        }
    }

    #[test]
    fn stored_bridge_supports_match_preview_across_negative_chunks_and_reload() {
        let mut world = world();
        let path = [(-8, 0), (8, 0)];
        let preview = world
            .preview_road(&path, "street", RoadHeightMode::Fixed, 2.0)
            .unwrap();
        world
            .build_road_path(&path, "street", RoadHeightMode::Fixed, 2.0)
            .unwrap();
        let mut actual = Vec::new();
        for cx in [-1, 0] {
            let parts = world.bridge_render_parts(cx, 0).unwrap();
            actual.extend(parts.piers.iter().map(|pier| (pier.x, pier.z)));
            let before = serde_json::to_value(&parts).unwrap();
            let encoded = world.get(cx, 0).unwrap().to_vec();
            world.release(cx, 0);
            world.put(cx, 0, encoded).unwrap();
            assert_eq!(
                before,
                serde_json::to_value(world.bridge_render_parts(cx, 0).unwrap()).unwrap()
            );
        }
        let expected = preview.bridges[0]["piers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tile| {
                (
                    tile[0].as_i64().unwrap() as i32,
                    tile[1].as_i64().unwrap() as i32,
                )
            })
            .collect::<BTreeSet<_>>();
        assert_eq!(actual.into_iter().collect::<BTreeSet<_>>(), expected);
    }

    #[test]
    fn parallel_bridge_columns_share_a_single_beam_across_chunk_boundary() {
        for road_count in [2, 3] {
            let mut world = world();
            let roads = (17 - road_count..17)
                .flat_map(|x| {
                    (3..=9).map(move |z| PlacedRoad {
                        id: "core:street_oneway/straight".into(),
                        x,
                        z,
                        rot_mirror: 0,
                        base_height: 2,
                        flags: crate::constants::roads::BRIDGE_FLAG as u8,
                        regional_id: 0,
                        overrides_index: u16::MAX,
                    })
                })
                .collect::<Vec<_>>();
            let keys = BTreeSet::from([(0, 0), (1, 0)]);
            let (chunks, _) = existing_global_pieces(&mut world, &keys).unwrap();
            let pieces = roads
                .iter()
                .map(GlobalRoadPiece::from_placed)
                .collect::<Vec<_>>();
            commit_road_changes(&mut world, &chunks, &pieces, &keys).unwrap();
            let first = world.bridge_render_parts(0, 0).unwrap();
            let second = world.bridge_render_parts(1, 0).unwrap();
            let piers = first
                .piers
                .iter()
                .chain(&second.piers)
                .filter(|pier| pier.deck_z == 6)
                .collect::<Vec<_>>();
            assert_eq!(piers.len(), road_count as usize);
            assert_eq!(piers.iter().filter(|pier| pier.column).count(), 2);
            assert_eq!(
                piers.iter().filter(|pier| pier.beam).count(),
                (road_count - 1) as usize
            );
            let column_positions = piers
                .iter()
                .filter(|pier| pier.column)
                .map(|pier| (pier.x, pier.z))
                .collect::<BTreeSet<_>>();
            assert_eq!(column_positions.len(), 2);
        }
    }

    fn diagonal_ramp_bridge(world: &mut ChunkWorld<FlatSource>) -> serde_json::Value {
        let options = RoadLevelOptions {
            start_level: 1,
            end_level: 1,
            constant_height: true,
            join: true,
        };
        let path = [(-6, 2), (-2, 2), (4, 8), (10, 8)];
        let preview = world.preview_road_levels(&path, "ramp", options).unwrap();
        world
            .build_road_path_levels(&path, "ramp", options)
            .unwrap();
        preview.bridges[0]["piers"].clone()
    }

    fn tiles(value: &serde_json::Value) -> BTreeSet<(i32, i32)> {
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|tile| {
                (
                    tile[0].as_i64().unwrap() as i32,
                    tile[1].as_i64().unwrap() as i32,
                )
            })
            .collect()
    }

    #[test]
    fn diagonal_ramp_bridge_stands_on_columns_under_its_deck() {
        let mut world = world();
        let preview_piers = diagonal_ramp_bridge(&mut world);
        let keys = BTreeSet::from([(-1, 0), (0, 0)]);
        let (_, existing) = existing_global_pieces(&mut world, &keys).unwrap();
        let index = catalog().unwrap();
        let diagonal_tiles = existing
            .iter()
            .map(GlobalRoadPiece::placed)
            .filter(|road| is_diagonal_shape(definition(index, road).unwrap()))
            .map(|road| (road.x, road.z))
            .collect::<BTreeSet<_>>();
        assert_eq!(diagonal_tiles.len(), 12);
        let mut piers = Vec::new();
        for cx in [-1, 0] {
            let parts = world.bridge_render_parts(cx, 0).unwrap();
            assert!(parts
                .abutments
                .iter()
                .all(|end| !diagonal_tiles.contains(&(end.x, end.z))));
            piers.extend(parts.piers);
        }
        let diagonal_piers = piers
            .iter()
            .filter(|pier| diagonal_tiles.contains(&(pier.deck_x, pier.deck_z)))
            .collect::<Vec<_>>();
        assert_eq!(
            diagonal_piers
                .iter()
                .map(|pier| (pier.x, pier.z))
                .collect::<Vec<_>>(),
            vec![(0, 3), (1, 5), (3, 6), (4, 8)]
        );
        assert!(diagonal_piers.iter().all(|pier| pier.column
            && !pier.beam
            && (pier.x, pier.z) == (pier.deck_x, pier.deck_z)
            && pier.top_steps == 2.0));
        let positions = piers
            .iter()
            .map(|pier| (pier.x, pier.z))
            .collect::<BTreeSet<_>>();
        assert_eq!(positions.len(), piers.len(), "piers are duplicated");
        assert_eq!(positions, tiles(&preview_piers));
    }

    #[test]
    fn rendered_bridge_uses_occupancy_supplied_for_the_candidate_tile() {
        let mut world = world();
        diagonal_ramp_bridge(&mut world);
        assert!(world
            .bridge_render_parts(0, 0)
            .unwrap()
            .piers
            .iter()
            .any(|pier| (pier.x, pier.z) == (1, 5)));
        let parts = world
            .bridge_render_parts_with_occupancy(0, 0, |_, tile| Ok(tile == (1, 5)))
            .unwrap();
        assert!(parts.piers.iter().all(|pier| (pier.x, pier.z) != (1, 5)));
    }

    #[test]
    fn diagonal_ramp_bridge_skips_columns_on_a_lower_road() {
        let mut world = world();
        world
            .build_road_path(&[(1, -4), (1, 12)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let preview_piers = diagonal_ramp_bridge(&mut world);
        let parts = world.bridge_render_parts(0, 0).unwrap();
        assert!(parts.piers.iter().all(|pier| pier.x != 1));
        assert!(parts
            .piers
            .iter()
            .any(|pier| (pier.deck_x, pier.deck_z) == (1, 5)
                && (pier.x, pier.z) == (2, 5)
                && pier.column
                && !pier.beam));
        let mut positions = parts
            .piers
            .iter()
            .map(|pier| (pier.x, pier.z))
            .collect::<BTreeSet<_>>();
        positions.extend(
            world
                .bridge_render_parts(-1, 0)
                .unwrap()
                .piers
                .iter()
                .map(|pier| (pier.x, pier.z)),
        );
        assert_eq!(positions, tiles(&preview_piers));
    }
}
