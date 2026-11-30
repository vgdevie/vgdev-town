use super::*;
use crate::road_profiles::road_profile;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RoadHeightMode {
    Follow,
    Hold,
    Fixed,
}

#[derive(Clone, Debug, Serialize)]
pub struct RoadPreviewReason {
    pub code: &'static str,
    pub tiles: Vec<(i32, i32)>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadPreview {
    pub status: &'static str,
    pub reasons: Vec<RoadPreviewReason>,
    pub pieces: Vec<PlacedRoad>,
    pub terrain_changes: Vec<serde_json::Value>,
    pub bridges: Vec<serde_json::Value>,
}

impl RoadPreview {
    fn red(code: &'static str, tiles: Vec<(i32, i32)>, pieces: Vec<PlacedRoad>) -> Self {
        Self {
            status: "red",
            reasons: vec![RoadPreviewReason { code, tiles }],
            pieces,
            terrain_changes: Vec::new(),
            bridges: Vec::new(),
        }
    }

    fn green(pieces: Vec<PlacedRoad>) -> Self {
        Self {
            status: "green",
            reasons: Vec::new(),
            pieces,
            terrain_changes: Vec::new(),
            bridges: Vec::new(),
        }
    }
}

struct PreparedRoad {
    preview: RoadPreview,
    edits: Vec<ChunkEdit>,
    changed: Vec<(i32, i32)>,
}

impl PreparedRoad {
    fn rejected(preview: RoadPreview) -> Self {
        Self {
            preview,
            edits: Vec::new(),
            changed: Vec::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Direction {
    North,
    East,
    South,
    West,
}

impl Direction {
    fn between(from: (i32, i32), to: (i32, i32)) -> Option<Self> {
        match (
            i64::from(to.0) - i64::from(from.0),
            i64::from(to.1) - i64::from(from.1),
        ) {
            (0, 1) => Some(Self::North),
            (1, 0) => Some(Self::East),
            (0, -1) => Some(Self::South),
            (-1, 0) => Some(Self::West),
            _ => None,
        }
    }

    fn opposite(self) -> Self {
        match self {
            Self::North => Self::South,
            Self::East => Self::West,
            Self::South => Self::North,
            Self::West => Self::East,
        }
    }

    fn side(self) -> RoadSide {
        match self {
            Self::North => RoadSide::North,
            Self::East => RoadSide::East,
            Self::South => RoadSide::South,
            Self::West => RoadSide::West,
        }
    }

    fn vertical(self) -> bool {
        matches!(self, Self::North | Self::South)
    }
}

fn expand_path(
    bounds: crate::world::WorldBounds,
    waypoints: &[(i32, i32)],
) -> Result<Vec<(i32, i32)>, RoadPreviewReason> {
    let Some(&first) = waypoints.first() else {
        return Err(RoadPreviewReason {
            code: "unsupported_piece",
            tiles: Vec::new(),
        });
    };
    if let Some(&tile) = waypoints
        .iter()
        .find(|&&(x, z)| !bounds.contains_tile(x, z))
    {
        return Err(RoadPreviewReason {
            code: "outside_world",
            tiles: vec![tile],
        });
    }
    let mut result = vec![first];
    let mut visited = BTreeSet::from([first]);
    let mut current = first;
    for &target in &waypoints[1..] {
        for axis in 0..2 {
            while if axis == 0 {
                current.0 != target.0
            } else {
                current.1 != target.1
            } {
                if axis == 0 {
                    current.0 += (i64::from(target.0) - i64::from(current.0)).signum() as i32;
                } else {
                    current.1 += (i64::from(target.1) - i64::from(current.1)).signum() as i32;
                }
                if !visited.insert(current) {
                    return Err(RoadPreviewReason {
                        code: "unsupported_piece",
                        tiles: vec![current],
                    });
                }
                result.push(current);
            }
        }
    }
    Ok(result)
}

fn anchor(x: i64, z: i64) -> Option<(i32, i32)> {
    Some((i32::try_from(x).ok()?, i32::try_from(z).ok()?))
}

fn planner_footprint(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Option<BTreeSet<(i32, i32)>>, WorldError> {
    let mut result = BTreeSet::new();
    for &[dx, dz] in &definition(index, road)?.footprint.mask {
        let Some(tile) = anchor(
            i64::from(road.x) + i64::from(dx),
            i64::from(road.z) - i64::from(dz),
        ) else {
            return Ok(None);
        };
        result.insert(tile);
    }
    Ok(Some(result))
}

fn variants(
    index: &CatalogIndex,
    profile: &str,
    shape: &str,
    origin: (i32, i32),
    entry: Direction,
    exit: Direction,
    one_way: bool,
) -> Result<Vec<PlacedRoad>, WorldError> {
    let id = format!("core:{profile}/{shape}");
    let mut result = Vec::new();
    let flags = if one_way {
        &[0, ONEWAY_REVERSE][..]
    } else {
        &[0][..]
    };
    for (rotation, &flags) in
        (0..8).flat_map(|rotation| flags.iter().map(move |flags| (rotation, flags)))
    {
        let road = PlacedRoad {
            id: id.clone(),
            x: origin.0,
            z: origin.1,
            rot_mirror: rotation,
            base_height: 0,
            flags,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        let shape = definition(index, &road)?;
        let input = shape.connectors.iter().find(|c| c.side == entry.side());
        let output = shape.connectors.iter().find(|c| c.side == exit.side());
        let (Some(input), Some(output)) = (input, output) else {
            continue;
        };
        if one_way {
            let drives = |connector: &RoadConnector, direction| {
                connector
                    .signature
                    .lanes
                    .iter()
                    .filter(|lane| lane.lane_type == RoadLaneType::Drive)
                    .all(|lane| (lane.direction == direction) ^ (flags & ONEWAY_REVERSE != 0))
            };
            if !drives(input, crate::road_catalog::RoadConnectorDirection::In)
                || !drives(output, crate::road_catalog::RoadConnectorDirection::Out)
            {
                continue;
            }
        }
        result.push(road);
    }
    if result.is_empty() {
        Err(WorldError::InvalidEdit(format!(
            "catalog has no {id} variant for the requested direction"
        )))
    } else {
        Ok(result)
    }
}

fn geometry(
    index: &CatalogIndex,
    profile: &str,
    path: &[(i32, i32)],
) -> Result<Result<Vec<PlacedRoad>, RoadPreviewReason>, WorldError> {
    let profile_data = road_profile(profile)
        .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road profile {profile}")))?;
    let width = i64::from(profile_data.width_tiles);
    let offset = (width - 1) / 2;
    let one_way = profile_data.backward_lanes == 0;
    let mut turns = BTreeMap::new();
    let mut turn_tiles = BTreeSet::new();
    let mut turn_footprints = Vec::new();
    for position in 1..path.len().saturating_sub(1) {
        let incoming = Direction::between(path[position - 1], path[position]).unwrap();
        let outgoing = Direction::between(path[position], path[position + 1]).unwrap();
        if incoming == outgoing {
            continue;
        }
        if incoming == outgoing.opposite() {
            return Ok(Err(RoadPreviewReason {
                code: "unsupported_piece",
                tiles: vec![path[position]],
            }));
        }
        let (x, z) = path[position];
        let Some(origin) = anchor(i64::from(x) - offset, i64::from(z) + offset) else {
            return Ok(Err(RoadPreviewReason {
                code: "outside_world",
                tiles: vec![(x, z)],
            }));
        };
        let roads = variants(
            index,
            profile,
            "turn_90",
            origin,
            incoming.opposite(),
            outgoing,
            one_way,
        )?;
        let Some(tiles) = planner_footprint(index, &roads[0])? else {
            return Ok(Err(RoadPreviewReason {
                code: "outside_world",
                tiles: vec![origin],
            }));
        };
        if let Some(&overlap) = tiles.intersection(&turn_tiles).next() {
            return Ok(Err(RoadPreviewReason {
                code: "footprint_occupied",
                tiles: vec![overlap],
            }));
        }
        turn_tiles.extend(tiles.iter().copied());
        turn_footprints.push(tiles);
        turns.insert(position, roads);
    }

    let mut result = Vec::new();
    for (position, &(x, z)) in path.iter().enumerate() {
        if let Some(turn) = turns.get(&position) {
            result.push(turn.clone());
            continue;
        }
        let direction = if position + 1 < path.len() {
            Direction::between(path[position], path[position + 1]).unwrap()
        } else if position > 0 {
            Direction::between(path[position - 1], path[position]).unwrap()
        } else {
            Direction::South
        };
        let origin = if direction.vertical() {
            anchor(i64::from(x) - offset, i64::from(z))
        } else {
            anchor(i64::from(x), i64::from(z) + offset)
        };
        let Some(origin) = origin else {
            return Ok(Err(RoadPreviewReason {
                code: "outside_world",
                tiles: vec![(x, z)],
            }));
        };
        let roads = variants(
            index,
            profile,
            "straight",
            origin,
            direction.opposite(),
            direction,
            one_way,
        )?;
        let Some(tiles) = planner_footprint(index, &roads[0])? else {
            return Ok(Err(RoadPreviewReason {
                code: "outside_world",
                tiles: vec![origin],
            }));
        };
        if !tiles.is_disjoint(&turn_tiles) {
            if turn_footprints.iter().any(|turn| tiles.is_subset(turn)) {
                continue;
            }
            return Ok(Err(RoadPreviewReason {
                code: "footprint_occupied",
                tiles: vec![(x, z)],
            }));
        }
        result.push(roads);
    }
    let mut predecessors = vec![vec![None; result[0].len()]];
    for position in 1..result.len() {
        let mut current = vec![None; result[position].len()];
        for (next_index, next) in result[position].iter().enumerate() {
            for (prev_index, prev) in result[position - 1].iter().enumerate() {
                if (position == 1 || predecessors[position - 1][prev_index].is_some())
                    && roads_connected(prev, next)?
                {
                    current[next_index] = Some(prev_index);
                    break;
                }
            }
        }
        if current.iter().all(Option::is_none) {
            return Ok(Err(RoadPreviewReason {
                code: "connector_mismatch",
                tiles: vec![(result[position][0].x, result[position][0].z)],
            }));
        }
        predecessors.push(current);
    }
    let mut chosen = if result.len() == 1 {
        0
    } else {
        predecessors
            .last()
            .unwrap()
            .iter()
            .position(Option::is_some)
            .unwrap()
    };
    let mut connected = Vec::with_capacity(result.len());
    for position in (0..result.len()).rev() {
        connected.push(result[position][chosen].clone());
        if position > 0 {
            chosen = predecessors[position][chosen].unwrap();
        }
    }
    connected.reverse();
    Ok(Ok(connected))
}

fn tile_data(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    tile: (i32, i32),
) -> Result<(&ChunkData, usize), WorldError> {
    let key = (
        tile.0.div_euclid(CHUNK_SIDE as i32),
        tile.1.div_euclid(CHUNK_SIDE as i32),
    );
    let data = chunks
        .get(&key)
        .ok_or_else(|| WorldError::InvalidEdit("road terrain chunk is unavailable".into()))?;
    let offset = usize::from(local_of(tile.1)) * CHUNK_SIDE + usize::from(local_of(tile.0));
    Ok((data, offset))
}

fn terrain_height(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    tiles: &BTreeSet<(i32, i32)>,
) -> Result<Result<i16, Vec<(i32, i32)>>, WorldError> {
    let mut expected = None;
    let mut invalid = Vec::new();
    for &tile in tiles {
        let (data, offset) = tile_data(chunks, tile)?;
        let count = crate::constants::terrain::CORNERS_PER_TILE as usize;
        let heights = &data.heights[offset * count..(offset + 1) * count];
        let first = heights[0];
        let height = *expected.get_or_insert(first);
        if heights.iter().any(|&corner| corner != height)
            || data.water_mask[offset / u8::BITS as usize] & (1 << (offset % u8::BITS as usize))
                != 0
        {
            invalid.push(tile);
        }
    }
    if invalid.is_empty() {
        Ok(Ok(expected.unwrap_or_default()))
    } else {
        Ok(Err(invalid))
    }
}

fn endpoint_transition(
    index: &CatalogIndex,
    planned: &[PlacedRoad],
    existing: &[GlobalRoadPiece],
) -> Result<Option<(PlacedRoad, usize)>, WorldError> {
    let Some(first) = planned.first() else {
        return Ok(None);
    };
    let profile = &definition(index, first)?.profile;
    let pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
    let transition_length = crate::constants::roads::TRANSITION_LENGTH_TILES as usize;
    for existing_piece in existing {
        let mut old = existing_piece.placed();
        if old.base_height != first.base_height {
            continue;
        }
        if is_local2(&old.id) {
            old.id = "core:local_2/x".into();
            old.rot_mirror &= !((1 << 3) - 1);
        }
        let old_shape = definition(index, &old)?;
        for old_connector in &old_shape.connectors {
            if old_connector.signature.profile == *profile {
                continue;
            }
            for (id, shapes) in &index.variants {
                if shapes[0].shape != "transition"
                    || !shapes[0]
                        .connectors
                        .iter()
                        .any(|c| c.signature.profile == *profile)
                {
                    continue;
                }
                for (rotation, shape) in shapes.iter().enumerate() {
                    for connector in &shape.connectors {
                        if connector.signature.profile != old_connector.signature.profile {
                            continue;
                        }
                        let (old_x, old_z) = connector_position(&old, old_shape, old_connector);
                        let mut candidate = PlacedRoad {
                            id: id.clone(),
                            x: 0,
                            z: 0,
                            rot_mirror: rotation as u8,
                            base_height: first.base_height,
                            flags: 0,
                            regional_id: 0,
                            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX
                                as u16,
                        };
                        let (new_x, new_z) = connector_position(&candidate, shape, connector);
                        let x = (old_x - new_x) / pixels;
                        let z = (old_z - new_z) / pixels;
                        if x.fract() != 0.0
                            || z.fract() != 0.0
                            || x < f64::from(i32::MIN)
                            || x > f64::from(i32::MAX)
                            || z < f64::from(i32::MIN)
                            || z > f64::from(i32::MAX)
                        {
                            continue;
                        }
                        candidate.x = x as i32;
                        candidate.z = z as i32;
                        if !connectors_match(
                            &old,
                            old_shape,
                            old_connector,
                            &candidate,
                            shape,
                            connector,
                        ) {
                            continue;
                        }
                        let Some(candidate_tiles) = planner_footprint(index, &candidate)? else {
                            continue;
                        };
                        let mut consumed = 0;
                        for road in planned {
                            if definition(index, road)?.shape != "straight"
                                || !footprint(index, road)?
                                    .iter()
                                    .all(|tile| candidate_tiles.contains(tile))
                            {
                                break;
                            }
                            consumed += 1;
                        }
                        if consumed != transition_length {
                            continue;
                        }
                        if let Some(next) = planned.get(consumed) {
                            if !roads_connected(&candidate, next)? {
                                continue;
                            }
                        }
                        return Ok(Some((candidate, consumed)));
                    }
                }
            }
        }
    }
    Ok(None)
}

fn trim_existing_endpoint(
    index: &CatalogIndex,
    planned: &mut Vec<PlacedRoad>,
    endpoint: (i32, i32),
    existing: &[GlobalRoadPiece],
) -> Result<(), WorldError> {
    let Some(first) = planned.first() else {
        return Ok(());
    };
    let shape = definition(index, first)?;
    let Some(axis) = straight_axis(shape) else {
        return Ok(());
    };
    let profile = &shape.profile;
    let covers_endpoint = existing.iter().try_fold(false, |found, piece| {
        let road = piece.placed();
        let other_shape = definition(index, &road)?;
        let other_axis = straight_axis(other_shape).or_else(|| {
            if other_shape.shape == "dead_end" {
                other_shape
                    .connectors
                    .first()
                    .map(|connector| matches!(connector.side, RoadSide::North | RoadSide::South))
            } else {
                None
            }
        });
        Ok::<_, WorldError>(
            found
                || (road.base_height == first.base_height
                    && other_shape.profile != *profile
                    && other_axis == Some(axis)
                    && footprint(index, &road)?.contains(&endpoint)),
        )
    })?;
    if !covers_endpoint {
        return Ok(());
    }
    let mut consumed = 0;
    for candidate in planned.iter() {
        if straight_axis(definition(index, candidate)?) != Some(axis) {
            break;
        }
        let candidate_tiles = footprint(index, candidate)?;
        let mut covered = false;
        for piece in existing {
            let road = piece.placed();
            let other_shape = definition(index, &road)?;
            let other_axis = straight_axis(other_shape).or_else(|| {
                if other_shape.shape == "dead_end" {
                    other_shape.connectors.first().map(|connector| {
                        matches!(connector.side, RoadSide::North | RoadSide::South)
                    })
                } else {
                    None
                }
            });
            if road.base_height == candidate.base_height
                && other_shape.profile != *profile
                && other_axis == Some(axis)
                && footprint(index, &road)?
                    .iter()
                    .any(|tile| candidate_tiles.contains(tile))
            {
                covered = true;
                break;
            }
        }
        if !covered {
            break;
        }
        consumed += 1;
    }
    if consumed < planned.len() {
        planned.drain(..consumed);
    }
    Ok(())
}

fn insert_transitions(
    index: &CatalogIndex,
    planned: &mut Vec<PlacedRoad>,
    path: &[(i32, i32)],
    existing: &[GlobalRoadPiece],
) -> Result<(), WorldError> {
    for reverse in [false, true] {
        if reverse {
            planned.reverse();
        }
        let endpoint = if reverse {
            *path.last().unwrap()
        } else {
            path[0]
        };
        trim_existing_endpoint(index, planned, endpoint, existing)?;
        if let Some((transition, consumed)) = endpoint_transition(index, planned, existing)? {
            planned.splice(..consumed, [transition]);
        }
        if reverse {
            planned.reverse();
        }
    }
    Ok(())
}

fn endpoint_conflict(
    index: &CatalogIndex,
    planned: &[PlacedRoad],
    path: &[(i32, i32)],
    existing: &[GlobalRoadPiece],
) -> Result<Option<RoadPreviewReason>, WorldError> {
    let first_direction = path
        .get(1)
        .and_then(|&next| Direction::between(path[0], next))
        .unwrap_or(Direction::South);
    let last_direction = path
        .len()
        .checked_sub(2)
        .and_then(|index| Direction::between(path[index], path[index + 1]))
        .unwrap_or(first_direction);
    for (road, side) in [
        (&planned[0], first_direction.opposite().side()),
        (planned.last().unwrap(), last_direction.side()),
    ] {
        let shape = definition(index, road)?;
        let Some(connector) = shape.connectors.iter().find(|c| c.side == side) else {
            continue;
        };
        let road_tiles = footprint(index, road)?;
        let (dx, dz) = match side {
            RoadSide::North => (0, 1),
            RoadSide::East => (1, 0),
            RoadSide::South => (0, -1),
            RoadSide::West => (-1, 0),
        };
        let adjacent = road_tiles
            .iter()
            .filter_map(|&(x, z)| anchor(i64::from(x) + dx, i64::from(z) + dz))
            .filter(|tile| !road_tiles.contains(tile))
            .collect::<BTreeSet<_>>();
        let (x, z) = connector_position(road, shape, connector);
        let width = road_profile(&connector.signature.profile)
            .ok_or_else(|| WorldError::InvalidEdit("unknown connector profile".into()))?
            .width_pixels;
        let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
            * crate::constants::grid::PIXELS_PER_METER;
        let mut conflict = None;
        let mut connected = false;
        for piece in existing {
            let mut other = piece.placed();
            let other_tiles = footprint(index, &other)?;
            if other_tiles.iter().any(|tile| road_tiles.contains(tile)) {
                continue;
            }
            let touches = other_tiles.iter().any(|tile| adjacent.contains(tile));
            if is_local2(&other.id) {
                other.id = "core:local_2/x".into();
                other.rot_mirror &= !((1 << 3) - 1);
            }
            let other_shape = definition(index, &other)?;
            for other_connector in &other_shape.connectors {
                let opposite = matches!(
                    (side, other_connector.side),
                    (RoadSide::North, RoadSide::South)
                        | (RoadSide::South, RoadSide::North)
                        | (RoadSide::East, RoadSide::West)
                        | (RoadSide::West, RoadSide::East)
                );
                if !opposite {
                    continue;
                }
                let (other_x, other_z) = connector_position(&other, other_shape, other_connector);
                let (along, across) = if matches!(side, RoadSide::North | RoadSide::South) {
                    ((z - other_z).abs(), (x - other_x).abs())
                } else {
                    ((x - other_x).abs(), (z - other_z).abs())
                };
                let other_width = road_profile(&other_connector.signature.profile)
                    .ok_or_else(|| WorldError::InvalidEdit("unknown connector profile".into()))?
                    .width_pixels;
                if along > tolerance || across >= f64::from(width + other_width) / 2.0 - tolerance {
                    continue;
                }
                if connectors_match(road, shape, connector, &other, other_shape, other_connector) {
                    connected = true;
                    break;
                }
                let code = if road.base_height != other.base_height {
                    "height_mismatch"
                } else if connector.signature.profile != other_connector.signature.profile {
                    "invalid_profile_transition"
                } else {
                    "connector_mismatch"
                };
                conflict = Some(RoadPreviewReason {
                    code,
                    tiles: vec![(road.x, road.z), (other.x, other.z)],
                });
            }
            if touches && !connected && conflict.is_none() {
                conflict = Some(RoadPreviewReason {
                    code: if road.base_height == other.base_height {
                        "connector_mismatch"
                    } else {
                        "height_mismatch"
                    },
                    tiles: vec![(road.x, road.z), (other.x, other.z)],
                });
            }
            if connected {
                break;
            }
        }
        if !connected && conflict.is_some() {
            return Ok(conflict);
        }
    }
    Ok(None)
}

fn straight_axis(shape: &RoadPiece) -> Option<bool> {
    if shape.shape != "straight" {
        return None;
    }
    through_axis(shape)
}

fn through_axis(shape: &RoadPiece) -> Option<bool> {
    let vertical = shape.connectors.iter().any(|c| c.side == RoadSide::North)
        && shape.connectors.iter().any(|c| c.side == RoadSide::South);
    let horizontal = shape.connectors.iter().any(|c| c.side == RoadSide::East)
        && shape.connectors.iter().any(|c| c.side == RoadSide::West);
    if vertical == horizontal {
        None
    } else {
        Some(vertical)
    }
}

fn extend_intersection_endpoints(
    index: &CatalogIndex,
    planned: &mut Vec<PlacedRoad>,
    path: &[(i32, i32)],
    existing: &[GlobalRoadPiece],
) -> Result<(), WorldError> {
    if path.len() < 2 {
        return Ok(());
    }
    for reverse in [false, true] {
        if reverse {
            planned.reverse();
        }
        let endpoint = if reverse {
            *path.last().unwrap()
        } else {
            path[0]
        };
        let direction = if reverse {
            Direction::between(path[path.len() - 2], endpoint).unwrap()
        } else {
            Direction::between(endpoint, path[1]).unwrap()
        };
        let outward = if reverse {
            direction
        } else {
            direction.opposite()
        };
        let delta = match outward {
            Direction::North => (0, 1),
            Direction::East => (1, 0),
            Direction::South => (0, -1),
            Direction::West => (-1, 0),
        };
        let Some(tile) = anchor(
            i64::from(endpoint.0) + delta.0,
            i64::from(endpoint.1) + delta.1,
        ) else {
            if reverse {
                planned.reverse();
            }
            continue;
        };
        let first = &planned[0];
        let profile = &definition(index, first)?.profile;
        let profile_data = road_profile(profile)
            .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road profile {profile}")))?;
        let offset = i64::from(profile_data.width_tiles - 1) / 2;
        let origin = if direction.vertical() {
            anchor(i64::from(tile.0) - offset, i64::from(tile.1))
        } else {
            anchor(i64::from(tile.0), i64::from(tile.1) + offset)
        };
        if let Some(origin) = origin {
            for mut candidate in variants(
                index,
                profile,
                "straight",
                origin,
                direction.opposite(),
                direction,
                profile_data.backward_lanes == 0,
            )? {
                candidate.base_height = first.base_height;
                if !roads_connected(&candidate, first)? {
                    continue;
                }
                let candidate_tiles = footprint(index, &candidate)?;
                let mut intersects = false;
                for piece in existing {
                    let old = piece.placed();
                    let old_shape = definition(index, &old)?;
                    if old.base_height == first.base_height
                        && matches!(old_shape.shape.as_str(), "straight" | "t")
                        && through_axis(old_shape) == Some(!direction.vertical())
                        && !roads_connected(first, &old)?
                        && footprint(index, &old)?
                            .iter()
                            .any(|tile| candidate_tiles.contains(tile))
                    {
                        intersects = true;
                        break;
                    }
                }
                if intersects {
                    planned.insert(0, candidate);
                    break;
                }
            }
        }
        if reverse {
            planned.reverse();
        }
    }
    Ok(())
}

fn intersection_has_axis(shape: &RoadPiece, profile: &str, vertical: bool) -> bool {
    let sides = if vertical {
        [RoadSide::North, RoadSide::South]
    } else {
        [RoadSide::East, RoadSide::West]
    };
    sides.iter().all(|side| {
        shape
            .connectors
            .iter()
            .any(|c| c.side == *side && c.signature.profile == profile)
    })
}

fn intersection_has_side_on_axis(shape: &RoadPiece, profile: &str, vertical: bool) -> bool {
    shape.connectors.iter().any(|connector| {
        connector.signature.profile == profile
            && matches!(connector.side, RoadSide::North | RoadSide::South) == vertical
    })
}

fn insert_intersections(
    index: &CatalogIndex,
    bounds: crate::world::WorldBounds,
    planned: &mut Vec<PlacedRoad>,
    existing: &mut Vec<GlobalRoadPiece>,
) -> Result<(), WorldError> {
    let mut position = 0;
    while position < planned.len() {
        let current = &planned[position];
        let current_shape = definition(index, current)?;
        let Some(current_axis) = straight_axis(current_shape) else {
            position += 1;
            continue;
        };
        let current_tiles = footprint(index, current)?;
        let mut replacement = None;
        'crossings: for old_piece in existing.iter() {
            let old = old_piece.placed();
            if old.base_height != current.base_height {
                continue;
            }
            let old_shape = definition(index, &old)?;
            let Some(old_axis) = through_axis(old_shape) else {
                continue;
            };
            if !matches!(old_shape.shape.as_str(), "straight" | "t") {
                continue;
            }
            if old_axis == current_axis || (is_local2(&old.id) && is_local2(&current.id)) {
                continue;
            }
            let old_tiles = footprint(index, &old)?;
            let Some(&overlap) = current_tiles.iter().find(|tile| old_tiles.contains(tile)) else {
                continue;
            };
            for (id, shapes) in &index.variants {
                if !matches!(shapes[0].shape.as_str(), "t" | "x" | "ramp_junction")
                    || (shapes[0].shape == "t" && position > 0 && position + 1 < planned.len())
                {
                    continue;
                }
                for (rotation, shape) in shapes.iter().enumerate() {
                    if !intersection_has_side_on_axis(shape, &current_shape.profile, current_axis)
                        || !intersection_has_axis(shape, &old_shape.profile, old_axis)
                    {
                        continue;
                    }
                    for &[dx, dz] in &shape.footprint.mask {
                        let Some((x, z)) = anchor(
                            i64::from(overlap.0) - i64::from(dx),
                            i64::from(overlap.1) + i64::from(dz),
                        ) else {
                            continue;
                        };
                        let candidate = PlacedRoad {
                            id: id.clone(),
                            x,
                            z,
                            rot_mirror: rotation as u8 | (old.rot_mirror & !((1 << 3) - 1)),
                            base_height: current.base_height,
                            flags: old.flags,
                            regional_id: old.regional_id,
                            overrides_index: old.overrides_index,
                        };
                        let Some(candidate_tiles) = planner_footprint(index, &candidate)? else {
                            continue;
                        };
                        if candidate_tiles
                            .iter()
                            .any(|&(x, z)| !bounds.contains_tile(x, z))
                        {
                            continue;
                        }
                        let mut old_indices = Vec::new();
                        let mut old_covered = BTreeSet::new();
                        let mut valid = true;
                        for (i, piece) in existing.iter().enumerate() {
                            let road = piece.placed();
                            if road.base_height != candidate.base_height {
                                continue;
                            }
                            let tiles: BTreeSet<_> = footprint(index, &road)?.into_iter().collect();
                            if tiles.is_disjoint(&candidate_tiles) {
                                continue;
                            }
                            let road_shape = definition(index, &road)?;
                            if road_shape.profile != old_shape.profile
                                || !matches!(road_shape.shape.as_str(), "straight" | "t")
                                || through_axis(road_shape) != Some(old_axis)
                                || !tiles.is_subset(&candidate_tiles)
                                || (road.flags & !ONEWAY_REVERSE) != (old.flags & !ONEWAY_REVERSE)
                                || road.regional_id != old.regional_id
                                || road.overrides_index != old.overrides_index
                                || (road.rot_mirror & !((1 << 3) - 1))
                                    != (old.rot_mirror & !((1 << 3) - 1))
                                || (road.overrides_index
                                    != crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX
                                        as u16
                                    && (piece.cx != candidate.x.div_euclid(CHUNK_SIDE as i32)
                                        || piece.cz != candidate.z.div_euclid(CHUNK_SIDE as i32)))
                            {
                                valid = false;
                                break;
                            }
                            old_covered.extend(tiles);
                            old_indices.push(i);
                        }
                        if !valid
                            || old_covered.is_empty()
                            || !old_covered.is_subset(&candidate_tiles)
                        {
                            continue;
                        }
                        let mut planned_indices = Vec::new();
                        for (i, road) in planned.iter().enumerate() {
                            let tiles: BTreeSet<_> = footprint(index, road)?.into_iter().collect();
                            if tiles.is_disjoint(&candidate_tiles) {
                                continue;
                            }
                            let road_shape = definition(index, road)?;
                            if road_shape.profile != current_shape.profile
                                || straight_axis(road_shape) != Some(current_axis)
                                || !tiles.is_subset(&candidate_tiles)
                            {
                                valid = false;
                                break;
                            }
                            planned_indices.push(i);
                        }
                        if !valid || planned_indices.is_empty() {
                            continue;
                        }
                        let flags = if road_profile(&shape.profile)
                            .is_some_and(|profile| profile.backward_lanes == 0)
                        {
                            vec![old.flags, old.flags ^ ONEWAY_REVERSE]
                        } else {
                            vec![old.flags]
                        };
                        for flag in flags {
                            let mut candidate = candidate.clone();
                            candidate.flags = flag;
                            let mut connected = true;
                            for &i in &planned_indices {
                                for neighbor in [i.checked_sub(1), i.checked_add(1)] {
                                    let Some(neighbor) = neighbor else { continue };
                                    if planned_indices.contains(&neighbor) {
                                        continue;
                                    }
                                    if let Some(road) = planned.get(neighbor) {
                                        if !roads_connected(&candidate, road)? {
                                            connected = false;
                                        }
                                    }
                                }
                            }
                            for &i in &old_indices {
                                let road = existing[i].placed();
                                for (j, neighbor) in existing.iter().enumerate() {
                                    if old_indices.contains(&j) {
                                        continue;
                                    }
                                    let neighbor = neighbor.placed();
                                    if roads_connected(&road, &neighbor)?
                                        && !roads_connected(&candidate, &neighbor)?
                                    {
                                        connected = false;
                                    }
                                }
                            }
                            if connected {
                                replacement = Some((candidate, old_indices, planned_indices));
                                break 'crossings;
                            }
                        }
                    }
                }
            }
        }
        if let Some((candidate, old_indices, planned_indices)) = replacement {
            for &i in old_indices.iter().rev() {
                existing.remove(i);
            }
            let first = planned_indices[0];
            for &i in planned_indices.iter().rev() {
                planned.remove(i);
            }
            planned.insert(first, candidate);
            position = first + 1;
        } else {
            position += 1;
        }
    }
    Ok(())
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn preview_road(
        &mut self,
        path: &[(i32, i32)],
        profile: &str,
        height_mode: RoadHeightMode,
        level: f64,
    ) -> Result<RoadPreview, WorldError> {
        Ok(prepare(self, path, profile, height_mode, level)?.preview)
    }

    pub fn build_road_path(
        &mut self,
        path: &[(i32, i32)],
        profile: &str,
        height_mode: RoadHeightMode,
        level: f64,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let plan = prepare(self, path, profile, height_mode, level)?;
        if plan.preview.status == "red" {
            let reason = &plan.preview.reasons[0];
            return Err(WorldError::InvalidEdit(format!(
                "road build rejected: {} at {:?}",
                reason.code, reason.tiles
            )));
        }
        apply_prepared_road_changes(self, plan.edits)?;
        Ok(plan.changed)
    }
}

fn prepare<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    waypoints: &[(i32, i32)],
    profile: &str,
    height_mode: RoadHeightMode,
    level: f64,
) -> Result<PreparedRoad, WorldError> {
    world.require_road_catalog()?;
    let path = match expand_path(world.bounds(), waypoints) {
        Ok(path) => path,
        Err(reason) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                reason.code,
                reason.tiles,
                Vec::new(),
            )));
        }
    };
    if !level.is_finite() || level.fract() != 0.0 {
        return Err(WorldError::InvalidEdit("invalid road height level".into()));
    }
    let index = catalog()?;
    let mut planned = match geometry(index, profile, &path)? {
        Ok(pieces) => pieces,
        Err(reason) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                reason.code,
                reason.tiles,
                Vec::new(),
            )));
        }
    };
    let collect_tiles = |roads: &[PlacedRoad]| -> Result<BTreeSet<(i32, i32)>, WorldError> {
        let mut tiles = BTreeSet::new();
        for road in roads {
            tiles.extend(footprint(index, road)?);
        }
        Ok(tiles)
    };
    let mut tiles = collect_tiles(&planned)?;
    for &tile in &tiles {
        if !world.bounds().contains_tile(tile.0, tile.1) {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "outside_world",
                vec![tile],
                planned,
            )));
        }
    }
    let mut affected = affected_tiles(&tiles.iter().copied().collect::<Vec<_>>());
    let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let mut keys = candidate_anchor_chunks(index, world.bounds(), &query);
    let (mut chunks, mut pieces) = existing_global_pieces(world, &keys)?;
    let height = match terrain_height(&chunks, &tiles)? {
        Ok(height) => height,
        Err(invalid) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "terrain_not_supported_yet",
                invalid,
                planned,
            )));
        }
    };
    if height_mode == RoadHeightMode::Fixed && level != 0.0 {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "terrain_not_supported_yet",
            path,
            planned,
        )));
    }
    for road in &mut planned {
        road.base_height = height;
    }
    extend_intersection_endpoints(index, &mut planned, &path, &pieces)?;
    insert_transitions(index, &mut planned, &path, &pieces)?;
    tiles = collect_tiles(&planned)?;
    if let Some(&tile) = tiles
        .iter()
        .find(|&&(x, z)| !world.bounds().contains_tile(x, z))
    {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "outside_world",
            vec![tile],
            planned,
        )));
    }
    affected = affected_tiles(&tiles.iter().copied().collect::<Vec<_>>());
    let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let next_keys = candidate_anchor_chunks(index, world.bounds(), &query);
    if next_keys != keys {
        keys = next_keys;
        (chunks, pieces) = existing_global_pieces(world, &keys)?;
    }
    match terrain_height(&chunks, &tiles)? {
        Ok(actual) if actual == height => {}
        Ok(_) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "terrain_not_supported_yet",
                tiles.into_iter().collect(),
                planned,
            )));
        }
        Err(invalid) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "terrain_not_supported_yet",
                invalid,
                planned,
            )));
        }
    }
    if let Some(reason) = endpoint_conflict(index, &planned, &path, &pieces)? {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            reason.code,
            reason.tiles,
            planned,
        )));
    }
    let before_intersections = planned.clone();
    let original;
    loop {
        let current = pieces
            .iter()
            .map(GlobalRoadPiece::placed)
            .collect::<BTreeSet<_>>();
        let mut candidate_pieces = pieces.clone();
        let mut candidate_plan = before_intersections.clone();
        insert_intersections(
            index,
            world.bounds(),
            &mut candidate_plan,
            &mut candidate_pieces,
        )?;
        let candidate_tiles = collect_tiles(&candidate_plan)?;
        let next_affected = affected_tiles(&candidate_tiles.iter().copied().collect::<Vec<_>>());
        let query = affected_tiles(&next_affected.iter().copied().collect::<Vec<_>>());
        let next_keys = candidate_anchor_chunks(index, world.bounds(), &query);
        if !next_keys.is_subset(&keys) {
            keys.extend(next_keys);
            (chunks, pieces) = existing_global_pieces(world, &keys)?;
            continue;
        }
        original = current;
        tiles = candidate_tiles;
        affected = next_affected;
        planned = candidate_plan;
        pieces = candidate_pieces;
        break;
    }
    match terrain_height(&chunks, &tiles)? {
        Ok(actual) if actual == height => {}
        Ok(_) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "terrain_not_supported_yet",
                tiles.into_iter().collect(),
                planned,
            )));
        }
        Err(invalid) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "terrain_not_supported_yet",
                invalid,
                planned,
            )));
        }
    }
    let mut occupied = occupancy(index, &pieces, &tiles)?;
    for road in &planned {
        let shape = footprint(index, road)?;
        let local_reused = is_local2(&road.id)
            && shape.iter().all(|tile| {
                occupied.get(tile).into_iter().flatten().any(|&piece| {
                    let existing = &pieces[piece];
                    existing.piece.base_height == road.base_height && is_local2(&existing.id)
                })
            });
        let same_piece_reused = shape.first().is_some_and(|tile| {
            occupied.get(tile).into_iter().flatten().any(|&piece| {
                let existing = pieces[piece].placed();
                existing.id == road.id
                    && existing.x == road.x
                    && existing.z == road.z
                    && existing.base_height == road.base_height
                    && (existing.rot_mirror & ((1 << 3) - 1)) == (road.rot_mirror & ((1 << 3) - 1))
                    && (existing.flags & ONEWAY_REVERSE) == (road.flags & ONEWAY_REVERSE)
            })
        });
        if local_reused || same_piece_reused {
            continue;
        }
        for &tile in &shape {
            let existing = occupied.entry(tile).or_default();
            match require_clearance(index, &pieces, existing, road) {
                Ok(()) => {}
                Err(WorldError::InvalidEdit(_)) => {
                    return Ok(PreparedRoad::rejected(RoadPreview::red(
                        "footprint_occupied",
                        vec![tile],
                        planned,
                    )));
                }
                Err(error) => return Err(error),
            }
            existing.push(pieces.len());
        }
        pieces.push(GlobalRoadPiece::from_placed(road));
    }
    recalc_local_pieces(index, &mut pieces, &affected)?;
    let mut intersection_tiles = BTreeSet::new();
    for piece in &pieces {
        let road = piece.placed();
        if !original.contains(&road)
            && matches!(definition(index, &road)?.shape.as_str(), "t" | "x")
        {
            intersection_tiles.extend(footprint(index, &road)?);
        }
    }
    if !intersection_tiles.is_empty() {
        match terrain_height(&chunks, &intersection_tiles)? {
            Ok(actual) if actual == height => {}
            Ok(_) => {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    "terrain_not_supported_yet",
                    intersection_tiles.into_iter().collect(),
                    planned,
                )));
            }
            Err(invalid) => {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    "terrain_not_supported_yet",
                    invalid,
                    planned,
                )));
            }
        }
    }
    validate_local_intersections(index, &chunks, &pieces, &affected)?;
    let mut visible = BTreeSet::new();
    for piece in &pieces {
        let road = piece.placed();
        if !original.contains(&road)
            || (road.base_height == height
                && footprint(index, &road)?
                    .iter()
                    .any(|tile| tiles.contains(tile)))
        {
            visible.insert(road);
        }
    }
    let (edits, changed) = prepare_road_changes(world, &chunks, &pieces, &keys)?;
    Ok(PreparedRoad {
        preview: RoadPreview::green(visible.into_iter().collect()),
        edits,
        changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::road_profiles::ROAD_PROFILES;
    use crate::world::{FlatSource, WorldBounds};

    fn world() -> ChunkWorld<FlatSource> {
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

    fn stored_roads(world: &ChunkWorld<FlatSource>) -> BTreeSet<PlacedRoad> {
        let mut roads = BTreeSet::new();
        for (cx, cz, encoded) in world.modified_chunks() {
            let data = decode_chunk(&encoded).unwrap();
            let section = decode_roads_section(&data.roads).unwrap();
            roads.extend(section_placements(cx, cz, &section).unwrap());
        }
        roads
    }

    #[test]
    fn all_profiles_plan_straights_and_sharp_turns_without_mutating_preview() {
        let paths = [
            vec![(0, -6), (0, 6)],
            vec![(0, -6), (0, 0), (6, 0)],
            vec![(0, -6), (0, 0), (6, 0), (6, 6)],
        ];
        for profile in ROAD_PROFILES {
            for (case, path) in paths.iter().enumerate() {
                let mut world = world();
                let preview = world
                    .preview_road(path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    preview.status, "green",
                    "{} case {case}: {:?}",
                    profile.id, preview.reasons
                );
                assert!(world.modified_chunks().is_empty());
                assert_eq!(
                    preview
                        .pieces
                        .iter()
                        .filter(|road| road.id.ends_with("/turn_90"))
                        .count(),
                    case,
                    "{} case {case}",
                    profile.id
                );
                world
                    .build_road_path(path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                for road in &preview.pieces {
                    assert!(
                        world.road_pieces_at(road.x, road.z).unwrap().contains(road),
                        "{} missing {road:?}",
                        profile.id
                    );
                }
                let built = world.modified_chunks();
                world.undo().unwrap();
                for road in &preview.pieces {
                    assert!(world.road_pieces_at(road.x, road.z).unwrap().is_empty());
                }
                world.redo().unwrap();
                assert_eq!(world.modified_chunks(), built);
            }
        }
    }

    #[test]
    fn sharp_turns_connect_in_all_directions_without_extra_tiles() {
        let directions = [(0, 1), (1, 0), (0, -1), (-1, 0)];
        for profile in ROAD_PROFILES {
            let width = profile.width_tiles;
            let offset = (width - 1) / 2;
            for direction in 0..4 {
                for turn in [1, 3] {
                    let (dx, dz) = directions[direction];
                    let (tx, tz) = directions[(direction + turn) % directions.len()];
                    let path = [
                        (-6 * dx, -6 * dz),
                        (0, 0),
                        (6 * tx, 6 * tz),
                        (6 * (tx + dx), 6 * (tz + dz)),
                    ];
                    let mut world = world();
                    let preview = world
                        .preview_road(&path, profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    assert_eq!(
                        preview.status, "green",
                        "{} {path:?}: {:?}",
                        profile.id, preview.reasons
                    );
                    let corners = preview
                        .pieces
                        .iter()
                        .filter(|road| road.id.ends_with("/turn_90"))
                        .collect::<Vec<_>>();
                    assert_eq!(corners.len(), 2, "{} {path:?}", profile.id);
                    for corner in corners {
                        assert_eq!(
                            footprint(catalog().unwrap(), corner).unwrap().len(),
                            (width * width) as usize
                        );
                    }
                    let expanded = expand_path(world.bounds(), &path).unwrap();
                    let mut allowed = BTreeSet::new();
                    for (i, &(x, z)) in expanded.iter().enumerate() {
                        let before = i
                            .checked_sub(1)
                            .and_then(|j| Direction::between(expanded[j], expanded[i]));
                        let after = expanded
                            .get(i + 1)
                            .and_then(|&next| Direction::between(expanded[i], next));
                        if let Some(dir) = before.or(after) {
                            for side in 0..width {
                                allowed.insert(if dir.vertical() {
                                    (x - offset + side, z)
                                } else {
                                    (x, z + offset - side)
                                });
                            }
                        }
                        if let (Some(a), Some(b)) = (before, after) {
                            if a != b {
                                for x_offset in 0..width {
                                    for z_offset in 0..width {
                                        allowed
                                            .insert((x - offset + x_offset, z + offset - z_offset));
                                    }
                                }
                            }
                        }
                    }
                    for road in &preview.pieces {
                        for tile in footprint(catalog().unwrap(), road).unwrap() {
                            assert!(allowed.contains(&tile), "{} {path:?} {tile:?}", profile.id);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn unsupported_terrain_and_outside_world_are_red_and_do_not_build() {
        let mut world = world();
        let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        data.heights[0] = 1;
        world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();
        let before = world.modified_chunks();
        let path = [(0, 0), (2, 0)];
        let preview = world
            .preview_road(&path, "local_2", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "terrain_not_supported_yet");
        assert!(world
            .build_road_path(&path, "local_2", RoadHeightMode::Follow, 0.0)
            .is_err());
        assert_eq!(world.modified_chunks(), before);
        assert_eq!(
            world
                .preview_road(&[(63, 0), (64, 0)], "local_2", RoadHeightMode::Follow, 0.0)
                .unwrap()
                .reasons[0]
                .code,
            "outside_world"
        );
    }

    #[test]
    fn flat_height_modes_preserve_ground_and_reject_elevated_levels() {
        let path = [(4, 4), (4, 8)];
        for mode in [
            RoadHeightMode::Follow,
            RoadHeightMode::Hold,
            RoadHeightMode::Fixed,
        ] {
            let mut world = world();
            let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
            data.heights.fill(2);
            world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();
            let before = world.modified_chunks();
            let preview = world.preview_road(&path, "local_2", mode, 0.0).unwrap();
            assert_eq!(preview.status, "green");
            assert!(preview.pieces.iter().all(|road| road.base_height == 2));
            assert!(preview.terrain_changes.is_empty());
            assert_eq!(world.modified_chunks(), before);
            world.build_road_path(&path, "local_2", mode, 0.0).unwrap();
            assert_eq!(world.road_pieces_at(4, 6).unwrap()[0].base_height, 2);
        }
        let mut world = world();
        let preview = world
            .preview_road(&path, "local_2", RoadHeightMode::Fixed, 1.0)
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "terrain_not_supported_yet");
        assert!(world
            .build_road_path(&path, "local_2", RoadHeightMode::Fixed, 1.0)
            .is_err());
        assert!(world.modified_chunks().is_empty());
    }

    #[test]
    fn connecting_local_paths_updates_t_and_x_in_preview_and_world() {
        for (path, expected) in [
            (vec![(0, -6), (0, -1)], "core:local_2/t"),
            (vec![(0, -6), (0, 6)], "core:local_2/x"),
        ] {
            let mut world = world();
            world
                .build_road_path(&[(-6, 0), (6, 0)], "local_2", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let preview = world
                .preview_road(&path, "local_2", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{:?}", preview.reasons);
            assert!(
                preview.pieces.iter().any(|road| road.id == expected),
                "{expected} missing from {:?}",
                preview.pieces
            );
            world
                .build_road_path(&path, "local_2", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(world.road_pieces_at(0, 0).unwrap()[0].id, expected);
        }
    }

    #[test]
    fn one_way_paths_form_directionally_compatible_t_and_x() {
        for (path, shape) in [
            (vec![(0, -6), (0, -1)], "/t"),
            (vec![(0, -6), (0, 0)], "/t"),
            (vec![(0, -6), (0, 6)], "/x"),
        ] {
            let mut world = world();
            world
                .build_road_path(
                    &[(-6, 0), (6, 0)],
                    "local_2_oneway",
                    RoadHeightMode::Follow,
                    0.0,
                )
                .unwrap();
            let preview = world
                .preview_road(&path, "local_2_oneway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{path:?}: {:?}", preview.reasons);
            world
                .build_road_path(&path, "local_2_oneway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
            assert!(junction.id.ends_with(shape), "{junction:?}");
            for tile in [(-1, 0), (1, 0), (0, -1)] {
                let neighbor = world.road_pieces_at(tile.0, tile.1).unwrap();
                assert!(
                    roads_connected(&junction, &neighbor[0]).unwrap(),
                    "{tile:?}"
                );
            }
            if shape == "/t" {
                let extension = [(0, 1), (0, 6)];
                let preview = world
                    .preview_road(&extension, "local_2_oneway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(preview.status, "green", "{:?}", preview.reasons);
                world
                    .build_road_path(&extension, "local_2_oneway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
                assert!(junction.id.ends_with("/x"), "{junction:?}");
                let north = world.road_pieces_at(0, 1).unwrap().remove(0);
                assert!(roads_connected(&junction, &north).unwrap());
            }
        }
    }

    #[test]
    fn connects_different_widths_with_a_transition() {
        for (old_profile, profile) in [
            ("avenue_4", "local_2"),
            ("local_2", "avenue_4"),
            ("highway_6", "highway_4"),
            ("highway_4", "highway_6"),
        ] {
            for (old_path, path) in [
                (vec![(0, -6), (0, 0)], vec![(0, 1), (0, 7)]),
                (vec![(-6, 0), (0, 0)], vec![(1, 0), (7, 0)]),
                (vec![(0, 6), (0, 0)], vec![(0, -1), (0, -7)]),
                (vec![(6, 0), (0, 0)], vec![(-1, 0), (-7, 0)]),
                (vec![(0, -6), (0, 0)], vec![(0, 7), (0, 1)]),
            ] {
                let mut world = world();
                world
                    .build_road_path(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let preview = world
                    .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    preview.status, "green",
                    "{old_profile}->{profile}: {:?}",
                    preview.reasons
                );
                let transition = preview
                    .pieces
                    .iter()
                    .find(|road| road.id.contains("/transition_"))
                    .unwrap_or_else(|| panic!("{old_profile}->{profile}: {:?}", preview.pieces))
                    .clone();
                world
                    .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let old = world.road_pieces_at(old_path[1].0, old_path[1].1).unwrap();
                assert!(
                    old.iter()
                        .any(|road| roads_connected(road, &transition).unwrap()),
                    "{old_profile}->{profile} disconnected from {old:?}: {transition:?}"
                );
                assert!(
                    preview.pieces.iter().any(|road| {
                        road.id.ends_with("/straight")
                            && roads_connected(road, &transition).unwrap()
                    }),
                    "{old_profile}->{profile} disconnected from new path"
                );
            }
        }
    }

    #[test]
    fn preview_matches_all_changes_to_existing_roads_across_chunks() {
        for (old_profile, old_path, profile, path) in [
            (
                "local_2",
                vec![(9, 0), (21, 0)],
                "local_2",
                vec![(15, -6), (15, -1)],
            ),
            (
                "avenue_4",
                vec![(15, -6), (15, 6)],
                "local_2",
                vec![(9, 0), (21, 0)],
            ),
            (
                "avenue_4",
                vec![(15, -6), (15, 6)],
                "avenue_4",
                vec![(9, 0), (21, 0)],
            ),
            (
                "local_2",
                vec![(15, -6), (15, 0)],
                "avenue_4",
                vec![(15, 1), (15, 7)],
            ),
        ] {
            let mut world = world();
            world
                .build_road_path(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let before = stored_roads(&world);
            let preview = world
                .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{:?}", preview.reasons);
            assert_eq!(stored_roads(&world), before);
            world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let after = stored_roads(&world);
            let shown = preview.pieces.into_iter().collect::<BTreeSet<_>>();
            assert!(shown.is_subset(&after));
            assert!(after.difference(&before).all(|road| shown.contains(road)));
        }
    }

    #[test]
    fn crossing_avenues_replaces_the_overlap_with_an_intersection() {
        let mut world = world();
        world
            .build_road_path(&[(0, -6), (0, 6)], "avenue_4", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let path = [(-6, 0), (6, 0)];
        let preview = world
            .preview_road(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        assert!(preview
            .pieces
            .iter()
            .any(|road| road.id == "core:avenue_4/x_avenue_4"));
        world
            .build_road_path(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(
            world.road_pieces_at(0, 0).unwrap()[0].id,
            "core:avenue_4/x_avenue_4"
        );
        let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
        for (x, z) in [(0, 1), (2, 0), (0, -2), (-1, 0)] {
            let neighbor = world.road_pieces_at(x, z).unwrap();
            assert!(
                neighbor
                    .iter()
                    .any(|road| roads_connected(&junction, road).unwrap()),
                "{junction:?} is disconnected at {:?}: {neighbor:?}",
                (x, z)
            );
        }
    }

    #[test]
    fn intersection_preserves_metadata_and_rejects_conflicting_metadata() {
        for conflicting in [false, true] {
            let mut world = world();
            world
                .build_road_path(&[(8, 4), (8, 12)], "avenue_4", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
            let mut section = decode_roads_section(&chunk.roads).unwrap();
            section.overrides = vec!["{\"future\":true}".into()];
            for piece in &mut section.pieces {
                piece.flags = 0b1000_0010;
                piece.rot_mirror |= 0b1000_0000;
                piece.regional_id = 37;
                piece.overrides_index = 0;
                if conflicting && piece.z == 8 {
                    piece.flags |= 0b0100_0000;
                }
            }
            chunk.roads = encode_roads_section(&section).unwrap();
            world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
            let before = world.modified_chunks();
            let path = [(4, 8), (12, 8)];
            let preview = world
                .preview_road(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
                .unwrap();
            if conflicting {
                assert_eq!(preview.status, "red");
                assert!(world
                    .build_road_path(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
                    .is_err());
                assert_eq!(world.modified_chunks(), before);
            } else {
                assert_eq!(preview.status, "green", "{:?}", preview.reasons);
                let expected = preview
                    .pieces
                    .iter()
                    .find(|road| road.id == "core:avenue_4/x_avenue_4")
                    .unwrap();
                assert_eq!(expected.flags, 0b1000_0010);
                assert_eq!(expected.rot_mirror & 0b1000_0000, 0b1000_0000);
                assert_eq!(expected.regional_id, 37);
                assert_eq!(expected.overrides_index, 0);
                world
                    .build_road_path(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert!(world.road_pieces_at(8, 8).unwrap().contains(expected));
                let chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
                assert_eq!(
                    decode_roads_section(&chunk.roads).unwrap().overrides,
                    section.overrides
                );
            }
        }
    }

    #[test]
    fn highway_crossings_are_rejected_without_edits() {
        for highway in ["highway_4", "highway_6"] {
            for profile in ["local_2", "avenue_4", "ramp_1", "highway_4"] {
                let mut world = world();
                world
                    .build_road_path(&[(0, -6), (0, 6)], highway, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let before = world.modified_chunks();
                let path = [(-6, 0), (6, 0)];
                let preview = world
                    .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(preview.status, "red", "{highway} x {profile}");
                assert!(!preview.reasons.is_empty());
                assert!(world
                    .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                    .is_err());
                assert_eq!(world.modified_chunks(), before);
            }
            let mut world = world();
            world
                .build_road_path(&[(0, -6), (0, 6)], highway, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let before = world.modified_chunks();
            let offset = (road_profile(highway).unwrap().width_tiles - 1) / 2;
            let path = [(-6, 0), (-offset - 1, 0)];
            let preview = world
                .preview_road(&path, "local_2", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "red", "adjacent to {highway}");
            assert!(world
                .build_road_path(&path, "local_2", RoadHeightMode::Follow, 0.0)
                .is_err());
            assert_eq!(world.modified_chunks(), before);
        }
    }

    #[test]
    fn adjacent_endpoint_cannot_silently_disconnect_from_a_turn() {
        let mut world = world();
        world
            .build_road_path(
                &[(0, -6), (0, 0), (6, 0)],
                "avenue_4",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        let before = world.modified_chunks();
        let path = [(-6, 0), (-1, 0)];
        let preview = world
            .preview_road(&path, "local_2", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "connector_mismatch");
        assert!(world
            .build_road_path(&path, "local_2", RoadHeightMode::Follow, 0.0)
            .is_err());
        assert_eq!(world.modified_chunks(), before);
    }

    #[test]
    fn adjacent_paths_connect_to_wide_and_ramp_intersections() {
        for (old_profile, old_path, profile, path, junction_id) in [
            (
                "avenue_4",
                vec![(0, -6), (0, 6)],
                "local_2",
                vec![(-6, 0), (-1, 0)],
                "core:avenue_4/x_local_2",
            ),
            (
                "local_2",
                vec![(-6, 0), (6, 0)],
                "avenue_4",
                vec![(0, -6), (0, -1)],
                "core:avenue_4/x_local_2",
            ),
            (
                "local_2",
                vec![(-6, 0), (6, 0)],
                "ramp_1",
                vec![(0, -6), (0, -1)],
                "core:ramp_1/ramp_junction",
            ),
        ] {
            for turns in 0..4 {
                for reverse in [false, true] {
                    let rotate = |&(mut x, mut z): &(i32, i32)| {
                        for _ in 0..turns {
                            (x, z) = (-z, x);
                        }
                        (x, z)
                    };
                    let old_path = old_path.iter().map(rotate).collect::<Vec<_>>();
                    let mut path = path.iter().map(rotate).collect::<Vec<_>>();
                    if reverse {
                        path.reverse();
                    }
                    let mut world = world();
                    world
                        .build_road_path(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let preview = world
                        .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    assert_eq!(
                        preview.status, "green",
                        "{old_profile} + {profile} {path:?}: {:?}",
                        preview.reasons
                    );
                    let junction = preview
                        .pieces
                        .iter()
                        .find(|road| road.id == junction_id)
                        .unwrap_or_else(|| {
                            panic!(
                                "{old_profile} + {profile} {path:?}: no junction in {:?}",
                                preview.pieces
                            )
                        });
                    assert!(
                        preview.pieces.iter().any(|road| {
                            road.id == format!("core:{profile}/straight")
                                && roads_connected(junction, road).unwrap()
                        }),
                        "{old_profile} + {profile} {path:?} is disconnected"
                    );
                    world
                        .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    assert!(world
                        .road_pieces_at(junction.x, junction.z)
                        .unwrap()
                        .contains(junction));
                    let neighbors = expand_path(world.bounds(), &old_path)
                        .unwrap()
                        .into_iter()
                        .flat_map(|(x, z)| world.road_pieces_at(x, z).unwrap())
                        .filter(|road| road != junction && roads_connected(junction, road).unwrap())
                        .collect::<BTreeSet<_>>();
                    assert!(
                        neighbors.len() >= 2,
                        "{old_profile} + {profile} {path:?} disconnects the existing road"
                    );
                }
            }
        }
    }

    #[test]
    fn crossing_local_and_avenue_preserves_both_connections() {
        for (old_profile, old_path, profile, path) in [
            (
                "avenue_4",
                vec![(0, -6), (0, 6)],
                "local_2",
                vec![(-6, 0), (6, 0)],
            ),
            (
                "local_2",
                vec![(-6, 0), (6, 0)],
                "avenue_4",
                vec![(0, -6), (0, 6)],
            ),
        ] {
            let mut world = world();
            world
                .build_road_path(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let preview = world
                .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{:?}", preview.reasons);
            world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
            assert_eq!(junction.id, "core:avenue_4/x_local_2");
            for (x, z) in [(0, 1), (2, 0), (0, -1), (-1, 0)] {
                let neighbors = world.road_pieces_at(x, z).unwrap();
                assert!(
                    neighbors
                        .iter()
                        .any(|road| roads_connected(&junction, road).unwrap()),
                    "{old_profile}->{profile}: {junction:?} disconnected at {:?}: {neighbors:?}",
                    (x, z)
                );
            }
        }
    }

    #[test]
    fn crossing_local_and_ramp_uses_a_stitchable_junction() {
        for (old_profile, old_path, profile, path) in [
            (
                "local_2",
                vec![(-6, 0), (6, 0)],
                "ramp_1",
                vec![(0, -6), (0, 6)],
            ),
            (
                "ramp_1",
                vec![(0, -6), (0, 6)],
                "local_2",
                vec![(-6, 0), (6, 0)],
            ),
        ] {
            let mut world = world();
            world
                .build_road_path(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let preview = world
                .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(
                preview.status, "green",
                "{old_profile}: {:?}",
                preview.reasons
            );
            world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
            assert_eq!(junction.id, "core:ramp_1/ramp_junction");
            for tile in [(0, 1), (2, 0), (0, -2), (-1, 0)] {
                let neighbors = world.road_pieces_at(tile.0, tile.1).unwrap();
                assert!(
                    neighbors.iter().any(|road| roads_connected(&junction, road).unwrap()),
                    "{old_profile}->{profile}: {junction:?} disconnected at {tile:?}: {neighbors:?}"
                );
            }
        }
    }

    #[test]
    fn extending_from_an_existing_piece_connects_and_inserts_a_transition() {
        for (old_profile, profile) in [
            ("avenue_4", "avenue_4"),
            ("avenue_4", "local_2"),
            ("local_2", "avenue_4"),
        ] {
            let mut world = world();
            world
                .build_road_path(&[(0, -6), (0, 0)], old_profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let path = [(0, 0), (0, 7)];
            let preview = world
                .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(
                preview.status, "green",
                "{old_profile}->{profile}: {:?}",
                preview.reasons
            );
            if old_profile != profile {
                assert!(
                    preview
                        .pieces
                        .iter()
                        .any(|road| road.id.contains("/transition_")),
                    "{old_profile}->{profile}: {:?}",
                    preview.pieces
                );
            }
            world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
    }

    #[test]
    fn incompatible_or_short_transitions_are_rejected_without_edits() {
        for (profile, path) in [("local_2", vec![(0, 1)]), ("ramp_1", vec![(0, 1), (0, 7)])] {
            let mut world = world();
            world
                .build_road_path(&[(0, -6), (0, 0)], "avenue_4", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let before = world.modified_chunks();
            let preview = world
                .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "red");
            assert_eq!(preview.reasons[0].code, "invalid_profile_transition");
            assert!(world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .is_err());
            assert_eq!(world.modified_chunks(), before);
        }
    }

    #[test]
    fn wide_footprints_check_water_occupancy_and_int32_edges() {
        let mut wet = world();
        wet.paint_water(&[(1, 0)], true).unwrap();
        let preview = wet
            .preview_road(&[(0, -2), (0, 2)], "avenue_4", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "terrain_not_supported_yet");
        assert!(preview.reasons[0].tiles.contains(&(1, 0)));

        let mut occupied = world();
        occupied.build_roads(&[(1, 0, 0)]).unwrap();
        let before = occupied.modified_chunks();
        let path = [(0, -2), (0, 2)];
        let preview = occupied
            .preview_road(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "footprint_occupied");
        assert_eq!(preview.reasons[0].tiles, vec![(1, 0)]);
        assert!(occupied
            .build_road_path(&path, "avenue_4", RoadHeightMode::Follow, 0.0)
            .is_err());
        assert_eq!(occupied.modified_chunks(), before);

        let mut short_turn = world();
        let path = [(0, -4), (0, 0), (1, 0), (1, 4)];
        let preview = short_turn
            .preview_road(&path, "highway_6", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "footprint_occupied");
        assert!(!preview.reasons[0].tiles.is_empty());
        assert!(short_turn
            .build_road_path(&path, "highway_6", RoadHeightMode::Follow, 0.0)
            .is_err());
        assert!(short_turn.modified_chunks().is_empty());

        let bounds = WorldBounds {
            min_x: i32::MIN,
            min_z: i32::MIN,
            max_x: i32::MAX,
            max_z: i32::MAX,
        };
        let mut edge = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        for (profile, path) in [
            ("avenue_4", vec![(i32::MAX, 0), (i32::MAX, 2)]),
            ("highway_6", vec![(i32::MIN, 0), (i32::MIN, 2)]),
            ("avenue_4", vec![(0, i32::MIN), (2, i32::MIN)]),
        ] {
            let preview = edge
                .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "red", "{profile}: {path:?}");
            assert_eq!(preview.reasons[0].code, "outside_world");
        }
        assert!(edge.modified_chunks().is_empty());
    }

    #[test]
    fn intersections_at_partial_chunk_edges_stay_inside_world_bounds() {
        let bounds = WorldBounds {
            min_x: -4,
            min_z: -4,
            max_x: 4,
            max_z: 4,
        };
        let mut accepted = 0;
        for (old_profile, profile) in [
            ("local_2", "ramp_1"),
            ("ramp_1", "local_2"),
            ("local_2", "avenue_4"),
            ("avenue_4", "local_2"),
        ] {
            for x in [-4, 3, 4] {
                for z in [-4, 3, 4] {
                    let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
                    let old_path = [(x, -4), (x, 4)];
                    let old_preview = world
                        .preview_road(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    if old_preview.status == "red" {
                        continue;
                    }
                    world
                        .build_road_path(&old_path, old_profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let path = [(-4, z), (4, z)];
                    let before = stored_roads(&world);
                    let preview = world
                        .preview_road(&path, profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    if preview.status == "red" {
                        assert!(world
                            .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                            .is_err());
                        assert_eq!(stored_roads(&world), before);
                        continue;
                    }
                    accepted += 1;
                    world
                        .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    for road in stored_roads(&world) {
                        for (x, z) in footprint(catalog().unwrap(), &road).unwrap() {
                            assert!(bounds.contains_tile(x, z), "{road:?}: ({x}, {z})");
                        }
                    }
                }
            }
        }
        assert!(accepted > 0);
    }

    #[test]
    fn random_paths_preview_exactly_the_persisted_pieces() {
        let mut seed = 0x4d34_3034_u32;
        let mut random = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };
        let directions = [(0, 1), (1, 0), (0, -1), (-1, 0)];
        let mut accepted = 0;
        let mut rejected = 0;
        for case in 0..192 {
            let profile = &ROAD_PROFILES[random() as usize % ROAD_PROFILES.len()];
            let start = ((random() % 41) as i32 - 20, (random() % 41) as i32 - 20);
            let mut path = vec![start];
            let mut direction = random() as usize % directions.len();
            let segments = 1 + random() as usize % 4;
            for _ in 0..segments {
                let (dx, dz) = directions[direction];
                let length = 1 + (random() % 9) as i32;
                let last = *path.last().unwrap();
                path.push((last.0 + dx * length, last.1 + dz * length));
                direction = (direction + if random() % 2 == 0 { 1 } else { 3 }) % directions.len();
            }
            let mut world = world();
            let before = world.modified_chunks();
            let preview = world
                .preview_road(&path, profile.id, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(world.modified_chunks(), before);
            if preview.status == "red" {
                rejected += 1;
                assert!(!preview.reasons.is_empty());
                assert!(world
                    .build_road_path(&path, profile.id, RoadHeightMode::Follow, 0.0)
                    .is_err());
                assert_eq!(world.modified_chunks(), before);
                continue;
            }
            accepted += 1;
            world
                .build_road_path(&path, profile.id, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let actual = stored_roads(&world);
            assert_eq!(
                actual,
                preview.pieces.into_iter().collect(),
                "case {case}: {} {path:?}",
                profile.id
            );
        }
        assert!(accepted > 0);
        assert!(rejected > 0);
    }

    #[test]
    fn preview_does_not_keep_nonresident_chunks_loaded() {
        let mut world = world();
        world.get(0, 0).unwrap();
        let before = world.resident.keys().copied().collect::<BTreeSet<_>>();
        let preview = world
            .preview_road(
                &[(-48, 0), (48, 0)],
                "avenue_4",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        assert_eq!(preview.status, "green");
        assert_eq!(
            world.resident.keys().copied().collect::<BTreeSet<_>>(),
            before
        );
        assert!(world.modified_chunks().is_empty());
    }
}
