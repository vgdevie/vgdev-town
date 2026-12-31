use std::cmp::{Ordering, Reverse};
use std::collections::{BTreeSet, BinaryHeap, HashMap, HashSet, VecDeque};

use world_format::{
    decode_chunk, decode_roads_section, encode_chunk, encode_roads_section, ChunkData, CHUNK_SIDE,
};

use crate::constants::{map_generator, world_format as format_constants};
use crate::roads::{lane_id_prefix, PlacedRoad, RoadLevelOptions};
use crate::world::{ChunkSource, ChunkWorld, WorldBounds, WorldError};

type HighwayPath = Vec<(i32, i32)>;
type HighwayTrackPair = (HighwayPath, HighwayPath);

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
    max_height: i32,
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
            let encoded = world.source_chunk(chunk_key.0, chunk_key.1)?;
            let chunk = decode_chunk(&encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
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
            max_height,
            slope: max_height - min_height,
            water: chunk.water_mask[tile / 8] & (1 << (tile % 8)) != 0,
        })
    }
}

pub(crate) fn generate<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    seed: u64,
    count: u8,
    playable_bounds: WorldBounds,
    sea_level_steps: i32,
) -> Result<(), WorldError> {
    let bounds = world.bounds();
    let width = i64::from(bounds.max_x) - i64::from(bounds.min_x) + 1;
    let height = i64::from(bounds.max_z) - i64::from(bounds.min_z) + 1;
    if width.min(height) < map_generator::REGIONAL_HIGHWAYS_MIN_MAP_SIDE_TILES as i64 {
        return Ok(());
    }

    let mut terrain = TerrainCache::new();
    let mut occupied = HashSet::new();
    let mut existing_orientation = None;
    for route_index in 0..count {
        let prefer_horizontal = seed.wrapping_add(u64::from(route_index)) & 1 == 0;
        let orientations = match existing_orientation {
            Some(horizontal) => vec![horizontal],
            None => vec![prefer_horizontal, !prefer_horizontal],
        };
        let side = if prefer_horizontal { 1 } else { -1 };
        let id = u16::from(route_index) + 1;
        let mut built = None;
        for allow_diagonal in [true, false] {
            let mut candidates = Vec::new();
            for &horizontal in &orientations {
                let offset = highway_offset(horizontal, side);
                let options = RouteSearch {
                    horizontal,
                    offset,
                    playable_bounds,
                    sea_level_steps,
                    allow_diagonal,
                    occupied: &occupied,
                };
                for (first, cost) in find_safe_routes(world, &mut terrain, &options)? {
                    let Some(second) = offset_track(&first, offset)? else {
                        continue;
                    };
                    if candidates.iter().any(|candidate: &RouteCandidate| {
                        candidate.first == first && candidate.second == second
                    }) {
                        continue;
                    }
                    if let Some(candidate) = assess_route(
                        world,
                        &mut terrain,
                        (first, second),
                        playable_bounds,
                        sea_level_steps,
                        cost,
                        &occupied,
                    )? {
                        candidates.push(candidate);
                    }
                }
            }
            sort_route_candidates(&mut candidates);
            let mut candidates = VecDeque::from(candidates);
            let mut checked_turning_fallback = false;
            while let Some(candidate) = candidates.pop_front() {
                if !candidate.multiple_turns && !checked_turning_fallback {
                    checked_turning_fallback = true;
                    if let Some(turning) = flat_diagonal_gate_route(
                        world,
                        &mut terrain,
                        bounds,
                        playable_bounds,
                        sea_level_steps,
                        &occupied,
                    )? {
                        candidates.push_front(candidate);
                        candidates.push_back(turning);
                        sort_route_candidates(candidates.make_contiguous());
                        continue;
                    }
                }
                if build_safe_route(world, &mut terrain, &candidate, id, sea_level_steps)? {
                    built = Some((candidate.first, candidate.second));
                    break;
                }
            }
            if built.is_some() {
                break;
            }
        }
        if built.is_none() {
            let mut candidates = Vec::new();
            if let Some(candidate) = flat_diagonal_gate_route(
                world,
                &mut terrain,
                bounds,
                playable_bounds,
                sea_level_steps,
                &occupied,
            )? {
                candidates.push(candidate);
            }
            for &horizontal in &orientations {
                let offset = highway_offset(horizontal, side);
                let cross = if horizontal {
                    (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2
                } else {
                    (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2
                } + i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
                    + i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES)
                    + i64::from(map_generator::REGIONAL_HIGHWAYS_GRID_TILES);
                let cross = i32::try_from(cross).map_err(|_| {
                    WorldError::InvalidEdit("regional route coordinate exceeds int32".into())
                })?;
                let start = if horizontal {
                    (bounds.min_x, cross)
                } else {
                    (cross, bounds.min_z)
                };
                for first in
                    straight_route_candidates(bounds, playable_bounds, horizontal, start, offset)
                {
                    let second = offset_path(&first, offset)?;
                    if let Some(candidate) = assess_straight_route_terrain(
                        world,
                        &mut terrain,
                        (first, second),
                        sea_level_steps,
                        &occupied,
                    )? {
                        candidates.push(candidate);
                    }
                }
            }
            sort_route_candidates(&mut candidates);
            for candidate in candidates {
                let candidate = if candidate.multiple_turns {
                    candidate
                } else {
                    let Some(candidate) = assess_route(
                        world,
                        &mut terrain,
                        (candidate.first, candidate.second),
                        playable_bounds,
                        sea_level_steps,
                        candidate.cost,
                        &occupied,
                    )?
                    else {
                        continue;
                    };
                    candidate
                };
                if build_safe_route(world, &mut terrain, &candidate, id, sea_level_steps)? {
                    built = Some((candidate.first, candidate.second));
                    break;
                }
            }
        }
        let (path, second) = built.ok_or_else(|| {
            WorldError::InvalidEdit("no buildable regional highway route found".into())
        })?;
        existing_orientation = opposing_edge_orientation(bounds, &path);
        mark_route_occupied(&mut occupied, &path);
        mark_route_occupied(&mut occupied, &second);
    }
    world.clear_history();
    Ok(())
}

fn opposing_edge_orientation(bounds: WorldBounds, path: &[(i32, i32)]) -> Option<bool> {
    let (&start, &end) = path.first().zip(path.last())?;
    if start.0.min(end.0) == bounds.min_x && start.0.max(end.0) == bounds.max_x {
        Some(true)
    } else if start.1.min(end.1) == bounds.min_z && start.1.max(end.1) == bounds.max_z {
        Some(false)
    } else {
        None
    }
}

fn mark_route_occupied(occupied: &mut HashSet<(i32, i32)>, path: &[(i32, i32)]) {
    let margin = map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES;
    for segment in path.windows(2) {
        let dx = i64::from(segment[1].0) - i64::from(segment[0].0);
        let dz = i64::from(segment[1].1) - i64::from(segment[0].1);
        for step in 0..=dx.abs().max(dz.abs()) {
            let x = i32::try_from(i64::from(segment[0].0) + dx.signum() * step)
                .expect("route stays between its endpoints");
            let z = i32::try_from(i64::from(segment[0].1) + dz.signum() * step)
                .expect("route stays between its endpoints");
            for offset_x in -margin..=margin {
                for offset_z in -margin..=margin {
                    if let (Some(x), Some(z)) = (x.checked_add(offset_x), z.checked_add(offset_z)) {
                        occupied.insert((x, z));
                    }
                }
            }
        }
    }
}

fn highway_offset(horizontal: bool, side: i32) -> (i32, i32) {
    let offset = side * map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES;
    if horizontal {
        (0, offset)
    } else {
        (offset, 0)
    }
}

struct RouteCandidate {
    first: HighwayPath,
    second: HighwayPath,
    terrain_cost: u64,
    terrain_tiles: usize,
    multiple_turns: bool,
    cost: u32,
}

fn sort_route_candidates(candidates: &mut [RouteCandidate]) {
    // Allow one elevation step of average terrain cost to gain several turns.
    let preference_cost = |candidate: &RouteCandidate| {
        u128::from(candidate.terrain_cost)
            + if candidate.multiple_turns {
                0
            } else {
                map_generator::REGIONAL_HIGHWAYS_ELEVATION_COST as u128
                    * candidate.terrain_tiles as u128
            }
    };
    candidates.sort_by(|first, second| {
        (preference_cost(first) * second.terrain_tiles as u128)
            .cmp(&(preference_cost(second) * first.terrain_tiles as u128))
            .then_with(|| second.multiple_turns.cmp(&first.multiple_turns))
            .then_with(|| first.cost.cmp(&second.cost))
    });
}

fn tile_terrain_cost(sample: TileSample, sea_level_steps: i32) -> u64 {
    let elevation = u64::try_from((sample.height - sea_level_steps).max(0))
        .expect("non-negative height")
        * map_generator::REGIONAL_HIGHWAYS_ELEVATION_COST as u64;
    elevation
        .saturating_add(sample.slope as u64 * map_generator::REGIONAL_HIGHWAYS_SLOPE_COST as u64)
        .saturating_add(if sample.water {
            map_generator::REGIONAL_HIGHWAYS_WATER_COST as u64
        } else {
            0
        })
}

fn assess_straight_route_terrain<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    (first, second): HighwayTrackPair,
    sea_level_steps: i32,
    occupied: &HashSet<(i32, i32)>,
) -> Result<Option<RouteCandidate>, WorldError> {
    if !pair_has_usable_gate_tiles(world, terrain, &first, &second, sea_level_steps)? {
        return Ok(None);
    }
    let max_height =
        sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    let mut terrain_cost = 0u64;
    let mut terrain_tiles = 0usize;
    for path in [&first, &second] {
        let [start, end] = path.as_slice() else {
            return Err(WorldError::InvalidEdit(
                "straight regional route must have two endpoints".into(),
            ));
        };
        let dx = i64::from(end.0) - i64::from(start.0);
        let dz = i64::from(end.1) - i64::from(start.1);
        if (dx == 0) == (dz == 0) {
            return Err(WorldError::InvalidEdit(
                "straight regional route must follow one axis".into(),
            ));
        }
        for step in 0..=dx.abs().max(dz.abs()) {
            let x = i32::try_from(i64::from(start.0) + dx.signum() * step)
                .expect("route stays between its endpoints");
            let z = i32::try_from(i64::from(start.1) + dz.signum() * step)
                .expect("route stays between its endpoints");
            if too_close_to_starter_zone(world.bounds(), (x, z)) || occupied.contains(&(x, z)) {
                return Ok(None);
            }
            let sample = terrain.tile(world, x, z)?;
            if sample.max_height > max_height {
                return Ok(None);
            }
            terrain_cost = terrain_cost.saturating_add(tile_terrain_cost(sample, sea_level_steps));
            terrain_tiles += 1;
        }
    }
    Ok(Some(RouteCandidate {
        first,
        second,
        terrain_cost,
        terrain_tiles,
        multiple_turns: false,
        cost: 0,
    }))
}

fn assess_route<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    (first, second): HighwayTrackPair,
    playable_bounds: WorldBounds,
    sea_level_steps: i32,
    cost: u32,
    occupied: &HashSet<(i32, i32)>,
) -> Result<Option<RouteCandidate>, WorldError> {
    if !pair_has_usable_gate_tiles(world, terrain, &first, &second, sea_level_steps)? {
        return Ok(None);
    }
    let bounds = world.bounds();
    for path in [&first, &second] {
        for &(x, z) in [path.first(), path.last()].into_iter().flatten() {
            let crosses_playable = if x == bounds.min_x || x == bounds.max_x {
                z >= playable_bounds.min_z && z <= playable_bounds.max_z
            } else {
                x >= playable_bounds.min_x && x <= playable_bounds.max_x
            };
            if !crosses_playable {
                return Ok(None);
            }
        }
    }
    let first_preview = world.preview_paired_highway(&first, &second)?;
    let mut reversed_second = second.clone();
    reversed_second.reverse();
    let second_preview =
        world.preview_road_levels(&reversed_second, "highway", regional_track_options())?;
    for preview in [&first_preview, &second_preview] {
        if preview.status == "red"
            || preview.reasons.iter().any(|reason| {
                matches!(reason.code, "parallel_height_mismatch" | "highway_at_grade")
            })
        {
            return Ok(None);
        }
    }
    let multiple_turns = first_preview
        .pieces
        .iter()
        .filter(|road| {
            road.id.ends_with("/turn_90")
                || road.id.ends_with("/diag_in")
                || road.id.ends_with("/diag_out")
        })
        .count()
        >= 2;
    let tiles = first_preview
        .pieces
        .iter()
        .chain(&second_preview.pieces)
        .map(|road| (road.x, road.z))
        .collect::<BTreeSet<_>>();
    if tiles.is_empty() {
        return Ok(None);
    }
    let max_height =
        sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    let mut terrain_cost = 0u64;
    for &(x, z) in &tiles {
        if too_close_to_starter_zone(world.bounds(), (x, z)) || occupied.contains(&(x, z)) {
            return Ok(None);
        }
        let sample = terrain.tile(world, x, z)?;
        if sample.max_height > max_height {
            return Ok(None);
        }
        terrain_cost = terrain_cost.saturating_add(tile_terrain_cost(sample, sea_level_steps));
    }
    Ok(Some(RouteCandidate {
        first,
        second,
        terrain_cost,
        terrain_tiles: tiles.len(),
        multiple_turns,
        cost,
    }))
}

fn build_safe_route<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    candidate: &RouteCandidate,
    id: u16,
    sea_level_steps: i32,
) -> Result<bool, WorldError> {
    if !try_build_track_pair(world, &candidate.first, &candidate.second, id, false, false)? {
        return Ok(false);
    }
    let max_height =
        sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    let valid = (|| {
        for (cx, cz, encoded) in world.modified_chunks() {
            let chunk = decode_chunk(&encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let roads = decode_roads_section(&chunk.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for road in roads.pieces.iter().filter(|road| road.regional_id == id) {
                let x = cx * CHUNK_SIDE as i32 + i32::from(road.x);
                let z = cz * CHUNK_SIDE as i32 + i32::from(road.z);
                if terrain.tile(world, x, z)?.max_height > max_height {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    })();
    match valid {
        Ok(true) => Ok(true),
        Ok(false) => {
            world.undo()?;
            world.undo()?;
            Ok(false)
        }
        Err(error) => {
            world.undo()?;
            world.undo()?;
            Err(error)
        }
    }
}

fn too_close_to_starter_zone(bounds: WorldBounds, (x, z): (i32, i32)) -> bool {
    let center_x = (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2;
    let center_z = (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2;
    let half = i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
        + 2 * i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES);
    (i64::from(x) - center_x).abs() <= half && (i64::from(z) - center_z).abs() <= half
}

fn pair_has_usable_gate_tiles<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    first: &[(i32, i32)],
    second: &[(i32, i32)],
    sea_level_steps: i32,
) -> Result<bool, WorldError> {
    let max_height =
        sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    for path in [first, second] {
        let Some((&start, &end)) = path.first().zip(path.last()) else {
            return Err(WorldError::InvalidEdit(
                "regional highway route has no endpoints".into(),
            ));
        };
        for (x, z) in [start, end] {
            let sample = terrain.tile(world, x, z)?;
            if sample.water || sample.max_height > max_height {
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

fn flat_diagonal_gate_route<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    bounds: WorldBounds,
    playable_bounds: WorldBounds,
    sea_level_steps: i32,
    occupied: &HashSet<(i32, i32)>,
) -> Result<Option<RouteCandidate>, WorldError> {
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
                        && pair_has_usable_gate_tiles(
                            world,
                            terrain,
                            &pair.0,
                            &pair.1,
                            sea_level_steps,
                        )?
                        && diagonal_pair_is_flat(world, terrain, &pair.0, &pair.1)?
                        && cardinal_legs_are_usable(
                            world,
                            terrain,
                            &pair,
                            sea_level_steps,
                            occupied,
                        )?
                    {
                        if let Some(candidate) = assess_route(
                            world,
                            terrain,
                            pair.clone(),
                            playable_bounds,
                            sea_level_steps,
                            0,
                            occupied,
                        )? {
                            return Ok(Some(candidate));
                        }
                    }
                    pair.0 = rotate_route(&pair.0, bounds)?;
                    pair.1 = rotate_route(&pair.1, bounds)?;
                }
            }
        }
    }
    Ok(None)
}

/// Every expansion of the diagonal fallback keeps both straight legs tile for tile.
/// Reject impossible legs before running two full road previews; the final check
/// in assess_route still validates the planner's actual diagonal and turn pieces.
fn cardinal_legs_are_usable<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    pair: &HighwayTrackPair,
    sea_level_steps: i32,
    occupied: &HashSet<(i32, i32)>,
) -> Result<bool, WorldError> {
    let max_height =
        sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    for path in [&pair.0, &pair.1] {
        for segment in path.windows(2) {
            let ((x0, z0), (x1, z1)) = (segment[0], segment[1]);
            if x0 != x1 && z0 != z1 {
                continue;
            }
            for z in z0.min(z1)..=z0.max(z1) {
                for x in x0.min(x1)..=x0.max(x1) {
                    if too_close_to_starter_zone(world.bounds(), (x, z))
                        || occupied.contains(&(x, z))
                        || terrain.tile(world, x, z)?.max_height > max_height
                    {
                        return Ok(false);
                    }
                }
            }
        }
    }
    Ok(true)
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
    playable_bounds: WorldBounds,
    horizontal: bool,
    preferred_start: (i32, i32),
    offset: (i32, i32),
) -> Vec<Vec<(i32, i32)>> {
    let (min, max, playable_min, playable_max, preferred, min_cross, max_cross) = if horizontal {
        (
            bounds.min_z,
            bounds.max_z,
            playable_bounds.min_z,
            playable_bounds.max_z,
            preferred_start.1,
            bounds.min_x,
            bounds.max_x,
        )
    } else {
        (
            bounds.min_x,
            bounds.max_x,
            playable_bounds.min_x,
            playable_bounds.max_x,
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
                    && value >= playable_min
                    && value <= playable_max
                    && shifted >= playable_min
                    && shifted <= playable_max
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

fn track_is_previewable<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    path: &[(i32, i32)],
    require_diagonal: bool,
) -> Result<bool, WorldError> {
    let preview = world.preview_road_levels(path, "highway", regional_track_options())?;
    Ok(preview.status != "red"
        && !preview
            .reasons
            .iter()
            .any(|reason| matches!(reason.code, "parallel_height_mismatch" | "highway_at_grade"))
        && (!require_diagonal || preview.pieces.iter().any(|road| road.id.contains("/diag"))))
}

fn regional_track_options() -> RoadLevelOptions {
    RoadLevelOptions {
        start_level: 0,
        end_level: 0,
        constant_height: false,
        join: false,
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
        match world.build_road_path_levels(&reversed_second, "highway", regional_track_options()) {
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

struct RouteSearch<'a> {
    horizontal: bool,
    offset: (i32, i32),
    playable_bounds: WorldBounds,
    sea_level_steps: i32,
    allow_diagonal: bool,
    occupied: &'a HashSet<(i32, i32)>,
}

const TURN_STATES: usize = 3;
const ROUTE_STATE_WIDTH: usize = DIRECTIONS.len() * TURN_STATES;

fn route_state(node: usize, direction: usize, turns: usize) -> usize {
    node * ROUTE_STATE_WIDTH + direction * TURN_STATES + turns
}

fn gate_is_usable<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    point: (i32, i32),
    options: &RouteSearch<'_>,
) -> Result<bool, WorldError> {
    let Some(x) = point.0.checked_add(options.offset.0) else {
        return Ok(false);
    };
    let Some(z) = point.1.checked_add(options.offset.1) else {
        return Ok(false);
    };
    let max_height =
        options.sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    for (x, z) in [point, (x, z)] {
        if !world.bounds().contains_tile(x, z) || options.occupied.contains(&(x, z)) {
            return Ok(false);
        }
        let sample = terrain.tile(world, x, z)?;
        if sample.water || sample.max_height > max_height {
            return Ok(false);
        }
    }
    Ok(true)
}

fn search_heuristic(
    bounds: WorldBounds,
    point: (i32, i32),
    horizontal: bool,
    target_cross: i64,
) -> u32 {
    let (along, cross) = if horizontal {
        (
            i64::from(bounds.max_x) - i64::from(point.0),
            (i64::from(point.1) - target_cross).abs(),
        )
    } else {
        (
            i64::from(bounds.max_z) - i64::from(point.1),
            (i64::from(point.0) - target_cross).abs(),
        )
    };
    let diagonal = along.min(cross) as u32;
    let straight = (along.max(cross) - along.min(cross)) as u32;
    diagonal
        .saturating_mul(map_generator::REGIONAL_HIGHWAYS_DIAGONAL_COST as u32)
        .saturating_add(
            straight.saturating_mul(map_generator::REGIONAL_HIGHWAYS_CARDINAL_COST as u32),
        )
}

fn routing_step_cost<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    from: (i32, i32),
    to: (i32, i32),
    options: &RouteSearch<'_>,
) -> Result<Option<u32>, WorldError> {
    let dx = i64::from(to.0) - i64::from(from.0);
    let dz = i64::from(to.1) - i64::from(from.1);
    let diagonal = dx != 0 && dz != 0;
    if diagonal && dx.abs() != dz.abs() {
        return Ok(None);
    }
    let steps = dx.abs().max(dz.abs());
    let side = if options.horizontal {
        options.offset.1.signum()
    } else {
        -options.offset.0.signum()
    };
    let normal = (-dz.signum() as i32 * side, dx.signum() as i32 * side);
    let max_height =
        options.sea_level_steps + map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS;
    let margin = map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES;
    let mut previous = terrain.tile(world, from.0, from.1)?;
    let mut cost = 0u32;
    for step in 1..=steps {
        let x = i32::try_from(i64::from(from.0) + dx.signum() * step).map_err(|_| {
            WorldError::InvalidEdit("regional route coordinate exceeds int32".into())
        })?;
        let z = i32::try_from(i64::from(from.1) + dz.signum() * step).map_err(|_| {
            WorldError::InvalidEdit("regional route coordinate exceeds int32".into())
        })?;
        let mut sample = terrain.tile(world, x, z)?;
        for offset_x in -margin..=margin {
            for offset_z in -margin..=margin {
                if !diagonal && (offset_x, offset_z) != (0, 0) && (offset_x, offset_z) != normal {
                    continue;
                }
                let Some(sample_x) = x.checked_add(offset_x) else {
                    return Ok(None);
                };
                let Some(sample_z) = z.checked_add(offset_z) else {
                    return Ok(None);
                };
                let point = (sample_x, sample_z);
                if !world.bounds().contains_tile(sample_x, sample_z)
                    || too_close_to_starter_zone(world.bounds(), point)
                    || options.occupied.contains(&point)
                {
                    return Ok(None);
                }
                let other = terrain.tile(world, sample_x, sample_z)?;
                if other.max_height > max_height || (diagonal && other.water) {
                    return Ok(None);
                }
                sample.height = sample.height.max(other.height);
                sample.max_height = sample.max_height.max(other.max_height);
                sample.slope = sample.slope.max(other.slope);
                sample.water |= other.water;
            }
        }
        cost = cost.saturating_add(move_cost(
            previous,
            sample,
            diagonal,
            options.sea_level_steps,
        ));
        previous = sample;
    }
    Ok(Some(cost))
}

fn find_safe_routes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut TerrainCache,
    options: &RouteSearch<'_>,
) -> Result<Vec<(HighwayPath, u32)>, WorldError> {
    let bounds = world.bounds();
    let xs = axis(bounds.min_x, bounds.max_x);
    let zs = axis(bounds.min_z, bounds.max_z);
    let width = xs.len();
    let height = zs.len();
    let cross_axis = if options.horizontal { &zs } else { &xs };
    let center = if options.horizontal {
        (i64::from(bounds.min_z) + i64::from(bounds.max_z)) / 2
    } else {
        (i64::from(bounds.min_x) + i64::from(bounds.max_x)) / 2
    };
    let start_cross = center
        + i64::from(map_generator::REGIONAL_HIGHWAYS_STARTER_ZONE_HALF_TILES)
        + i64::from(map_generator::REGIONAL_HIGHWAYS_TRACK_OFFSET_TILES)
        + i64::from(map_generator::REGIONAL_HIGHWAYS_GRID_TILES);
    let goal_cross = start_cross
        + i64::try_from(cross_axis.len()).expect("grid side fits int64")
            / i64::from(map_generator::REGIONAL_HIGHWAYS_EDGE_POINT_SEPARATION_DIVISOR);
    let (cross_min, cross_max) = if options.horizontal {
        (options.playable_bounds.min_z, options.playable_bounds.max_z)
    } else {
        (options.playable_bounds.min_x, options.playable_bounds.max_x)
    };
    let nodes = width
        .checked_mul(height)
        .ok_or_else(|| WorldError::InvalidEdit("regional route grid is too large".into()))?;
    let states = nodes
        .checked_mul(ROUTE_STATE_WIDTH)
        .ok_or_else(|| WorldError::InvalidEdit("regional route grid is too large".into()))?;
    let mut distances = vec![u32::MAX; states];
    let mut parents = vec![usize::MAX; states];
    let mut edge_costs = vec![None; nodes * DIRECTIONS.len()];
    let mut goals = vec![false; cross_axis.len()];
    let mut open = BinaryHeap::new();
    let mut routes = Vec::new();
    let edge_direction = if options.horizontal { 0 } else { 2 };

    for (cross_index, &cross) in cross_axis.iter().enumerate() {
        let shifted_cross = if options.horizontal {
            cross.checked_add(options.offset.1)
        } else {
            cross.checked_add(options.offset.0)
        };
        if cross < cross_min
            || cross > cross_max
            || shifted_cross.is_none_or(|value| value < cross_min || value > cross_max)
        {
            continue;
        }
        let (start, goal, node) = if options.horizontal {
            (
                (bounds.min_x, cross),
                (bounds.max_x, cross),
                cross_index * width,
            )
        } else {
            ((cross, bounds.min_z), (cross, bounds.max_z), cross_index)
        };
        goals[cross_index] = gate_is_usable(world, terrain, goal, options)?;
        if !gate_is_usable(world, terrain, start, options)? {
            continue;
        }
        let state = route_state(node, edge_direction, 0);
        let cost = (i64::from(cross) - start_cross)
            .unsigned_abs()
            .saturating_mul(map_generator::REGIONAL_HIGHWAYS_CARDINAL_COST as u64)
            .min(u64::from(u32::MAX)) as u32;
        distances[state] = cost;
        open.push(Reverse((
            cost.saturating_add(search_heuristic(
                bounds,
                start,
                options.horizontal,
                goal_cross,
            )),
            cost,
            state,
        )));
    }

    while let Some(Reverse((_estimate, cost, state))) = open.pop() {
        if distances[state] != cost {
            continue;
        }
        let node = state / ROUTE_STATE_WIDTH;
        let direction_and_turns = state % ROUTE_STATE_WIDTH;
        let previous_direction = direction_and_turns / TURN_STATES;
        let turns = direction_and_turns % TURN_STATES;
        let x_index = node % width;
        let z_index = node / width;
        let at_goal = if options.horizontal {
            x_index == width - 1
        } else {
            z_index == height - 1
        };
        if at_goal {
            if previous_direction == edge_direction
                && (routes.is_empty() || turns == TURN_STATES - 1)
            {
                let mut route = Vec::new();
                let mut cursor = state;
                loop {
                    let node = cursor / ROUTE_STATE_WIDTH;
                    route.push((xs[node % width], zs[node / width]));
                    if parents[cursor] == usize::MAX {
                        break;
                    }
                    cursor = parents[cursor];
                }
                route.reverse();
                let cross = if options.horizontal {
                    zs[z_index]
                } else {
                    xs[x_index]
                };
                let gate_cost = (i64::from(cross) - goal_cross)
                    .unsigned_abs()
                    .saturating_mul(map_generator::REGIONAL_HIGHWAYS_CARDINAL_COST as u64)
                    .min(u64::from(u32::MAX)) as u32;
                routes.push((compress_route(&route), cost.saturating_add(gate_cost)));
                if turns == TURN_STATES - 1 {
                    break;
                }
            }
            continue;
        }
        let at_start = if options.horizontal {
            x_index == 0
        } else {
            z_index == 0
        };
        for (direction, &(dx, dz)) in DIRECTIONS.iter().enumerate() {
            if (at_start && direction != edge_direction)
                || (!options.allow_diagonal && dx != 0 && dz != 0)
            {
                continue;
            }
            let turn = direction
                .abs_diff(previous_direction)
                .min(DIRECTIONS.len() - direction.abs_diff(previous_direction));
            if turn > 2 {
                continue;
            }
            let next_x = x_index as isize + dx;
            let next_z = z_index as isize + dz;
            if next_x < 0 || next_z < 0 || next_x >= width as isize || next_z >= height as isize {
                continue;
            }
            let next_x = next_x as usize;
            let next_z = next_z as usize;
            let next_at_start = if options.horizontal {
                next_x == 0
            } else {
                next_z == 0
            };
            let next_at_goal = if options.horizontal {
                next_x == width - 1
            } else {
                next_z == height - 1
            };
            let next_cross = if options.horizontal { next_z } else { next_x };
            if next_at_start
                || (next_at_goal && (direction != edge_direction || !goals[next_cross]))
            {
                continue;
            }
            let edge_index = node * DIRECTIONS.len() + direction;
            let step_cost = match edge_costs[edge_index] {
                Some(cached) => cached,
                None => {
                    let result = routing_step_cost(
                        world,
                        terrain,
                        (xs[x_index], zs[z_index]),
                        (xs[next_x], zs[next_z]),
                        options,
                    )?;
                    edge_costs[edge_index] = Some(result);
                    result
                }
            };
            let Some(step_cost) = step_cost else {
                continue;
            };
            let next_turns = (turns + usize::from(turn != 0)).min(TURN_STATES - 1);
            let next_node = next_z * width + next_x;
            let next_state = route_state(next_node, direction, next_turns);
            let next_cost = cost
                .saturating_add(step_cost)
                .saturating_add(turn_cost(previous_direction, direction));
            if next_cost >= distances[next_state] {
                continue;
            }
            distances[next_state] = next_cost;
            parents[next_state] = state;
            let estimate = next_cost.saturating_add(search_heuristic(
                bounds,
                (xs[next_x], zs[next_z]),
                options.horizontal,
                goal_cross,
            ));
            open.push(Reverse((estimate, next_cost, next_state)));
        }
    }
    Ok(routes)
}

fn compress_route(route: &[(i32, i32)]) -> Vec<(i32, i32)> {
    let mut result = vec![route[0]];
    for window in route.windows(3) {
        let before = (
            (i64::from(window[1].0) - i64::from(window[0].0)).signum(),
            (i64::from(window[1].1) - i64::from(window[0].1)).signum(),
        );
        let after = (
            (i64::from(window[2].0) - i64::from(window[1].0)).signum(),
            (i64::from(window[2].1) - i64::from(window[1].1)).signum(),
        );
        if before != after {
            result.push(window[1]);
        }
    }
    result.push(*route.last().expect("route has a start"));
    result
}

fn track_normals(direction: (i32, i32), side: i32) -> Vec<(i32, i32)> {
    let mut normals = Vec::new();
    if direction.0 != 0 {
        normals.push((0, side * direction.0.signum()));
    }
    if direction.1 != 0 {
        normals.push((-side * direction.1.signum(), 0));
    }
    normals
}

fn offset_track(
    path: &[(i32, i32)],
    initial_offset: (i32, i32),
) -> Result<Option<Vec<(i32, i32)>>, WorldError> {
    let Some(first_segment) = path.get(..2) else {
        return Ok(None);
    };
    let initial_direction = (
        (i64::from(first_segment[1].0) - i64::from(first_segment[0].0)).signum() as i32,
        (i64::from(first_segment[1].1) - i64::from(first_segment[0].1)).signum() as i32,
    );
    let side =
        (initial_direction.0 * initial_offset.1 - initial_direction.1 * initial_offset.0).signum();
    if side == 0 {
        return Ok(None);
    }
    let directions = path
        .windows(2)
        .map(|pair| {
            (
                (i64::from(pair[1].0) - i64::from(pair[0].0)).signum() as i32,
                (i64::from(pair[1].1) - i64::from(pair[0].1)).signum() as i32,
            )
        })
        .collect::<Vec<_>>();
    let mut result = Vec::with_capacity(path.len());
    for (index, &point) in path.iter().enumerate() {
        let normal = if index == 0 {
            initial_offset
        } else if index == path.len() - 1 {
            let normals = track_normals(directions[index - 1], side);
            if normals.len() != 1 {
                return Ok(None);
            }
            normals[0]
        } else {
            let previous = track_normals(directions[index - 1], side);
            let next = track_normals(directions[index], side);
            if let Some(&shared) = previous.iter().find(|normal| next.contains(normal)) {
                shared
            } else if previous.len() == 1 && next.len() == 1 {
                (previous[0].0 + next[0].0, previous[0].1 + next[0].1)
            } else {
                return Ok(None);
            }
        };
        let x = point
            .0
            .checked_add(normal.0)
            .ok_or(WorldError::OutsideWorld(point.0, point.1))?;
        let z = point
            .1
            .checked_add(normal.1)
            .ok_or(WorldError::OutsideWorld(point.0, point.1))?;
        result.push((x, z));
    }
    Ok(Some(result))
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
    use crate::roads::{compute_road_merges, RoadHeightMode, RoadSeamType};
    use crate::world::{EditRejection, FlatSource, GeneratedSource, WorldBounds, WorldError};

    #[test]
    fn coast_highway_restore_golden() {
        let seed = 15_351_104_240_104_762_435;
        let playable = WorldBounds {
            min_x: -128,
            min_z: -128,
            max_x: 127,
            max_z: 127,
        };
        let bounds = playable.with_fog_ring().unwrap();
        struct CountingSource<'a>(GeneratedSource, &'a std::cell::Cell<usize>);
        impl ChunkSource for CountingSource<'_> {
            fn load(&self, x: i32, z: i32) -> Result<Vec<u8>, WorldError> {
                self.1.set(self.1.get() + 1);
                self.0.load(x, z)
            }
            fn roads_use_builtin_catalog(&self) -> bool {
                self.0.roads_use_builtin_catalog()
            }
        }
        let loads = std::cell::Cell::new(0);
        let source = CountingSource(
            GeneratedSource::new(seed, bounds, "coast", 0).unwrap(),
            &loads,
        );
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        generate(&mut world, seed, 1, playable, 0).unwrap();
        let mut hash = 0xcbf29ce484222325u64;
        for (x, z, bytes) in world.modified_chunks() {
            for byte in x
                .to_le_bytes()
                .into_iter()
                .chain(z.to_le_bytes())
                .chain(bytes)
            {
                hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
            }
        }
        // Baseline before pruning: identical ordered chunk bytes, 65,639 source loads.
        assert_eq!(hash, 0x5c3b_bfb0_3a7d_69d4);
        assert!(loads.get() < 3_000, "{} source loads", loads.get());
    }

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

    fn all_roads<S: ChunkSource>(world: &ChunkWorld<S>) -> Vec<PlacedRoad> {
        world
            .modified_chunks()
            .into_iter()
            .flat_map(|(cx, cz, encoded)| {
                let chunk = decode_chunk(&encoded).unwrap();
                let section = decode_roads_section(&chunk.roads).unwrap();
                section.pieces.into_iter().map(move |road| PlacedRoad {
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

    #[test]
    fn regional_highway_ramp_merges_preserve_regional_pieces_and_lane_graph_directions() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        for ramp_entry in [true, false] {
            let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
            let first = [(1, -8), (1, 8)];
            let second = [(0, -8), (0, 8)];
            let changed = world.build_paired_highway(&first, &second).unwrap();
            tag_track(&mut world, &changed, 1).unwrap();
            let before = regional_roads(&world, 1);
            let ramp_path = if ramp_entry {
                [(5, -1), (2, -1), (2, 5)]
            } else {
                [(2, 0), (2, 6), (5, 6)]
            };
            world.set_regional_locked(true);
            world.lane_graph_in_area(-2, -6, 6, 7).unwrap();

            world
                .build_road_path(&ramp_path, "ramp", RoadHeightMode::Follow, 0.0)
                .unwrap();

            assert_eq!(regional_roads(&world, 1), before);
            let roads = all_roads(&world);
            let merges = compute_road_merges(&roads).unwrap();
            let group = merges
                .auxiliary_lanes
                .iter()
                .find(|group| {
                    group
                        .highway_pieces
                        .iter()
                        .any(|road| road.regional_id == 1)
                })
                .expect("regional highway and ramp form an auxiliary lane");
            assert!(group.length_tiles >= 3);

            let ramp_prefixes = group
                .ramp_pieces
                .iter()
                .map(crate::roads::lane_id_prefix)
                .collect::<BTreeSet<_>>();
            let highway_prefixes = group
                .highway_pieces
                .iter()
                .map(crate::roads::lane_id_prefix)
                .collect::<BTreeSet<_>>();
            let graph = world.lane_graph_in_area(-2, -6, 6, 7).unwrap();
            let lane_changes = graph
                .connections
                .iter()
                .filter(|connection| {
                    connection.kind == crate::roads::GraphConnectionKind::LaneChange
                })
                .filter_map(|connection| {
                    let ramp_to_highway = ramp_prefixes
                        .iter()
                        .any(|prefix| connection.from_lane.starts_with(prefix))
                        && highway_prefixes
                            .iter()
                            .any(|prefix| connection.to_lane.starts_with(prefix));
                    let highway_to_ramp = highway_prefixes
                        .iter()
                        .any(|prefix| connection.from_lane.starts_with(prefix))
                        && ramp_prefixes
                            .iter()
                            .any(|prefix| connection.to_lane.starts_with(prefix));
                    (ramp_to_highway || highway_to_ramp)
                        .then_some((ramp_to_highway, highway_to_ramp))
                })
                .collect::<BTreeSet<_>>();
            assert!(
                lane_changes.contains(&(ramp_entry, !ramp_entry)),
                "regional lane change does not match ramp direction: {ramp_entry} {lane_changes:?}"
            );
            assert!(
                !lane_changes.contains(&(!ramp_entry, ramp_entry)),
                "regional lane change allows the wrong direction: {ramp_entry} {lane_changes:?}"
            );
        }
    }

    fn assert_bidirectional_gate_connectivity(roads: &[PlacedRoad], gates: &[RegionalGate]) {
        assert_eq!(gates.len(), 2);
        let graph = crate::roads::build_lane_graph(roads).unwrap();
        for (start, end) in [(&gates[0], &gates[1]), (&gates[1], &gates[0])] {
            let start_prefixes = start.roads.iter().map(lane_id_prefix).collect::<Vec<_>>();
            let end_prefixes = end.roads.iter().map(lane_id_prefix).collect::<Vec<_>>();
            let mut queue = graph
                .lanes
                .iter()
                .filter(|lane| {
                    start_prefixes
                        .iter()
                        .any(|prefix| lane.id.starts_with(prefix))
                })
                .map(|lane| lane.id.as_str())
                .collect::<VecDeque<_>>();
            let mut visited = HashSet::new();
            let mut reached = false;
            while let Some(lane) = queue.pop_front() {
                if !visited.insert(lane) {
                    continue;
                }
                if end_prefixes.iter().any(|prefix| lane.starts_with(prefix)) {
                    reached = true;
                    break;
                }
                queue.extend(
                    graph
                        .connections
                        .iter()
                        .filter(|connection| connection.from_lane == lane)
                        .map(|connection| connection.to_lane.as_str()),
                );
            }
            assert!(
                reached,
                "no lane path from gate {} to {}",
                start.number, end.number
            );
        }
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

    struct RaisedSource(FlatSource, i16);

    impl ChunkSource for RaisedSource {
        fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
            let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            chunk.heights.fill(self.1);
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

    fn ridge_corner_height(z: i32) -> i16 {
        let distance = ((z - 24).abs() - 4).max(0);
        i16::try_from((12 - distance / 2).max(0)).unwrap()
    }

    struct RidgeSource(FlatSource);

    impl ChunkSource for RidgeSource {
        fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
            let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for z in 0..CHUNK_SIDE {
                for x in 0..CHUNK_SIDE {
                    let tile_z = cz * CHUNK_SIDE as i32 + z as i32;
                    let corner = (z * CHUNK_SIDE + x) * 4;
                    chunk.heights[corner..corner + 4].copy_from_slice(&[
                        ridge_corner_height(tile_z),
                        ridge_corner_height(tile_z),
                        ridge_corner_height(tile_z + 1),
                        ridge_corner_height(tile_z + 1),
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
    fn generated_highway_moves_gates_away_from_a_high_ridge() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let make_world =
            || ChunkWorld::new(bounds, RidgeSource(FlatSource::new().unwrap())).unwrap();
        let mut world = make_world();
        let mut original = make_world();
        generate(&mut world, 42, 1, bounds, 0).unwrap();
        let roads = regional_roads(&world, 1);
        assert!(!roads.is_empty());
        let mut terrain = TerrainCache::new();
        for road in &roads {
            let sample = terrain.tile(&mut original, road.x, road.z).unwrap();
            assert!(
                sample.max_height <= map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS,
                "road at ({}, {}) crosses the ridge at height {}",
                road.x,
                road.z,
                sample.max_height
            );
        }
    }

    #[test]
    fn paired_highway_tracks_can_follow_a_cardinal_detour() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let first = [(-64, 20), (-20, 20), (-20, 36), (63, 36)];
        let second = [(-64, 21), (-21, 21), (-21, 37), (63, 37)];
        assert!(try_build_track_pair(&mut world, &first, &second, 1, false, false).unwrap());
        let roads = regional_roads(&world, 1);
        assert_eq!(
            roads
                .iter()
                .filter(|road| road.id.ends_with("/turn_90"))
                .count(),
            4
        );
        assert!(roads.iter().all(|road| {
            !road.id.ends_with("/t")
                && !road.id.ends_with("/x")
                && !road.id.contains("/diag_t")
                && !road.id.contains("/side_join")
        }));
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
        assert_eq!(
            terrain
                .tile(&mut world, HILL_CENTER.0, HILL_CENTER.1)
                .unwrap()
                .height,
            HILL_TOP_STEPS
        );
        generate(&mut world, 42, 1, bounds, 0).unwrap();
        let roads = regional_roads(&world, 1);
        assert!(!roads.is_empty());
        for road in &roads {
            assert_eq!(
                terrain.tile(&mut world, road.x, road.z).unwrap().max_height,
                0,
                "highway piece {road:?} is on the hill"
            );
        }
    }

    #[test]
    fn turn_preference_keeps_lowland_routes_when_terrain_differs_too_much() {
        let candidate = |terrain_cost, multiple_turns| RouteCandidate {
            first: Vec::new(),
            second: Vec::new(),
            terrain_cost,
            terrain_tiles: 1,
            multiple_turns,
            cost: 0,
        };
        let allowance = map_generator::REGIONAL_HIGHWAYS_ELEVATION_COST as u64;
        let mut comparable = vec![candidate(0, false), candidate(allowance, true)];
        sort_route_candidates(&mut comparable);
        assert!(comparable[0].multiple_turns);

        let mut higher = vec![candidate(0, false), candidate(allowance + 1, true)];
        sort_route_candidates(&mut higher);
        assert!(!higher[0].multiple_turns);
    }

    #[test]
    fn generated_highway_on_flat_land_has_multiple_turns() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        generate(&mut world, 42, 1, bounds, 0).unwrap();
        let roads = regional_roads(&world, 1);
        for reversed in [false, true] {
            let turns = roads
                .iter()
                .filter(|road| {
                    (road.flags & format_constants::ROAD_ONEWAY_REVERSED_FLAG as u8 != 0)
                        == reversed
                        && (road.id.ends_with("/turn_90")
                            || road.id.ends_with("/diag_in")
                            || road.id.ends_with("/diag_out"))
                })
                .count();
            assert!(
                turns >= 2,
                "expected multiple turns on track reversed={reversed}, found {turns}"
            );
        }
        let gates = world.regional_gates(42).unwrap();
        assert_bidirectional_gate_connectivity(&roads, &gates);
    }

    #[test]
    fn generated_highways_avoid_large_elevations_on_mountain_maps() {
        let playable_bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let bounds = playable_bounds.with_fog_ring().unwrap();
        let mut failures = Vec::new();
        for seed in [4, 8, 12, 22, 29] {
            let source = GeneratedSource::new(seed, bounds, "mountains", 0).unwrap();
            let mut original = ChunkWorld::new(
                bounds,
                GeneratedSource::new(seed, bounds, "mountains", 0).unwrap(),
            )
            .unwrap();
            let mut world = ChunkWorld::new(bounds, source).unwrap();
            generate(&mut world, seed, 1, playable_bounds, 0).unwrap();
            let mut terrain = TerrainCache::new();
            let roads = regional_roads(&world, 1);
            if [12, 22].contains(&seed) {
                let turns = roads
                    .iter()
                    .filter(|road| {
                        road.flags & format_constants::ROAD_ONEWAY_REVERSED_FLAG as u8 == 0
                            && (road.id.ends_with("/turn_90")
                                || road.id.ends_with("/diag_in")
                                || road.id.ends_with("/diag_out"))
                    })
                    .count();
                assert!(turns >= 2, "mountain seed {seed} should have several turns");
            }
            let highest = roads
                .iter()
                .map(|road| {
                    terrain
                        .tile(&mut original, road.x, road.z)
                        .unwrap()
                        .max_height
                })
                .max()
                .unwrap();
            if highest > map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS {
                failures.push((seed, highest));
            }
        }
        assert!(failures.is_empty(), "high mountain roads: {failures:?}");
    }

    #[test]
    fn medium_mountain_map_keeps_both_tracks_below_the_elevation_limit() {
        let playable = WorldBounds {
            min_x: -128,
            min_z: -128,
            max_x: 127,
            max_z: 127,
        };
        let bounds = playable.with_fog_ring().unwrap();
        let source = GeneratedSource::new(42, bounds, "mountains", 0).unwrap();
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        generate(&mut world, 42, 1, playable, 0).unwrap();
        let roads = regional_roads(&world, 1);
        assert!(!roads.is_empty());
        let mut terrain = TerrainCache::new();
        for road in &roads {
            assert!(
                terrain.tile(&mut world, road.x, road.z).unwrap().max_height
                    <= map_generator::REGIONAL_HIGHWAYS_MAX_ELEVATION_ABOVE_SEA_STEPS,
                "highway crosses high terrain at ({}, {})",
                road.x,
                road.z
            );
        }
        assert_bidirectional_gate_connectivity(&roads, &world.regional_gates(42).unwrap());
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
        generate(&mut first, 42, 1, bounds, 0).unwrap();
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
        generate(&mut second, 42, 1, bounds, 0).unwrap();
        assert_eq!(generated, second.modified_chunks());
        assert_eq!(
            first.regional_gates(42).unwrap(),
            second.regional_gates(42).unwrap()
        );
    }

    #[test]
    fn two_generated_highways_remain_separate() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        generate(&mut world, 42, 2, bounds, 0).unwrap();
        let first = regional_roads(&world, 1);
        let second = regional_roads(&world, 2);
        assert!(!first.is_empty() && !second.is_empty());
        let first_tiles = first
            .iter()
            .map(|road| (road.x, road.z))
            .collect::<BTreeSet<_>>();
        assert!(
            second
                .iter()
                .all(|road| !first_tiles.contains(&(road.x, road.z))),
            "generated highways overlap"
        );
        let gates = world.regional_gates(42).unwrap();
        for id in [1, 2] {
            let highway_gates = gates
                .iter()
                .filter(|gate| gate.regional_id == id)
                .cloned()
                .collect::<Vec<_>>();
            let roads = if id == 1 { &first } else { &second };
            assert_bidirectional_gate_connectivity(roads, &highway_gates);
        }
        let junctions = first
            .iter()
            .chain(&second)
            .filter(|road| {
                road.id.ends_with("/t")
                    || road.id.ends_with("/x")
                    || road.id.contains("/diag_t")
                    || road.id.contains("/side_join")
            })
            .collect::<Vec<_>>();
        assert!(junctions.is_empty(), "unexpected junctions: {junctions:?}");
        let all_roads = first.into_iter().chain(second).collect::<Vec<_>>();
        let graph = crate::roads::build_lane_graph(&all_roads).unwrap();
        assert!(graph.connections.iter().all(|connection| {
            lane_regional_id(&connection.from_lane).unwrap()
                == lane_regional_id(&connection.to_lane).unwrap()
        }));
    }

    #[test]
    #[ignore = "large-map integration test; run explicitly"]
    fn maximum_size_generated_map_has_two_connected_highways() {
        let playable = WorldBounds {
            min_x: -512,
            min_z: -512,
            max_x: 511,
            max_z: 511,
        };
        let bounds = playable.with_fog_ring().unwrap();
        let source = GeneratedSource::new(42, bounds, "plain", 0).unwrap();
        assert_eq!(source.regional_highway_count(playable), 2);
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        generate(&mut world, 42, 2, playable, 0).unwrap();
        let gates = world.regional_gates(42).unwrap();
        for id in [1, 2] {
            let roads = regional_roads(&world, id);
            assert!(!roads.is_empty(), "missing highway {id}");
            let highway_gates = gates
                .iter()
                .filter(|gate| gate.regional_id == id)
                .cloned()
                .collect::<Vec<_>>();
            assert_bidirectional_gate_connectivity(&roads, &highway_gates);
        }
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
        generate(&mut world, 42, 1, bounds, 0).unwrap();
        let roads = regional_roads(&world, 1);
        assert!(!roads.is_empty());
        assert!(roads.iter().all(|road| {
            !road.id.contains("/diag")
                && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 == 0
        }));
    }

    #[test]
    fn diagonal_fallback_can_use_dry_lowland() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let mut terrain = TerrainCache::new();
        let route =
            flat_diagonal_gate_route(&mut world, &mut terrain, bounds, bounds, 0, &HashSet::new())
                .unwrap()
                .expect("a dry, flat route should be usable");
        assert!(route.multiple_turns);
    }

    #[test]
    fn diagonal_fallback_continues_after_a_high_route() {
        struct FirstRouteHill(FlatSource);

        impl ChunkSource for FirstRouteHill {
            fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
                let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                    .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                let height = |x: i32, z: i32| {
                    let distance = (x + 30).abs().max((z - 22).abs());
                    i16::try_from((9 - distance).max(0)).unwrap()
                };
                for z in 0..CHUNK_SIDE {
                    for x in 0..CHUNK_SIDE {
                        let tile_x = cx * CHUNK_SIDE as i32 + x as i32;
                        let tile_z = cz * CHUNK_SIDE as i32 + z as i32;
                        let corner = (z * CHUNK_SIDE + x) * 4;
                        chunk.heights[corner..corner + 4].copy_from_slice(&[
                            height(tile_x, tile_z),
                            height(tile_x + 1, tile_z),
                            height(tile_x + 1, tile_z + 1),
                            height(tile_x, tile_z + 1),
                        ]);
                    }
                }
                encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))
            }

            fn roads_use_builtin_catalog(&self) -> bool {
                true
            }
        }

        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world =
            ChunkWorld::new(bounds, FirstRouteHill(FlatSource::new().unwrap())).unwrap();
        let mut terrain = TerrainCache::new();
        let first = vec![(-64, 22), (18, 22), (22, 18), (22, -64)];
        let second = vec![(-64, 23), (18, 23), (23, 18), (23, -64)];
        let occupied = HashSet::new();
        assert!(diagonal_pair_is_flat(&mut world, &mut terrain, &first, &second).unwrap());
        assert!(assess_route(
            &mut world,
            &mut terrain,
            (first, second),
            bounds,
            0,
            0,
            &occupied,
        )
        .unwrap()
        .is_none());
        assert!(
            flat_diagonal_gate_route(&mut world, &mut terrain, bounds, bounds, 0, &occupied,)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn straight_fallback_terrain_ranking_matches_road_preview() {
        struct RiverSource(FlatSource);

        impl ChunkSource for RiverSource {
            fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
                let mut chunk = decode_chunk(&self.0.load(cx, cz)?)
                    .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                if cx == 0 {
                    for z in 0..CHUNK_SIDE {
                        let tile = z * CHUNK_SIDE;
                        chunk.water_mask[tile / 8] |= 1 << (tile % 8);
                    }
                }
                encode_chunk(&chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))
            }

            fn roads_use_builtin_catalog(&self) -> bool {
                true
            }
        }

        fn check<S: ChunkSource>(source: S) {
            let bounds = WorldBounds {
                min_x: -64,
                min_z: -64,
                max_x: 63,
                max_z: 63,
            };
            let mut world = ChunkWorld::new(bounds, source).unwrap();
            let first = vec![(-64, 20), (63, 20)];
            let second = vec![(-64, 21), (63, 21)];
            let mut terrain = TerrainCache::new();
            let occupied = HashSet::new();
            let ranked = assess_straight_route_terrain(
                &mut world,
                &mut terrain,
                (first.clone(), second.clone()),
                0,
                &occupied,
            )
            .unwrap()
            .unwrap();
            let preview = assess_route(
                &mut world,
                &mut terrain,
                (first, second),
                bounds,
                0,
                0,
                &occupied,
            )
            .unwrap()
            .unwrap();
            assert_eq!(ranked.terrain_cost, preview.terrain_cost);
            assert_eq!(ranked.terrain_tiles, preview.terrain_tiles);
        }

        check(FlatSource::new().unwrap());
        check(RaisedSource(FlatSource::new().unwrap(), 4));
        check(RiverSource(FlatSource::new().unwrap()));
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
            generate(&mut world, 42, 1, bounds, 0),
            Err(WorldError::InvalidEdit(message))
                if message == "no buildable regional highway route found"
        ));
        assert!(world.modified_chunks().is_empty());
    }

    #[test]
    fn elevation_limit_is_relative_to_sea_level_and_failure_leaves_no_roads() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let make_world =
            || ChunkWorld::new(bounds, RaisedSource(FlatSource::new().unwrap(), 12)).unwrap();
        let mut allowed = make_world();
        generate(&mut allowed, 42, 1, bounds, 4).unwrap();
        assert!(!regional_roads(&allowed, 1).is_empty());

        let mut too_high = make_world();
        assert!(matches!(
            generate(&mut too_high, 42, 1, bounds, 3),
            Err(WorldError::InvalidEdit(message))
                if message == "no buildable regional highway route found"
        ));
        assert!(too_high.modified_chunks().is_empty());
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
        assert!(pair_has_usable_gate_tiles(&mut world, &mut terrain, &first, &second, 0).unwrap());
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
                generate(&mut world, seed, 1, playable_bounds, 0)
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
                assert_bidirectional_gate_connectivity(&roads, &gates);
                assert!(
                    roads.iter().all(|road| {
                        !road.id.ends_with("/t")
                            && !road.id.ends_with("/x")
                            && !road.id.contains("/diag_t")
                            && !road.id.contains("/side_join")
                    }),
                    "{preset}, seed {seed}: unexpected junction in generated highway"
                );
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
