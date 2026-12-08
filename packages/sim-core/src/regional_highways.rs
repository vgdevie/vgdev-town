use std::cmp::{Ordering, Reverse};
use std::collections::{BTreeSet, BinaryHeap, HashMap, HashSet, VecDeque};

use world_format::{
    decode_chunk, decode_roads_section, encode_chunk, encode_roads_section, ChunkData, CHUNK_SIDE,
};

use crate::constants::{map_generator, world_format as format_constants};
use crate::roads::{lane_id_prefix, PlacedRoad, RoadHeightMode};
use crate::world::{ChunkSource, ChunkWorld, WorldBounds, WorldError};

type HighwayTrackPair = (Vec<(i32, i32)>, Vec<(i32, i32)>);

#[derive(Clone, Debug, PartialEq)]
pub struct RegionalGate {
    pub regional_id: u16,
    pub number: u8,
    pub roads: Vec<PlacedRoad>,
    pub attractiveness: f64,
}

/// Computes a virtual city's attractiveness without storing it in the world.
pub fn gate_attractiveness(seed: u64, regional_id: u16, gate_number: u8) -> f64 {
    let hash = (map_core::generator::lattice(seed, i64::from(regional_id), i64::from(gate_number))
        + 1.0)
        / 2.0;
    map_generator::REGIONAL_HIGHWAYS_GATE_ATTRACTIVENESS_MIN
        + map_generator::REGIONAL_HIGHWAYS_GATE_ATTRACTIVENESS_RANGE * hash
}

#[derive(Clone, Copy)]
struct TileSample {
    height: i32,
    slope: i32,
    water: bool,
}

struct TerrainCache {
    chunks: HashMap<(i32, i32), ChunkData>,
    order: VecDeque<(i32, i32)>,
}

impl TerrainCache {
    fn new() -> Self {
        Self {
            chunks: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn tile<S: ChunkSource>(
        &mut self,
        world: &mut ChunkWorld<S>,
        x: i32,
        z: i32,
    ) -> Result<TileSample, WorldError> {
        let chunk_key = (
            x.div_euclid(CHUNK_SIDE as i32),
            z.div_euclid(CHUNK_SIDE as i32),
        );
        if !self.chunks.contains_key(&chunk_key) {
            let was_resident = world.is_resident(chunk_key.0, chunk_key.1);
            let encoded = world.get(chunk_key.0, chunk_key.1)?.to_vec();
            let chunk = decode_chunk(&encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            if !was_resident {
                world.release(chunk_key.0, chunk_key.1);
            }
            if self.chunks.len() >= map_generator::REGIONAL_HIGHWAYS_TERRAIN_CACHE_CHUNKS as usize {
                if let Some(oldest) = self.order.pop_front() {
                    self.chunks.remove(&oldest);
                }
            }
            self.order.push_back(chunk_key);
            self.chunks.insert(chunk_key, chunk);
        }

        let chunk = &self.chunks[&chunk_key];
        let local_x = x.rem_euclid(CHUNK_SIDE as i32) as usize;
        let local_z = z.rem_euclid(CHUNK_SIDE as i32) as usize;
        let tile = local_z * CHUNK_SIDE + local_x;
        let corners = &chunk.heights[tile * 4..tile * 4 + 4];
        let min_height = i32::from(*corners.iter().min().expect("tile has four corners"));
        let max_height = i32::from(*corners.iter().max().expect("tile has four corners"));
        let sum = corners.iter().map(|&height| i32::from(height)).sum::<i32>();
        Ok(TileSample {
            height: sum / i32::try_from(corners.len()).expect("four tile corners"),
            slope: max_height - min_height,
            water: chunk.water_mask[tile / 8] & (1 << (tile % 8)) != 0,
        })
    }
}

pub(crate) fn generate<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    seed: u64,
    count: u8,
) -> Result<(), WorldError> {
    let bounds = world.bounds();
    let width = i64::from(bounds.max_x) - i64::from(bounds.min_x) + 1;
    let height = i64::from(bounds.max_z) - i64::from(bounds.min_z) + 1;
    if width.min(height) < map_generator::REGIONAL_HIGHWAYS_MIN_MAP_SIDE_TILES as i64 {
        return Ok(());
    }

    let mut terrain = TerrainCache::new();
    let mut occupied = Vec::new();
    for route_index in 0..count {
        let prefer_horizontal = seed.wrapping_add(u64::from(route_index)) & 1 == 0;
        let side = if prefer_horizontal { 1 } else { -1 };
        let id = u16::from(route_index) + 1;
        let mut candidates = Vec::new();
        let mut straight_candidates = Vec::new();
        for horizontal in [prefer_horizontal, !prefer_horizontal] {
            let Some(path) = find_route(world, &mut terrain, bounds, horizontal, &occupied)? else {
                continue;
            };
            let offset = if horizontal {
                (
                    0,
                    side * map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES,
                )
            } else {
                (
                    side * map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES,
                    0,
                )
            };
            straight_candidates.extend(
                straight_route_candidates(bounds, horizontal, path[0], offset)
                    .into_iter()
                    .map(|first| {
                        let second = offset_path(&first, offset)?;
                        Ok((first, second))
                    })
                    .collect::<Result<Vec<_>, WorldError>>()?,
            );
            candidates.push((path.clone(), offset_path(&path, offset)?));
        }
        candidates.extend(flat_diagonal_gate_routes(
            world,
            &mut terrain,
            bounds,
            &occupied,
        )?);
        let mut built = None;
        for require_features in [true, false] {
            let routes = candidates
                .iter()
                .chain(straight_candidates.iter().filter(|_| !require_features));
            for (candidate, second) in routes {
                if !pair_has_dry_gate_tiles(world, &mut terrain, candidate, second)?
                    || !tracks_are_previewable(
                        world,
                        candidate,
                        second,
                        require_features,
                        require_features,
                    )?
                {
                    continue;
                }
                if try_build_track_pair(
                    world,
                    candidate,
                    second,
                    id,
                    require_features,
                    require_features,
                )? {
                    built = Some((candidate.clone(), second.clone()));
                    break;
                }
            }
            if built.is_some() {
                break;
            }
        }
        let (path, second) = built.ok_or_else(|| {
            WorldError::InvalidEdit("no buildable regional highway route found".into())
        })?;
        occupied.extend(path);
        occupied.extend(second);
    }
    world.clear_history();
    Ok(())
}

fn pair_has_dry_gate_tiles<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
) -> Result<bool, WorldError> {
    for path in [first, second] {
        let Some((&start, &end)) = path.first().zip(path.last()) else {
            return Err(WorldError::InvalidEdit(
                "regional highway route has no endpoints".into(),
            ));
        };
        for (x, z) in [start, end] {
            if terrain.tile(world, x, z)?.water {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn pair_has_ground_gate_roads<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
    regional_id: u16,
) -> Result<bool, WorldError> {
    for path in [first, second] {
        let Some((&start, &end)) = path.first().zip(path.last()) else {
            return Err(WorldError::InvalidEdit(
                "regional highway route has no endpoints".into(),
            ));
        };
        for (x, z) in [start, end] {
            let roads = world.road_pieces_at(x, z)?;
            if !roads.iter().any(|road| road.regional_id == regional_id)
                || roads.iter().any(|road| {
                    road.regional_id == regional_id
                        && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                })
            {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

pub(crate) fn has_player_connection_to_gate<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
) -> Result<bool, WorldError> {
    let gates = world.regional_gate_roads()?;
    if gates.is_empty() {
        return Ok(false);
    }

    let edge = crate::constants::grid::TILES_PER_SIMULATION_REGION_EDGE;
    let mut gate_prefixes = BTreeSet::new();
    let mut gate_regions = BTreeSet::new();
    for gate in gates {
        gate_prefixes.insert(lane_id_prefix(&gate));
        gate_regions.insert((gate.x.div_euclid(edge), gate.z.div_euclid(edge)));
    }

    let mut queue = VecDeque::new();
    for (rx, rz) in gate_regions {
        let graph = world.lane_graph_region(rx, rz)?;
        queue.extend(
            graph
                .lanes
                .iter()
                .filter(|lane| {
                    gate_prefixes
                        .iter()
                        .any(|prefix| lane.id.starts_with(prefix))
                })
                .map(|lane| ([rx, rz], lane.id.clone())),
        );
    }
    if queue.is_empty() {
        return Err(WorldError::InvalidEdit(
            "regional gate road has no lane graph entry".into(),
        ));
    }

    let mut visited = HashSet::new();
    while let Some((region, start_lane)) = queue.pop_front() {
        if visited.contains(&start_lane) {
            continue;
        }
        let graph = world.lane_graph_region(region[0], region[1])?;
        let lanes = graph
            .lanes
            .iter()
            .map(|lane| (lane.id.as_str(), lane))
            .collect::<HashMap<_, _>>();
        let mut adjacency = HashMap::<&str, Vec<&str>>::new();
        for connection in &graph.connections {
            adjacency
                .entry(connection.from_lane.as_str())
                .or_default()
                .push(connection.to_lane.as_str());
            adjacency
                .entry(connection.to_lane.as_str())
                .or_default()
                .push(connection.from_lane.as_str());
        }
        let portal_regions = graph
            .portals
            .iter()
            .flat_map(|portal| {
                [
                    (portal.from_lane.as_str(), portal.from_region),
                    (portal.to_lane.as_str(), portal.to_region),
                ]
            })
            .collect::<HashMap<_, _>>();

        let mut local_queue = VecDeque::from([start_lane]);
        while let Some(lane_id) = local_queue.pop_front() {
            if !visited.insert(lane_id.clone()) {
                continue;
            }
            if !lanes.contains_key(lane_id.as_str()) {
                return Err(WorldError::InvalidEdit(
                    "lane graph region is missing a reachable lane".into(),
                ));
            }
            if lane_regional_id(&lane_id)? == 0 {
                return Ok(true);
            }
            for &neighbor in adjacency.get(lane_id.as_str()).into_iter().flatten() {
                if lane_regional_id(neighbor)? == 0 {
                    return Ok(true);
                }
                if lanes.contains_key(neighbor) {
                    local_queue.push_back(neighbor.to_owned());
                } else if let Some(&neighbor_region) = portal_regions.get(neighbor) {
                    queue.push_back((neighbor_region, neighbor.to_owned()));
                } else {
                    return Err(WorldError::InvalidEdit(
                        "cross-region lane connection has no portal".into(),
                    ));
                }
            }
        }
    }
    Ok(false)
}

fn lane_regional_id(lane_id: &str) -> Result<u16, WorldError> {
    let (_, metadata) = lane_id
        .split_once('@')
        .ok_or_else(|| WorldError::InvalidEdit("lane graph ID has no road placement".into()))?;
    let (metadata, _) = metadata
        .split_once(':')
        .ok_or_else(|| WorldError::InvalidEdit("lane graph ID has no lane identifier".into()))?;
    let regional_id = metadata.rsplit(',').next().ok_or_else(|| {
        WorldError::InvalidEdit("lane graph ID has no regional identifier".into())
    })?;
    regional_id.parse().map_err(|_| {
        WorldError::InvalidEdit("lane graph ID has an invalid regional identifier".into())
    })
}

fn flat_diagonal_gate_routes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    bounds: WorldBounds,
    occupied: &[(i32, i32)],
) -> Result<Vec<HighwayTrackPair>, WorldError> {
    let step = map_generator::REGIONAL_HIGHWAYS_GRID_TILES;
    let lane_offset = map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES;
    let half = i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
        + i64::from(lane_offset);
    let center_x = (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2;
    let center_z = (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2;
    let min_turn_x = i32::try_from(center_x + half + 1)
        .map_err(|_| WorldError::InvalidEdit("regional route coordinate exceeds int32".into()))?;
    let min_start_z = i32::try_from(center_z + half + i64::from(step) + 1)
        .map_err(|_| WorldError::InvalidEdit("regional route coordinate exceeds int32".into()))?;
    let max_turn_x = i32::try_from(i64::from(bounds.max_x) - i64::from(step + lane_offset))
        .map_err(|_| WorldError::InvalidEdit("regional route coordinate exceeds int32".into()))?;
    let max_start_z = i32::try_from(i64::from(bounds.max_z) - i64::from(lane_offset))
        .map_err(|_| WorldError::InvalidEdit("regional route coordinate exceeds int32".into()))?;
    let mut routes = Vec::new();
    for turn_x in axis(min_turn_x, max_turn_x) {
        for start_z in axis(min_start_z, max_start_z) {
            let first = vec![
                (bounds.min_x, start_z),
                (turn_x, start_z),
                (turn_x + step, start_z - step),
                (turn_x + step, bounds.min_z),
            ];
            let second = vec![
                (bounds.min_x, start_z + lane_offset),
                (turn_x, start_z + lane_offset),
                (turn_x + step + lane_offset, start_z - step),
                (turn_x + step + lane_offset, bounds.min_z),
            ];
            for mirrored in [false, true] {
                let mut pair = (first.clone(), second.clone());
                if mirrored {
                    let x_sum = i64::from(bounds.min_x) + i64::from(bounds.max_x);
                    pair.0 = reflect_route(&pair.0, x_sum);
                    pair.1 = reflect_route(&pair.1, x_sum);
                }
                for _ in 0..4 {
                    if pair.0.iter().chain(&pair.1).all(|&(x, z)| {
                        bounds.contains_tile(x, z) && !inside_starter_zone(bounds, (x, z))
                    }) && !pair
                        .0
                        .iter()
                        .chain(&pair.1)
                        .any(|point| occupied.contains(point))
                        && pair_has_dry_gate_tiles(world, terrain, &pair.0, &pair.1)?
                        && pair_crosses_straight_water(world, terrain, &pair.0, &pair.1)?
                        && diagonal_pair_is_flat(world, terrain, &pair.0, &pair.1)?
                        && !routes.contains(&pair)
                    {
                        routes.push(pair.clone());
                        return Ok(routes);
                    }
                    pair.0 = rotate_route(&pair.0, bounds)?;
                    pair.1 = rotate_route(&pair.1, bounds)?;
                }
            }
        }
    }
    Ok(routes)
}

fn pair_crosses_straight_water<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
) -> Result<bool, WorldError> {
    for path in [first, second] {
        for segment in path.windows(2) {
            let (start, end) = (segment[0], segment[1]);
            if start.0 != end.0 && start.1 != end.1 {
                continue;
            }
            let steps = (i64::from(end.0) - i64::from(start.0))
                .unsigned_abs()
                .max((i64::from(end.1) - i64::from(start.1)).unsigned_abs());
            for step in 1..steps {
                let x = i64::from(start.0)
                    + (i64::from(end.0) - i64::from(start.0)).signum() * step as i64;
                let z = i64::from(start.1)
                    + (i64::from(end.1) - i64::from(start.1)).signum() * step as i64;
                let sample = terrain.tile(
                    world,
                    i32::try_from(x).map_err(|_| {
                        WorldError::InvalidEdit("regional route coordinate exceeds int32".into())
                    })?,
                    i32::try_from(z).map_err(|_| {
                        WorldError::InvalidEdit("regional route coordinate exceeds int32".into())
                    })?,
                )?;
                if sample.water {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn diagonal_pair_is_flat<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
) -> Result<bool, WorldError> {
    let mut diagonal_bounds: Option<(i32, i32, i32, i32)> = None;
    for path in [first, second] {
        for segment in path.windows(2) {
            let (start, end) = (segment[0], segment[1]);
            if start.0 == end.0 || start.1 == end.1 {
                continue;
            }
            if (i64::from(end.0) - i64::from(start.0)).unsigned_abs()
                != (i64::from(end.1) - i64::from(start.1)).unsigned_abs()
            {
                return Ok(false);
            }
            let segment_bounds = (
                start.0.min(end.0),
                start.1.min(end.1),
                start.0.max(end.0),
                start.1.max(end.1),
            );
            diagonal_bounds = Some(match diagonal_bounds {
                Some((min_x, min_z, max_x, max_z)) => (
                    min_x.min(segment_bounds.0),
                    min_z.min(segment_bounds.1),
                    max_x.max(segment_bounds.2),
                    max_z.max(segment_bounds.3),
                ),
                None => segment_bounds,
            });
        }
    }
    let Some((min_x, min_z, max_x, max_z)) = diagonal_bounds else {
        return Ok(false);
    };
    let margin = map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES;
    let (Some(min_x), Some(min_z), Some(max_x), Some(max_z)) = (
        min_x.checked_sub(margin),
        min_z.checked_sub(margin),
        max_x.checked_add(margin),
        max_z.checked_add(margin),
    ) else {
        return Ok(false);
    };
    if !bounds_contains_rectangle(world.bounds(), min_x, min_z, max_x, max_z) {
        return Ok(false);
    }
    let mut height = None;
    for x in min_x..=max_x {
        for z in min_z..=max_z {
            let sample = terrain.tile(world, x, z)?;
            if sample.water || sample.slope != 0 {
                return Ok(false);
            }
            if height.is_some_and(|expected| expected != sample.height) {
                return Ok(false);
            }
            height = Some(sample.height);
        }
    }
    Ok(height.is_some())
}

fn bounds_contains_rectangle(
    bounds: WorldBounds,
    min_x: i32,
    min_z: i32,
    max_x: i32,
    max_z: i32,
) -> bool {
    min_x >= bounds.min_x && min_z >= bounds.min_z && max_x <= bounds.max_x && max_z <= bounds.max_z
}

fn reflect_route(path: &[(i32, i32)], x_sum: i64) -> Vec<(i32, i32)> {
    path.iter()
        .map(|&(x, z)| {
            (
                i32::try_from(x_sum - i64::from(x)).expect("reflection stays in i32 bounds"),
                z,
            )
        })
        .collect()
}

fn rotate_route(path: &[(i32, i32)], bounds: WorldBounds) -> Result<Vec<(i32, i32)>, WorldError> {
    let x_sum = i64::from(bounds.min_x) + i64::from(bounds.max_x);
    let z_sum = i64::from(bounds.min_z) + i64::from(bounds.max_z);
    path.iter()
        .map(|&(x, z)| {
            Ok((
                i32::try_from(x_sum - i64::from(z)).map_err(|_| WorldError::OutsideWorld(x, z))?,
                i32::try_from(i64::from(x) + z_sum - x_sum)
                    .map_err(|_| WorldError::OutsideWorld(x, z))?,
            ))
        })
        .collect()
}

fn offset_path(path: &[(i32, i32)], offset: (i32, i32)) -> Result<Vec<(i32, i32)>, WorldError> {
    path.iter()
        .map(|&(x, z)| {
            Ok((
                x.checked_add(offset.0)
                    .ok_or(WorldError::OutsideWorld(x, z))?,
                z.checked_add(offset.1)
                    .ok_or(WorldError::OutsideWorld(x, z))?,
            ))
        })
        .collect()
}

fn straight_route_candidates(
    bounds: WorldBounds,
    horizontal: bool,
    preferred_start: (i32, i32),
    offset: (i32, i32),
) -> Vec<Vec<(i32, i32)>> {
    let (min, max, preferred, min_cross, max_cross) = if horizontal {
        (
            bounds.min_z,
            bounds.max_z,
            preferred_start.1,
            bounds.min_x,
            bounds.max_x,
        )
    } else {
        (
            bounds.min_x,
            bounds.max_x,
            preferred_start.0,
            bounds.min_z,
            bounds.max_z,
        )
    };
    let center_axis = (i64::from(min) + i64::from(max)) / 2;
    let half = i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
        + i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES);
    let mut coordinates = (i64::from(min)..=i64::from(max))
        .filter_map(|value| i32::try_from(value).ok())
        .filter(|&value| {
            let shifted = if horizontal {
                value.checked_add(offset.1)
            } else {
                value.checked_add(offset.0)
            };
            shifted.is_some_and(|shifted| {
                shifted >= min
                    && shifted <= max
                    && (i64::from(value) - center_axis).abs() > half
                    && (i64::from(shifted) - center_axis).abs() > half
            })
        })
        .collect::<Vec<_>>();
    coordinates.sort_by_key(|&value| ((i64::from(value) - i64::from(preferred)).abs(), value));
    coordinates
        .into_iter()
        .map(|value| {
            if horizontal {
                vec![(min_cross, value), (max_cross, value)]
            } else {
                vec![(value, min_cross), (value, max_cross)]
            }
        })
        .collect()
}

fn tracks_are_previewable<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
    require_diagonal: bool,
    require_bridge: bool,
) -> Result<bool, WorldError> {
    let Some(first_features) = track_preview_features(world, first, Some(second))? else {
        return Ok(false);
    };
    Ok((!require_diagonal || first_features.0) && (!require_bridge || first_features.1))
}

fn track_is_previewable<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    path: &[(i32, i32)],
    require_diagonal: bool,
) -> Result<bool, WorldError> {
    match track_preview_features(world, path, None) {
        Ok(Some((has_diagonal, _))) => Ok(!require_diagonal || has_diagonal),
        Ok(None) => Ok(false),
        Err(error) => Err(error),
    }
}

fn track_preview_features<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    path: &[(i32, i32)],
    companion: Option<&[(i32, i32)]>,
) -> Result<Option<(bool, bool)>, WorldError> {
    let preview = match companion {
        Some(companion) => world.preview_paired_highway(path, companion),
        None => world.preview_road(path, "highway", RoadHeightMode::Follow, 0.0),
    };
    match preview {
        Ok(preview)
            if preview.status != "red"
                && !preview
                    .reasons
                    .iter()
                    .any(|reason| reason.code == "parallel_height_mismatch") =>
        {
            Ok(Some((
                preview.pieces.iter().any(|road| road.id.contains("/diag")),
                preview
                    .pieces
                    .iter()
                    .any(|road| road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0),
            )))
        }
        Ok(_) => Ok(None),
        Err(error) => Err(error),
    }
}

fn try_build_track_pair<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
    regional_id: u16,
    require_diagonal: bool,
    require_bridge: bool,
) -> Result<bool, WorldError> {
    let first_changed = match world.build_paired_highway(first, second) {
        Ok(changed) => changed,
        Err(WorldError::RoadRejected(_)) => return Ok(false),
        Err(error) => {
            return Err(WorldError::InvalidEdit(format!(
                "first regional highway track {first:?}: {error}"
            )));
        }
    };
    tag_track(world, &first_changed, regional_id)?;
    let mut reversed_second = second.to_vec();
    reversed_second.reverse();
    match track_is_previewable(world, &reversed_second, require_diagonal) {
        Ok(true) => {}
        Ok(false) => {
            world.undo()?;
            return Ok(false);
        }
        Err(error) => {
            world.undo()?;
            return Err(error);
        }
    }
    let second_changed =
        match world.build_road_path(&reversed_second, "highway", RoadHeightMode::Follow, 0.0) {
            Ok(changed) => changed,
            Err(error) => {
                world.undo()?;
                return Err(WorldError::InvalidEdit(format!(
                    "second regional highway track {reversed_second:?}: {error}"
                )));
            }
        };
    tag_track(world, &second_changed, regional_id)?;
    let dry_gate_roads = match pair_has_ground_gate_roads(world, first, second, regional_id) {
        Ok(dry) => dry,
        Err(error) => {
            world.undo()?;
            world.undo()?;
            return Err(error);
        }
    };
    if !dry_gate_roads {
        world.undo()?;
        world.undo()?;
        return Ok(false);
    }
    let features = match regional_track_features(
        world,
        first_changed.iter().chain(&second_changed).copied(),
        regional_id,
    ) {
        Ok(features) => features,
        Err(error) => {
            world.undo()?;
            world.undo()?;
            return Err(error);
        }
    };
    if (require_diagonal && !features.0) || (require_bridge && !features.1) {
        world.undo()?;
        world.undo()?;
        return Ok(false);
    }
    Ok(true)
}

fn regional_track_features<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    chunks: impl Iterator<Item = (i32, i32)>,
    regional_id: u16,
) -> Result<(bool, bool), WorldError> {
    let chunks = chunks.collect::<std::collections::BTreeSet<_>>();
    let mut features = (false, false);
    for (cx, cz) in chunks {
        let was_resident = world.is_resident(cx, cz);
        let encoded = world.get(cx, cz)?.to_vec();
        let chunk =
            decode_chunk(&encoded).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let roads = decode_roads_section(&chunk.roads)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        for road in roads
            .pieces
            .iter()
            .filter(|road| road.regional_id == regional_id)
        {
            features.0 |= roads.ids[usize::from(road.id_index)].contains("/diag");
            features.1 |= road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0;
        }
        if !was_resident {
            world.release(cx, cz);
        }
    }
    Ok(features)
}

fn find_route<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    bounds: WorldBounds,
    horizontal: bool,
    occupied: &[(i32, i32)],
) -> Result<Option<Vec<(i32, i32)>>, WorldError> {
    let xs = axis(bounds.min_x, bounds.max_x);
    let zs = axis(bounds.min_z, bounds.max_z);
    let width = xs.len();
    let height = zs.len();
    let center = if horizontal {
        (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2
    } else {
        (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2
    };
    let side = if horizontal { height } else { width };
    let start_coordinate = center
        + i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
        + i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES)
        + i64::from(map_generator::REGIONAL_HIGHWAYS_GRID_TILES);
    let separation = i64::try_from(side).expect("grid side fits int64")
        / i64::from(map_generator::REGIONAL_HIGHWAYS_EDGE_POINT_SEPARATION_DIVISOR);
    let axis = if horizontal { &zs } else { &xs };
    let start_along = nearest_index(axis, start_coordinate);
    let goal_along = nearest_index(axis, start_coordinate + separation);
    let (start_x, start_z, goal_x, goal_z) = if horizontal {
        (0, start_along, width - 1, goal_along)
    } else {
        (start_along, 0, goal_along, height - 1)
    };
    let start_node = start_z * width + start_x;
    let goal_node = goal_z * width + goal_x;
    // Ground above both gates counts as a hill to go around.
    let base_height = terrain
        .tile(world, xs[start_x], zs[start_z])?
        .height
        .max(terrain.tile(world, xs[goal_x], zs[goal_z])?.height);
    let edge_direction = if horizontal { 0 } else { 2 };
    let state_count = width
        .checked_mul(height)
        .and_then(|nodes| nodes.checked_mul(9))
        .ok_or_else(|| WorldError::InvalidEdit("regional route grid is too large".into()))?;
    let start_state = start_node * 9 + 8;
    let mut distances = vec![u32::MAX; state_count];
    let mut parents = vec![usize::MAX; state_count];
    let mut open = BinaryHeap::new();
    distances[start_state] = 0;
    open.push(Reverse((
        heuristic(start_x, start_z, goal_x, goal_z),
        0u32,
        start_state,
    )));

    while let Some(Reverse((_estimate, cost, state))) = open.pop() {
        if distances[state] != cost {
            continue;
        }
        let node = state / 9;
        let previous_direction = state % 9;
        let x_index = node % width;
        let z_index = node / width;
        if node == goal_node && previous_direction == edge_direction {
            let route = reconstruct(state, start_state, &parents, width, &xs, &zs)?;
            return smooth_route(
                world,
                terrain,
                route,
                bounds,
                &xs,
                &zs,
                occupied,
                base_height,
            )
            .map(Some);
        }
        let current = terrain.tile(world, xs[x_index], zs[z_index])?;
        for (direction, &(dx, dz)) in DIRECTIONS.iter().enumerate() {
            if node == start_node && direction != edge_direction {
                continue;
            }
            let next_x = x_index as isize + dx;
            let next_z = z_index as isize + dz;
            if next_x < 0 || next_z < 0 || next_x >= width as isize || next_z >= height as isize {
                continue;
            }
            let next_x = next_x as usize;
            let next_z = next_z as usize;
            let next_position = (xs[next_x], zs[next_z]);
            if inside_starter_zone(bounds, next_position) || occupied.contains(&next_position) {
                continue;
            }
            let next_sample = terrain.tile(world, next_position.0, next_position.1)?;
            let next_node = next_z * width + next_x;
            let next_state = next_node * 9 + direction;
            let mut next_cost = cost.saturating_add(move_cost(
                current,
                next_sample,
                dx != 0 && dz != 0,
                base_height,
            ));
            if previous_direction < DIRECTIONS.len() {
                next_cost = next_cost.saturating_add(turn_cost(previous_direction, direction));
            }
            if next_cost >= distances[next_state] {
                continue;
            }
            distances[next_state] = next_cost;
            parents[next_state] = state;
            let estimate = next_cost.saturating_add(heuristic(next_x, next_z, goal_x, goal_z));
            open.push(Reverse((estimate, next_cost, next_state)));
        }
    }
    Ok(None)
}

fn move_cost(current: TileSample, next: TileSample, diagonal: bool, base_height: i32) -> u32 {
    let step_cost = if diagonal {
        map_generator::REGIONAL_HIGHWAYS_DIAGONAL_COST
    } else {
        map_generator::REGIONAL_HIGHWAYS_CARDINAL_COST
    };
    let climb = u32::try_from(next.height.saturating_sub(current.height)).unwrap_or(0);
    let elevation = u32::try_from(next.height.saturating_sub(base_height)).unwrap_or(0);
    let mut cost = (step_cost as u32)
        .saturating_add(
            current
                .height
                .abs_diff(next.height)
                .saturating_mul(map_generator::REGIONAL_HIGHWAYS_HEIGHT_COST as u32),
        )
        .saturating_add(climb.saturating_mul(map_generator::REGIONAL_HIGHWAYS_CLIMB_COST as u32))
        .saturating_add(
            elevation.saturating_mul(map_generator::REGIONAL_HIGHWAYS_ELEVATION_COST as u32),
        )
        .saturating_add(
            (next.slope as u32).saturating_mul(map_generator::REGIONAL_HIGHWAYS_SLOPE_COST as u32),
        );
    if next.water {
        cost = cost.saturating_add(map_generator::REGIONAL_HIGHWAYS_WATER_COST as u32);
    }
    cost
}

fn turn_cost(previous_direction: usize, direction: usize) -> u32 {
    let difference = direction.abs_diff(previous_direction);
    let turn = difference.min(DIRECTIONS.len() - difference);
    match turn.cmp(&1) {
        Ordering::Less => 0,
        Ordering::Equal => map_generator::REGIONAL_HIGHWAYS_TURN45_COST as u32,
        Ordering::Greater => map_generator::REGIONAL_HIGHWAYS_TURN90_COST as u32,
    }
}

fn direction_index(dx: isize, dz: isize) -> usize {
    DIRECTIONS
        .iter()
        .position(|&direction| direction == (dx.signum(), dz.signum()))
        .expect("route step is one of eight directions")
}

fn nearest_index(axis: &[i32], coordinate: i64) -> usize {
    axis.iter()
        .enumerate()
        .min_by_key(|(_, value)| (i64::from(**value) - coordinate).abs())
        .map(|(index, _)| index)
        .expect("finite route axis is non-empty")
}

fn grid_index(xs: &[i32], zs: &[i32], (x, z): (i32, i32)) -> Result<(usize, usize), WorldError> {
    let x_index = xs
        .binary_search(&x)
        .map_err(|_| WorldError::InvalidEdit("regional route x is not on grid".into()))?;
    let z_index = zs
        .binary_search(&z)
        .map_err(|_| WorldError::InvalidEdit("regional route z is not on grid".into()))?;
    Ok((x_index, z_index))
}

/// Merges route nodes into straight segments. A shortcut is taken only when
/// it is not more expensive than the A* detour it replaces, so smoothing
/// never pulls the route back over a hill.
#[allow(clippy::too_many_arguments)]
fn smooth_route<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    route: Vec<(i32, i32)>,
    bounds: WorldBounds,
    xs: &[i32],
    zs: &[i32],
    occupied: &[(i32, i32)],
    base_height: i32,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let mut result = vec![*route
        .first()
        .ok_or_else(|| WorldError::InvalidEdit("regional route is empty".into()))?];
    let mut move_prefix = vec![0u32];
    let mut turn_prefix = vec![0u32, 0u32];
    let mut directions = Vec::new();
    for segment in route.windows(2) {
        let (from_x, from_z) = grid_index(xs, zs, segment[0])?;
        let (to_x, to_z) = grid_index(xs, zs, segment[1])?;
        let dx = to_x as isize - from_x as isize;
        let dz = to_z as isize - from_z as isize;
        let direction = direction_index(dx, dz);
        let cost = move_cost(
            terrain.tile(world, segment[0].0, segment[0].1)?,
            terrain.tile(world, segment[1].0, segment[1].1)?,
            dx != 0 && dz != 0,
            base_height,
        );
        move_prefix.push(move_prefix[move_prefix.len() - 1].saturating_add(cost));
        if let Some(&previous) = directions.last() {
            turn_prefix.push(
                turn_prefix[turn_prefix.len() - 1].saturating_add(turn_cost(previous, direction)),
            );
        }
        directions.push(direction);
    }
    let mut current = 0;
    while current + 1 < route.len() {
        let (x_index, z_index) = grid_index(xs, zs, route[current])?;
        let mut selected = current + 1;
        for candidate in (current + 2..route.len()).rev() {
            let (candidate_x_index, candidate_z_index) = grid_index(xs, zs, route[candidate])?;
            let dx = candidate_x_index.abs_diff(x_index);
            let dz = candidate_z_index.abs_diff(z_index);
            if dx != 0 && dz != 0 && dx != dz {
                continue;
            }
            let steps = dx.max(dz);
            let step_x = (candidate_x_index as isize - x_index as isize).signum();
            let step_z = (candidate_z_index as isize - z_index as isize).signum();
            // Turns at the shortcut ends are ignored: the detour's inner turns
            // are compared against a turn-free straight segment.
            let detour_cost = (move_prefix[candidate] - move_prefix[current])
                .saturating_add(turn_prefix[candidate] - turn_prefix[current + 1]);
            let mut shortcut_cost = 0u32;
            let mut previous_sample = terrain.tile(world, route[current].0, route[current].1)?;
            let mut clear = true;
            for step in 1..=steps {
                let point = (
                    xs[(x_index as isize + step_x * step as isize) as usize],
                    zs[(z_index as isize + step_z * step as isize) as usize],
                );
                if inside_starter_zone(bounds, point) || occupied.contains(&point) {
                    clear = false;
                    break;
                }
                let sample = terrain.tile(world, point.0, point.1)?;
                shortcut_cost = shortcut_cost.saturating_add(move_cost(
                    previous_sample,
                    sample,
                    step_x != 0 && step_z != 0,
                    base_height,
                ));
                previous_sample = sample;
                if shortcut_cost > detour_cost {
                    clear = false;
                    break;
                }
            }
            if clear {
                selected = candidate;
                break;
            }
        }
        result.push(route[selected]);
        current = selected;
    }
    Ok(result)
}

const DIRECTIONS: [(isize, isize); 8] = [
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
];

fn axis(min: i32, max: i32) -> Vec<i32> {
    let step = i64::from(map_generator::REGIONAL_HIGHWAYS_GRID_TILES);
    let mut values = vec![min];
    let mut next = i64::from(min) + step;
    while next < i64::from(max) {
        values.push(next as i32);
        next += step;
    }
    if values.last().copied() != Some(max) {
        values.push(max);
    }
    values
}

fn inside_starter_zone(bounds: WorldBounds, (x, z): (i32, i32)) -> bool {
    let center_x = (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2;
    let center_z = (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2;
    let half = i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
        + i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES);
    (i64::from(x) - center_x).abs() <= half && (i64::from(z) - center_z).abs() <= half
}

fn heuristic(x: usize, z: usize, goal_x: usize, goal_z: usize) -> u32 {
    let dx = x.abs_diff(goal_x) as u32;
    let dz = z.abs_diff(goal_z) as u32;
    let diagonal = dx.min(dz);
    let straight = dx.max(dz) - diagonal;
    diagonal * map_generator::REGIONAL_HIGHWAYS_DIAGONAL_COST as u32
        + straight * map_generator::REGIONAL_HIGHWAYS_CARDINAL_COST as u32
}

fn reconstruct(
    mut state: usize,
    start_state: usize,
    parents: &[usize],
    width: usize,
    xs: &[i32],
    zs: &[i32],
) -> Result<Vec<(i32, i32)>, WorldError> {
    let mut nodes = Vec::new();
    loop {
        let node = state / 9;
        nodes.push((xs[node % width], zs[node / width]));
        if state == start_state {
            break;
        }
        state = parents[state];
        if state == usize::MAX {
            return Err(WorldError::InvalidEdit(
                "regional route predecessor is missing".into(),
            ));
        }
    }
    nodes.reverse();
    Ok(nodes)
}

fn tag_track<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    chunks: &[(i32, i32)],
    regional_id: u16,
) -> Result<(), WorldError> {
    for &(cx, cz) in chunks {
        let was_resident = world.is_resident(cx, cz);
        let encoded = world.get(cx, cz)?.to_vec();
        let mut data =
            decode_chunk(&encoded).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let mut section = decode_roads_section(&data.roads)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let mut changed = false;
        for piece in &mut section.pieces {
            if piece.regional_id != 0 {
                continue;
            }
            piece.flags |= format_constants::ROAD_REGIONAL_FLAG as u8;
            piece.regional_id = regional_id;
            changed = true;
        }
        if changed {
            data.roads = encode_roads_section(&section)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let encoded =
                encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            world.put(cx, cz, encoded)?;
        }
        if !was_resident {
            world.release(cx, cz);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::roads::{compute_road_merges, RoadSeamType};
    use crate::world::{EditRejection, FlatSource, GeneratedSource, WorldBounds, WorldError};

    #[test]
    fn gate_attractiveness_depends_deterministically_on_all_inputs() {
        let min = map_generator::REGIONAL_HIGHWAYS_GATE_ATTRACTIVENESS_MIN;
        let max = min + map_generator::REGIONAL_HIGHWAYS_GATE_ATTRACTIVENESS_RANGE;
        for seed in [0, 42, u64::MAX] {
            for regional_id in [1, 2] {
                for gate_number in [0, 1] {
                    let value = gate_attractiveness(seed, regional_id, gate_number);
                    assert!((min..=max).contains(&value));
                    assert_eq!(value, gate_attractiveness(seed, regional_id, gate_number));
                }
            }
        }
        let first = gate_attractiveness(42, 1, 0);
        assert_ne!(first, gate_attractiveness(43, 1, 0));
        assert_ne!(first, gate_attractiveness(42, 2, 0));
        assert_ne!(first, gate_attractiveness(42, 1, 1));
        assert_ne!(first, gate_attractiveness(42 + (1_u64 << 32), 1, 0));
    }

    #[test]
    fn locked_highways_reject_direction_changes_and_non_ramp_replacements() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let changed = world
            .build_road_path(&[(0, -8), (0, 8)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        tag_track(&mut world, &changed, 1).unwrap();
        world.set_regional_locked(true);
        let before = world.modified_chunks();
        let flags = world.road_pieces_at(0, 0).unwrap()[0].flags;
        let reversed = flags & format_constants::ROAD_ONEWAY_REVERSED_FLAG as u8 == 0;
        assert_eq!(
            world.set_road_oneway_at_tiles(&[(0, 0)], reversed),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        );
        assert_eq!(world.modified_chunks(), before);

        let road = [(-3, 0), (0, 0)];
        assert!(matches!(
            world.preview_road(&road, "street", RoadHeightMode::Follow, 0.0),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        ));
        assert_eq!(
            world.build_road_path(&road, "street", RoadHeightMode::Follow, 0.0),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        );
        assert_eq!(world.modified_chunks(), before);

        let reversed_track = [(0, 8), (0, -8)];
        assert!(matches!(
            world.preview_road(&reversed_track, "highway", RoadHeightMode::Follow, 0.0),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        ));
        assert_eq!(
            world.build_road_path(&reversed_track, "highway", RoadHeightMode::Follow, 0.0),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        );
        assert_eq!(world.modified_chunks(), before);

        let ramp = [(3, 2), (0, 2)];
        let before_ramp = world.modified_chunks();
        let preview = world
            .preview_road(&ramp, "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        world
            .build_road_path(&ramp, "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert!(world
            .road_pieces_at(0, 2)
            .unwrap()
            .iter()
            .any(|road| road.regional_id == 1 && road.id.contains("side_join_ramp")));
        let after_ramp = world.modified_chunks();
        world.undo().unwrap();
        assert_eq!(world.modified_chunks(), before_ramp);
        world.redo().unwrap();
        assert_eq!(world.modified_chunks(), after_ramp);
    }

    #[test]
    fn locked_highways_cannot_be_changed_by_undo_or_redo() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let changed = world
            .build_road_path(&[(0, -8), (0, 8)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        tag_track(&mut world, &changed, 1).unwrap();
        let flags = world.road_pieces_at(0, 0).unwrap()[0].flags;
        let reversed = flags & format_constants::ROAD_ONEWAY_REVERSED_FLAG as u8 == 0;
        world.set_road_oneway_at_tiles(&[(0, 0)], reversed).unwrap();

        world.set_regional_locked(true);
        let before = world.modified_chunks();
        assert_eq!(
            world.undo(),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        );
        assert_eq!(world.modified_chunks(), before);
        assert!(world.can_undo());

        world.set_regional_locked(false);
        world.undo().unwrap();
        world.set_regional_locked(true);
        let before = world.modified_chunks();
        assert_eq!(
            world.redo(),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        );
        assert_eq!(world.modified_chunks(), before);
        assert!(world.can_redo());
    }

    #[test]
    fn locked_highways_allow_parallel_acceleration_lanes() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let changed = world
            .build_road_path(&[(0, -8), (0, 8)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        tag_track(&mut world, &changed, 1).unwrap();
        world.set_regional_locked(true);
        let before = world.road_pieces_at(0, 0).unwrap();
        let ramp = [(1, -5), (1, 5)];
        world
            .build_road_path(&ramp, "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(world.road_pieces_at(0, 0).unwrap(), before);
        let roads = world
            .road_pieces_at(0, 0)
            .unwrap()
            .into_iter()
            .chain(world.road_pieces_at(1, 0).unwrap())
            .collect::<Vec<_>>();
        assert!(compute_road_merges(&roads)
            .unwrap()
            .seams
            .iter()
            .any(|seam| seam.seam_type == RoadSeamType::AuxLane));
    }

    fn regional_roads<S: ChunkSource>(world: &ChunkWorld<S>, id: u16) -> Vec<PlacedRoad> {
        world
            .modified_chunks()
            .into_iter()
            .flat_map(|(cx, cz, encoded)| {
                let chunk = decode_chunk(&encoded).unwrap();
                let section = decode_roads_section(&chunk.roads).unwrap();
                section
                    .pieces
                    .into_iter()
                    .filter(|road| road.regional_id == id)
                    .map(move |road| PlacedRoad {
                        id: section.ids[usize::from(road.id_index)].clone(),
                        x: cx * CHUNK_SIDE as i32 + i32::from(road.x),
                        z: cz * CHUNK_SIDE as i32 + i32::from(road.z),
                        rot_mirror: road.rot_mirror,
                        base_height: road.base_height,
                        flags: road.flags,
                        regional_id: road.regional_id,
                        overrides_index: road.overrides_index,
                    })
            })
            .collect()
    }

    struct SlopedSource(FlatSource);

    impl ChunkSource for SlopedSource {
        fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
            let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for z in 0..CHUNK_SIDE {
                for x in 0..CHUNK_SIDE {
                    let base = i16::try_from(cx * CHUNK_SIDE as i32 + x as i32 + 64).unwrap();
                    let corner = (z * CHUNK_SIDE + x) * 4;
                    chunk.heights[corner..corner + 4].copy_from_slice(&[
                        base,
                        base + 1,
                        base + 1,
                        base,
                    ]);
                }
            }
            encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))
        }

        fn roads_use_builtin_catalog(&self) -> bool {
            true
        }
    }

    struct WaterSource(FlatSource);

    impl ChunkSource for WaterSource {
        fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
            let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            chunk.water_mask.fill(u8::MAX);
            encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))
        }

        fn roads_use_builtin_catalog(&self) -> bool {
            true
        }
    }

    const HILL_CENTER: (i32, i32) = (0, 24);
    const HILL_TOP_STEPS: i32 = 8;

    fn hill_corner_height(x: i32, z: i32) -> i16 {
        let distance = (x - HILL_CENTER.0).abs().max((z - HILL_CENTER.1).abs());
        i16::try_from((HILL_TOP_STEPS - distance / 2).max(0)).unwrap()
    }

    /// Flat land with a stepped hill north of the starter zone, across the
    /// straight line between the preferred horizontal gates.
    struct HillSource(FlatSource);

    impl ChunkSource for HillSource {
        fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
            let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for z in 0..CHUNK_SIDE {
                for x in 0..CHUNK_SIDE {
                    let tile_x = cx * CHUNK_SIDE as i32 + x as i32;
                    let tile_z = cz * CHUNK_SIDE as i32 + z as i32;
                    let corner = (z * CHUNK_SIDE + x) * 4;
                    chunk.heights[corner..corner + 4].copy_from_slice(&[
                        hill_corner_height(tile_x, tile_z),
                        hill_corner_height(tile_x + 1, tile_z),
                        hill_corner_height(tile_x + 1, tile_z + 1),
                        hill_corner_height(tile_x, tile_z + 1),
                    ]);
                }
            }
            encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))
        }

        fn roads_use_builtin_catalog(&self) -> bool {
            true
        }
    }

    #[test]
    fn generated_highway_detours_around_a_large_hill() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, HillSource(FlatSource::new().unwrap())).unwrap();
        let mut terrain = TerrainCache::new();
        let route = find_route(&mut world, &mut terrain, bounds, true, &[])
            .unwrap()
            .unwrap();
        let start = route[0];
        let end = *route.last().unwrap();
        assert_eq!(start.0, bounds.min_x);
        assert_eq!(end.0, bounds.max_x);
        assert_eq!(
            terrain.tile(&mut world, start.0, start.1).unwrap().height,
            0
        );
        assert_eq!(terrain.tile(&mut world, end.0, end.1).unwrap().height, 0);
        assert!(
            terrain.tile(&mut world, 0, start.1).unwrap().height >= HILL_TOP_STEPS / 2,
            "the straight line between the gates must cross the hill"
        );
        let mut highest = 0;
        for segment in route.windows(2) {
            let (from, to) = (segment[0], segment[1]);
            let steps = (to.0 - from.0).abs().max((to.1 - from.1).abs());
            for step in 0..=steps {
                let x = from.0 + (to.0 - from.0).signum() * step;
                let z = from.1 + (to.1 - from.1).signum() * step;
                highest = highest.max(terrain.tile(&mut world, x, z).unwrap().height);
            }
        }
        assert_eq!(highest, 0, "route {route:?} climbs the hill");

        generate(&mut world, 42, 1).unwrap();
        let roads = regional_roads(&world, 1);
        assert!(!roads.is_empty());
        for road in &roads {
            assert_eq!(
                terrain.tile(&mut world, road.x, road.z).unwrap().height,
                0,
                "highway piece {road:?} is on the hill"
            );
        }
    }

    #[test]
    fn coarse_grid_includes_both_finite_edges() {
        assert_eq!(
            axis(-64, 63),
            vec![
                -64, -60, -56, -52, -48, -44, -40, -36, -32, -28, -24, -20, -16, -12, -8, -4, 0, 4,
                8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 63
            ]
        );
    }

    #[test]
    fn starter_zone_is_excluded_but_its_surrounding_area_remains_routable() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        assert!(inside_starter_zone(bounds, (0, 0)));
        assert!(!inside_starter_zone(bounds, (0, 18)));
    }

    #[test]
    fn octile_heuristic_is_zero_at_goal_and_symmetric() {
        assert_eq!(heuristic(4, 7, 4, 7), 0);
        assert_eq!(heuristic(1, 9, 8, 3), heuristic(8, 3, 1, 9));
    }

    #[test]
    fn generated_highway_has_two_regional_one_way_tracks_and_is_repeatable() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let make_world = || {
            let source = GeneratedSource::new(42, bounds, "plain", 0).unwrap();
            ChunkWorld::new(bounds, source).unwrap()
        };
        let mut first = make_world();
        generate(&mut first, 42, 1).unwrap();
        let generated = first.modified_chunks();
        assert!(!first.can_undo());

        let mut regional_count = 0;
        let mut forward_count = 0;
        let mut reverse_count = 0;
        for (_, _, encoded) in &generated {
            let chunk = decode_chunk(encoded).unwrap();
            let roads = decode_roads_section(&chunk.roads).unwrap();
            for road in &roads.pieces {
                if road.regional_id != 1
                    || road.flags & format_constants::ROAD_REGIONAL_FLAG as u8 == 0
                {
                    continue;
                }
                regional_count += 1;
                if road.flags & format_constants::ROAD_ONEWAY_REVERSED_FLAG as u8 == 0 {
                    forward_count += 1;
                } else {
                    reverse_count += 1;
                }
            }
        }
        assert!(regional_count > 0);
        assert!(forward_count > 0);
        assert!(reverse_count > 0);

        let mut second = make_world();
        generate(&mut second, 42, 1).unwrap();
        assert_eq!(generated, second.modified_chunks());
        assert_eq!(
            first.regional_gates(42).unwrap(),
            second.regional_gates(42).unwrap()
        );
    }

    #[test]
    fn generation_falls_back_to_cardinal_roads_on_sloped_terrain_without_water() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let source = SlopedSource(FlatSource::new().unwrap());
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        generate(&mut world, 42, 1).unwrap();
        let roads = regional_roads(&world, 1);
        assert!(!roads.is_empty());
        assert!(roads.iter().all(|road| {
            !road.id.contains("/diag")
                && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 == 0
        }));
    }

    #[test]
    fn generation_rejects_a_map_with_no_dry_boundary_without_leaving_roads() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let source = WaterSource(FlatSource::new().unwrap());
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        assert!(matches!(
            generate(&mut world, 42, 1),
            Err(WorldError::InvalidEdit(message))
                if message == "no buildable regional highway route found"
        ));
        assert!(world.modified_chunks().is_empty());
    }

    #[test]
    fn a_dry_gate_rejects_a_bridge_flagged_road() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let first = [(-64, 20), (63, 20)];
        let second = [(-64, 21), (63, 21)];
        assert!(try_build_track_pair(&mut world, &first, &second, 1, false, false).unwrap());
        let mut terrain = TerrainCache::new();
        assert!(pair_has_dry_gate_tiles(&mut world, &mut terrain, &first, &second).unwrap());
        assert!(pair_has_ground_gate_roads(&mut world, &first, &second, 1).unwrap());

        let (x, z) = first[0];
        let cx = x.div_euclid(CHUNK_SIDE as i32);
        let cz = z.div_euclid(CHUNK_SIDE as i32);
        let mut chunk = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
        let mut section = decode_roads_section(&chunk.roads).unwrap();
        let road = section
            .pieces
            .iter_mut()
            .find(|road| {
                i32::from(road.x) == x.rem_euclid(CHUNK_SIDE as i32)
                    && i32::from(road.z) == z.rem_euclid(CHUNK_SIDE as i32)
                    && road.regional_id == 1
            })
            .unwrap();
        road.flags |= crate::constants::roads::BRIDGE_FLAG as u8;
        chunk.roads = encode_roads_section(&section).unwrap();
        world.put(cx, cz, encode_chunk(&chunk).unwrap()).unwrap();
        assert!(!pair_has_ground_gate_roads(&mut world, &first, &second, 1).unwrap());
    }

    #[test]
    fn demolition_cannot_remove_the_last_connection_to_a_gate() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let first = [(-64, 20), (0, 20)];
        let second = offset_path(&first, (0, 1)).unwrap();
        assert!(try_build_track_pair(&mut world, &first, &second, 1, false, false).unwrap());
        world
            .build_road_path(&[(0, 20), (4, 20)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world.get(0, 1).unwrap();
        assert!(has_player_connection_to_gate(&mut world).unwrap());

        let before = world.modified_chunks();
        let can_undo = world.can_undo();
        assert!(matches!(
            world.remove_roads(&[(0, 20)]),
            Err(WorldError::EditRejected(
                EditRejection::DemolishLastConnection
            ))
        ));
        assert_eq!(world.modified_chunks(), before);
        assert_eq!(world.can_undo(), can_undo);
        let result = world.demolish_area((0, 20), (0, 20), crate::layers::TileLayer::Upper);
        assert!(
            matches!(
                &result,
                Err(WorldError::EditRejected(
                    EditRejection::DemolishLastConnection
                ))
            ),
            "{result:?}"
        );
        assert_eq!(world.modified_chunks(), before);
        assert_eq!(world.can_undo(), can_undo);
        assert!(has_player_connection_to_gate(&mut world).unwrap());
    }

    #[test]
    fn highway_planner_accepts_a_boundary_route_with_a_right_angle() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let preview = world
            .preview_road(
                &[(-64, 20), (36, 20), (40, 24), (63, 24)],
                "highway",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
    }

    #[test]
    fn paired_tracks_share_bridge_profiles_and_opposite_flow_on_asymmetric_water() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        world.paint_water(&[(0, -3), (1, 3)], true).unwrap();
        let first = [(0, -12), (0, 12)];
        let second = [(1, -12), (1, 12)];
        assert!(try_build_track_pair(&mut world, &first, &second, 1, false, false).unwrap());

        let roads = regional_roads(&world, 1);
        let merges = compute_road_merges(&roads).unwrap();
        for z in [-3, 3] {
            for x in [0, 1] {
                let road = roads
                    .iter()
                    .find(|road| road.x == x && road.z == z)
                    .unwrap();
                assert_eq!(
                    i32::from(road.base_height),
                    crate::constants::roads::BRIDGE_CLEARANCE_STEPS
                );
                assert_ne!(road.flags & crate::constants::roads::BRIDGE_FLAG as u8, 0);
            }
        }
        for z in -11..=11 {
            assert!(
                merges.seams.iter().any(|seam| {
                    seam.seam_type == RoadSeamType::MedianBarrier
                        && seam.first.z == z
                        && seam.second.z == z
                }),
                "missing opposing matched section at z={z}: {:?}",
                roads.iter().filter(|road| road.z == z).collect::<Vec<_>>()
            );
        }
        for x in [0, 1] {
            let track = roads.iter().filter(|road| road.x == x).collect::<Vec<_>>();
            assert!(track.iter().all(|road| {
                i32::from(road.base_height) <= crate::constants::roads::BRIDGE_CLEARANCE_STEPS
            }));
        }
    }

    #[test]
    fn paired_tracks_bridge_one_river_with_one_ramp_at_each_end() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let water = (-3..=3).flat_map(|z| [(0, z), (1, z)]).collect::<Vec<_>>();
        world.paint_water(&water, true).unwrap();
        let first = [(0, -12), (0, 12)];
        let second = [(1, -12), (1, 12)];
        assert!(try_build_track_pair(&mut world, &first, &second, 1, false, false).unwrap());

        let roads = regional_roads(&world, 1);
        let merges = compute_road_merges(&roads).unwrap();
        let bridge_flag = crate::constants::roads::BRIDGE_FLAG as u8;
        for x in [0, 1] {
            let track = roads.iter().filter(|road| road.x == x).collect::<Vec<_>>();
            assert!(track.iter().all(|road| {
                i32::from(road.base_height) <= crate::constants::roads::BRIDGE_CLEARANCE_STEPS
            }));
            let ramps = track
                .iter()
                .filter(|road| road.id.ends_with("/slope"))
                .collect::<Vec<_>>();
            assert_eq!(
                ramps.len(),
                2 * crate::constants::roads::BRIDGE_CLEARANCE_STEPS as usize
            );
            assert!(ramps.iter().all(|road| road.flags & bridge_flag != 0));
        }
        for z in -11..=11 {
            assert!(
                merges.seams.iter().any(|seam| {
                    seam.seam_type == RoadSeamType::MedianBarrier
                        && seam.first.z == z
                        && seam.second.z == z
                }),
                "missing highway median at z={z}"
            );
        }
        assert!(merges.seams.iter().any(|seam| {
            seam.seam_type == RoadSeamType::MedianBarrier
                && seam.first.id.ends_with("/slope")
                && seam.second.id.ends_with("/slope")
                && seam.first.flags & bridge_flag != 0
                && seam.second.flags & bridge_flag != 0
        }));
    }

    #[test]
    fn generated_highway_supports_a_flat_diagonal_detour() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let first = [(-64, 20), (-2, 20), (2, 24), (6, 20), (63, 20)];
        let second = offset_path(&first, (0, 1)).unwrap();
        assert!(try_build_track_pair(&mut world, &first, &second, 1, true, false).unwrap());
        let diagonal_count = world
            .modified_chunks()
            .into_iter()
            .map(|(_, _, encoded)| {
                let chunk = decode_chunk(&encoded).unwrap();
                let roads = decode_roads_section(&chunk.roads).unwrap();
                roads
                    .pieces
                    .iter()
                    .filter(|road| {
                        road.regional_id == 1
                            && roads.ids[usize::from(road.id_index)].contains("/diag")
                    })
                    .count()
            })
            .sum::<usize>();
        assert!(diagonal_count > 0);
    }

    #[test]
    fn regional_highways_build_for_all_presets_and_seed_samples() {
        let playable_bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let bounds = playable_bounds.with_fog_ring().unwrap();
        for preset in ["plain", "river-valley", "mountains", "coast"] {
            for seed in [42, 1337, 2025] {
                let source = GeneratedSource::new(seed, bounds, preset, 0).unwrap();
                let mut world = ChunkWorld::new(bounds, source).unwrap();
                generate(&mut world, seed, 1)
                    .unwrap_or_else(|error| panic!("{preset}, seed {seed}: {error}"));
                let mut regional_pieces = 0;
                let center_x = (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2;
                let center_z = (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2;
                let starter_half =
                    i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
                        + i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES)
                        + 1;
                for (cx, cz, encoded) in world.modified_chunks() {
                    let chunk = decode_chunk(&encoded).unwrap();
                    let roads = decode_roads_section(&chunk.roads).unwrap();
                    for road in &roads.pieces {
                        if road.regional_id != 1
                            || road.flags & format_constants::ROAD_REGIONAL_FLAG as u8 == 0
                        {
                            continue;
                        }
                        regional_pieces += 1;
                        let id = &roads.ids[usize::from(road.id_index)];
                        let x = i64::from(cx * CHUNK_SIDE as i32 + i32::from(road.x));
                        let z = i64::from(cz * CHUNK_SIDE as i32 + i32::from(road.z));
                        assert!(
                            (x - center_x).abs() > starter_half
                                || (z - center_z).abs() > starter_half,
                            "{preset}, seed {seed}: highway intersects starter zone at ({x}, {z})"
                        );
                        let is_bridge =
                            road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0;
                        assert!(
                            !is_bridge || !id.contains("/diag"),
                            "{preset}, seed {seed}: bridge on diagonal piece {id}"
                        );
                    }
                }
                assert!(regional_pieces > 0, "{preset}, seed {seed}");
                assert_eq!(
                    world.regional_gate_roads().unwrap().len(),
                    4,
                    "{preset}, seed {seed}: expected two gates for each opposing track"
                );
                let gates = world.regional_gates(seed).unwrap();
                assert_eq!(gates.len(), 2, "{preset}, seed {seed}");
                for (number, gate) in gates.iter().enumerate() {
                    assert_eq!(usize::from(gate.number), number);
                    assert_eq!(gate.regional_id, 1);
                    assert_eq!(gate.roads.len(), 2);
                    assert_eq!(
                        gate.attractiveness,
                        gate_attractiveness(seed, gate.regional_id, gate.number)
                    );
                    assert!(
                        gate.roads.iter().any(|road| {
                            road.x < playable_bounds.min_x
                                || road.x > playable_bounds.max_x
                                || road.z < playable_bounds.min_z
                                || road.z > playable_bounds.max_z
                        }),
                        "{preset}, seed {seed}: gate remains on the playable edge"
                    );
                    let mut terrain = TerrainCache::new();
                    for road in &gate.roads {
                        assert!(
                            !terrain.tile(&mut world, road.x, road.z).unwrap().water,
                            "{preset}, seed {seed}: gate on water at ({}, {})",
                            road.x,
                            road.z
                        );
                        assert_eq!(
                            road.flags & crate::constants::roads::BRIDGE_FLAG as u8,
                            0,
                            "{preset}, seed {seed}: gate on bridge at ({}, {})",
                            road.x,
                            road.z
                        );
                    }
                }
                let roads = regional_roads(&world, 1);
                let merges = compute_road_merges(&roads).unwrap();
                for first in roads
                    .iter()
                    .filter(|road| road.id.ends_with("/straight") || road.id.ends_with("/slope"))
                {
                    let neighbor = if first.rot_mirror & 1 == 0 {
                        (first.x + 1, first.z)
                    } else {
                        (first.x, first.z + 1)
                    };
                    for second in roads.iter().filter(|road| {
                        (road.x, road.z) == neighbor
                            && road.rot_mirror & 1 == first.rot_mirror & 1
                            && (road.id.ends_with("/straight") || road.id.ends_with("/slope"))
                    }) {
                        assert!(
                            merges.seams.iter().any(|seam| {
                                seam.seam_type == RoadSeamType::MedianBarrier
                                    && ((&seam.first == first && &seam.second == second)
                                        || (&seam.first == second && &seam.second == first))
                            }),
                            "{preset}, seed {seed}: unmatched carriageways {first:?}, {second:?}"
                        );
                    }
                }
            }
        }
    }
}
