use std::collections::{BTreeSet, VecDeque};

use super::*;
use crate::road_catalog::{RoadCurveSegment, RoadLaneDirection};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RoadSeamType {
    LaneDivider,
    AuxLane,
    MedianBarrier,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadMergeSeam {
    pub first: PlacedRoad,
    pub second: PlacedRoad,
    pub seam_type: RoadSeamType,
    pub normal: (i8, i8),
    pub aux_start: bool,
    pub aux_end: bool,
    pub gore: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AuxiliaryLaneGroup {
    pub ramp_pieces: Vec<PlacedRoad>,
    pub highway_pieces: Vec<PlacedRoad>,
    pub seam_indices: Vec<usize>,
    pub length_tiles: usize,
    pub short: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParallelRoadGroup {
    pub members: Vec<PlacedRoad>,
    pub seam_indices: Vec<usize>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RoadMergeMap {
    pub seams: Vec<RoadMergeSeam>,
    pub parallel_groups: Vec<ParallelRoadGroup>,
    pub auxiliary_lanes: Vec<AuxiliaryLaneGroup>,
    pub invalid_left_ramps: Vec<PlacedRoad>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Direction {
    x: i8,
    z: i8,
}

impl Direction {
    fn right(self) -> Self {
        Self {
            x: self.z,
            z: -self.x,
        }
    }

    fn length(self) -> f64 {
        (f64::from(self.x * self.x + self.z * self.z)).sqrt()
    }
}

#[derive(Clone, Debug)]
struct MergeGeometry {
    direction: Direction,
    center: (f64, f64),
    width_pixels: f64,
    heights: [i32; 2],
}

fn sign(value: f64) -> i8 {
    if value > 0.0 {
        1
    } else if value < 0.0 {
        -1
    } else {
        0
    }
}

fn merge_geometry(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Option<MergeGeometry>, WorldError> {
    let shape = definition(index, road)?;
    if !matches!(
        shape.shape.as_str(),
        "straight" | "slope" | "diag" | "diag_in"
    ) {
        return Ok(None);
    }
    let profile = road_profile(&shape.profile).ok_or_else(|| {
        WorldError::InvalidEdit(format!("unknown road profile {}", shape.profile))
    })?;
    if !profile.mergeable && !profile.merge_target_highway {
        return Ok(None);
    }
    let height = road_height_range(index, road)?;
    if height.0 != height.1 && shape.shape != "slope" {
        return Ok(None);
    }

    let mut lane_centers = Vec::new();
    let mut direction = None;
    for lane in shape
        .lanes
        .iter()
        .filter(|lane| lane.lane_type == RoadLaneType::Drive)
    {
        let Some(segment) = lane.segments.first() else {
            continue;
        };
        let RoadCurveSegment::Line { start, end } = *segment;
        if direction.is_none() {
            let mut dx = sign(end.x - start.x);
            let mut dz = sign(start.z - end.z);
            if (lane.direction == RoadLaneDirection::Reverse) ^ (road.flags & ONEWAY_REVERSE != 0) {
                dx = -dx;
                dz = -dz;
            }
            if dx != 0 || dz != 0 {
                direction = Some(Direction { x: dx, z: dz });
            }
        }
        lane_centers.push(((start.x + end.x) / 2.0, (start.z + end.z) / 2.0));
    }
    let Some(direction) = direction else {
        return Ok(None);
    };
    if lane_centers.is_empty() {
        return Ok(None);
    }

    let center_x =
        lane_centers.iter().map(|point| point.0).sum::<f64>() / lane_centers.len() as f64;
    let center_z =
        lane_centers.iter().map(|point| point.1).sum::<f64>() / lane_centers.len() as f64;
    let tile_pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
    let width_pixels = f64::from(profile.width_pixels) / direction.length();
    let center = (
        f64::from(road.x) * tile_pixels + center_x,
        (f64::from(road.z) + 1.0) * tile_pixels - center_z,
    );
    let heights = if shape.shape == "slope" {
        let sides = if direction.x == 0 {
            [RoadSide::South, RoadSide::North]
        } else {
            [RoadSide::West, RoadSide::East]
        };
        let mut heights = [0; 2];
        for (height, side) in heights.iter_mut().zip(sides) {
            let connector = shape
                .connectors
                .iter()
                .find(|connector| connector.side == side)
                .ok_or_else(|| {
                    WorldError::InvalidEdit(format!("slope {} has no end connector", road.id))
                })?;
            *height = i32::from(road.base_height) + connector.height_steps;
        }
        heights
    } else {
        [height.0; 2]
    };
    Ok(Some(MergeGeometry {
        direction,
        center,
        width_pixels,
        heights,
    }))
}

/// A ramp dead end beside a highway is the taper tile of the auxiliary lane, so it
/// merges as the straight it terminates.
pub(crate) fn ramp_dead_end_straight(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Option<PlacedRoad>, WorldError> {
    let shape = definition(index, road)?;
    if shape.shape != "dead_end" || shape.profile != "ramp" {
        return Ok(None);
    }
    let straight = PlacedRoad {
        id: "core:ramp/straight".into(),
        ..road.clone()
    };
    definition(index, &straight)?;
    Ok(Some(straight))
}

fn auxiliary_geometry(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Option<MergeGeometry>, WorldError> {
    if let Some(geometry) = merge_geometry(index, road)? {
        return Ok(Some(geometry));
    }
    match ramp_dead_end_straight(index, road)? {
        Some(straight) => merge_geometry(index, &straight),
        None => Ok(None),
    }
}

fn separation_side(first: &MergeGeometry, second: &MergeGeometry) -> Option<i8> {
    if first.direction != second.direction || first.heights != second.heights {
        return None;
    }
    let delta_x = second.center.0 - first.center.0;
    let delta_z = second.center.1 - first.center.1;
    let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
        * crate::constants::grid::PIXELS_PER_METER;
    let along = delta_x * f64::from(first.direction.x) + delta_z * f64::from(first.direction.z);
    if along.abs() > tolerance {
        return None;
    }
    let right = first.direction.right();
    let across = delta_x * f64::from(right.x) + delta_z * f64::from(right.z);
    let distance = across.abs() / first.direction.length();
    let expected = (first.width_pixels + second.width_pixels) / 2.0;
    if (distance - expected).abs() > tolerance {
        return None;
    }
    Some(sign(across))
}

fn opposing_separation_side(first: &MergeGeometry, second: &MergeGeometry) -> Option<i8> {
    if first.heights != second.heights
        || first.direction.x != -second.direction.x
        || first.direction.z != -second.direction.z
    {
        return None;
    }
    let delta_x = second.center.0 - first.center.0;
    let delta_z = second.center.1 - first.center.1;
    let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
        * crate::constants::grid::PIXELS_PER_METER;
    let along = delta_x * f64::from(first.direction.x) + delta_z * f64::from(first.direction.z);
    if along.abs() > tolerance {
        return None;
    }
    let right = first.direction.right();
    let across = delta_x * f64::from(right.x) + delta_z * f64::from(right.z);
    let distance = across.abs() / first.direction.length();
    let expected = (first.width_pixels + second.width_pixels) / 2.0;
    if (distance - expected).abs() > tolerance {
        return None;
    }
    Some(sign(across))
}

fn seam_normal(direction: Direction, side: i8) -> (i8, i8) {
    let right = direction.right();
    (right.x * side, right.z * side)
}

fn same_height_and_direction(
    first: &Option<MergeGeometry>,
    second: &Option<MergeGeometry>,
) -> bool {
    matches!((first, second), (Some(a), Some(b)) if a.direction == b.direction && a.heights == b.heights)
}

fn are_connected(first: &PlacedRoad, second: &PlacedRoad) -> Result<bool, WorldError> {
    roads_connected(first, second)
}

fn build_parallel_groups(seams: &[RoadMergeSeam]) -> Vec<ParallelRoadGroup> {
    let candidates = seams
        .iter()
        .enumerate()
        .filter_map(|(index, seam)| (seam.seam_type == RoadSeamType::LaneDivider).then_some(index))
        .collect::<Vec<_>>();
    let mut by_road: BTreeMap<PlacedRoad, Vec<usize>> = BTreeMap::new();
    for &index in &candidates {
        by_road
            .entry(seams[index].first.clone())
            .or_default()
            .push(index);
        by_road
            .entry(seams[index].second.clone())
            .or_default()
            .push(index);
    }
    let mut adjacent = vec![Vec::new(); seams.len()];
    for indices in by_road.values() {
        for (offset, &first_index) in indices.iter().enumerate() {
            for &second_index in &indices[offset + 1..] {
                adjacent[first_index].push(second_index);
                adjacent[second_index].push(first_index);
            }
        }
    }

    let mut visited = BTreeSet::new();
    let mut groups = Vec::new();
    for &start in &candidates {
        if !visited.insert(start) {
            continue;
        }
        let mut queue = VecDeque::from([start]);
        let mut seam_indices = Vec::new();
        while let Some(index) = queue.pop_front() {
            seam_indices.push(index);
            for &next in &adjacent[index] {
                if visited.insert(next) {
                    queue.push_back(next);
                }
            }
        }
        seam_indices.sort_unstable();
        let members = seam_indices
            .iter()
            .flat_map(|&index| [&seams[index].first, &seams[index].second])
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        groups.push(ParallelRoadGroup {
            members,
            seam_indices,
        });
    }
    groups
}

fn build_auxiliary_groups(
    seams: &mut [RoadMergeSeam],
    roads: &[PlacedRoad],
) -> Result<Vec<AuxiliaryLaneGroup>, WorldError> {
    let mut roads_by_tile = BTreeMap::<(i32, i32), Vec<&PlacedRoad>>::new();
    for road in roads {
        roads_by_tile
            .entry((road.x, road.z))
            .or_default()
            .push(road);
    }
    let candidates = seams
        .iter()
        .enumerate()
        .filter_map(|(index, seam)| (seam.seam_type == RoadSeamType::AuxLane).then_some(index))
        .collect::<Vec<_>>();
    let mut by_ramp_tile: BTreeMap<(i32, i32), Vec<usize>> = BTreeMap::new();
    for &index in &candidates {
        let ramp = &seams[index].second;
        by_ramp_tile
            .entry((ramp.x, ramp.z))
            .or_default()
            .push(index);
    }
    let mut candidate_pairs = BTreeSet::new();
    for &first_index in &candidates {
        let ramp = &seams[first_index].second;
        let radius = crate::constants::roads::ROAD_MERGE_RECALC_RADIUS_TILES;
        for dx in -radius..=radius {
            for dz in -radius..=radius {
                let (Some(x), Some(z)) = (ramp.x.checked_add(dx), ramp.z.checked_add(dz)) else {
                    continue;
                };
                if let Some(neighbors) = by_ramp_tile.get(&(x, z)) {
                    candidate_pairs.extend(
                        neighbors
                            .iter()
                            .filter(|&&second_index| second_index > first_index)
                            .map(|&second_index| (first_index, second_index)),
                    );
                }
            }
        }
    }
    let mut adjacent = vec![Vec::new(); seams.len()];
    for (first_index, second_index) in candidate_pairs {
        let first = &seams[first_index];
        let second = &seams[second_index];
        if are_connected(&first.first, &second.first)?
            && are_connected(&first.second, &second.second)?
        {
            adjacent[first_index].push(second_index);
            adjacent[second_index].push(first_index);
        }
    }

    let mut visited = BTreeSet::new();
    let mut groups = Vec::new();
    for &start in &candidates {
        if !visited.insert(start) {
            continue;
        }
        let mut queue = VecDeque::from([start]);
        let mut seam_indices = Vec::new();
        while let Some(index) = queue.pop_front() {
            seam_indices.push(index);
            for &next in &adjacent[index] {
                if visited.insert(next) {
                    queue.push_back(next);
                }
            }
        }
        seam_indices.sort_unstable();
        let ramp_pieces = seam_indices
            .iter()
            .map(|&index| seams[index].second.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let highway_pieces = seam_indices
            .iter()
            .map(|&index| seams[index].first.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let index = catalog()?;
        let mut progress = seam_indices
            .iter()
            .map(|&seam_index| {
                let road = &seams[seam_index].second;
                let geometry = auxiliary_geometry(index, road)?.ok_or_else(|| {
                    WorldError::InvalidEdit(format!(
                        "road {} cannot form an auxiliary lane",
                        road.id
                    ))
                })?;
                let value = geometry.center.0 * f64::from(geometry.direction.x)
                    + geometry.center.1 * f64::from(geometry.direction.z);
                Ok((value, seam_index))
            })
            .collect::<Result<Vec<_>, WorldError>>()?;
        progress.sort_by(|first, second| {
            first
                .0
                .total_cmp(&second.0)
                .then_with(|| first.1.cmp(&second.1))
        });
        for (start, boundary) in [(true, progress.first()), (false, progress.last())] {
            let Some((_, seam_index)) = boundary else {
                continue;
            };
            let ramp = &seams[*seam_index].second;
            let geometry = auxiliary_geometry(index, ramp)?.ok_or_else(|| {
                WorldError::InvalidEdit(format!("road {} cannot form an auxiliary lane", ramp.id))
            })?;
            let shape = definition(index, ramp)?;
            let mut gore = false;
            let radius = crate::constants::roads::ROAD_MERGE_RECALC_RADIUS_TILES;
            for dx in -radius..=radius {
                for dz in -radius..=radius {
                    let (Some(x), Some(z)) = (ramp.x.checked_add(dx), ramp.z.checked_add(dz))
                    else {
                        continue;
                    };
                    for other in roads_by_tile.get(&(x, z)).into_iter().flatten() {
                        if ramp_pieces.contains(other) {
                            continue;
                        }
                        let other_shape = definition(index, other)?;
                        if other_shape.shape == "dead_end" {
                            continue;
                        }
                        for connector in &shape.connectors {
                            let point = connector_position(ramp, shape, connector);
                            let progress = (point.0 - geometry.center.0)
                                * f64::from(geometry.direction.x)
                                + (point.1 - geometry.center.1) * f64::from(geometry.direction.z);
                            if (start && progress >= 0.0) || (!start && progress <= 0.0) {
                                continue;
                            }
                            gore |= other_shape.connectors.iter().any(|other_connector| {
                                connectors_match(
                                    ramp,
                                    shape,
                                    connector,
                                    other,
                                    other_shape,
                                    other_connector,
                                )
                            });
                        }
                    }
                }
            }
            if start {
                seams[*seam_index].aux_start = true;
            } else {
                seams[*seam_index].aux_end = true;
            }
            seams[*seam_index].gore |= gore;
        }
        let length_tiles = ramp_pieces.len();
        groups.push(AuxiliaryLaneGroup {
            ramp_pieces,
            highway_pieces,
            seam_indices,
            length_tiles,
            short: length_tiles < crate::constants::roads::AUX_LANE_WARN_TILES as usize,
        });
    }
    Ok(groups)
}

// A road joining a highway from its outer side leaves the median untouched, so the
// barrier is laid along the equivalent straight carriageway.
fn barrier_placement(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Option<PlacedRoad>, WorldError> {
    let shape = definition(index, road)?;
    if shape.shape != "side_join"
        || shape.profile != "highway"
        || footprint_tiles(index, road)?.len() != 1
    {
        return Ok(None);
    }
    let vertical = planner::intersection_has_axis(shape, "highway", true);
    if vertical == planner::intersection_has_axis(shape, "highway", false) {
        return Ok(None);
    }
    let Some(flow) = planner::one_way_flow_axis(road, shape, "highway", vertical) else {
        return Ok(None);
    };
    for rotation in 0..4u8 {
        for flags in [road.flags & !ONEWAY_REVERSE, road.flags | ONEWAY_REVERSE] {
            let candidate = PlacedRoad {
                id: "core:highway/straight".into(),
                rot_mirror: rotation,
                flags,
                ..road.clone()
            };
            let Ok(straight) = definition(index, &candidate) else {
                continue;
            };
            if planner::straight_axis(straight) == Some(vertical)
                && planner::one_way_flow_axis(&candidate, straight, "highway", vertical)
                    == Some(flow)
            {
                return Ok(Some(candidate));
            }
        }
    }
    Ok(None)
}

pub fn compute_road_merges(roads: &[PlacedRoad]) -> Result<RoadMergeMap, WorldError> {
    let index = catalog()?;
    let roads = roads.iter().cloned().collect::<BTreeSet<_>>();
    let geometries = roads
        .iter()
        .map(|road| merge_geometry(index, road))
        .collect::<Result<Vec<_>, _>>()?;
    let auxiliary_geometries = roads
        .iter()
        .zip(&geometries)
        .map(|(road, geometry)| match geometry {
            Some(geometry) => Ok(Some(geometry.clone())),
            None => auxiliary_geometry(index, road),
        })
        .collect::<Result<Vec<_>, WorldError>>()?;
    let roads = roads.into_iter().collect::<Vec<_>>();
    let barrier_roads = roads
        .iter()
        .map(|road| barrier_placement(index, road))
        .collect::<Result<Vec<_>, _>>()?;
    let barrier_geometries = barrier_roads
        .iter()
        .map(|road| {
            road.as_ref()
                .map_or(Ok(None), |road| merge_geometry(index, road))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut by_tile: BTreeMap<(i32, i32), Vec<usize>> = BTreeMap::new();
    for (road_index, road) in roads.iter().enumerate() {
        by_tile
            .entry((road.x, road.z))
            .or_default()
            .push(road_index);
    }
    let mut candidate_pairs = BTreeSet::new();
    for (first_index, road) in roads.iter().enumerate() {
        let radius = crate::constants::roads::ROAD_MERGE_RECALC_RADIUS_TILES;
        for dx in -radius..=radius {
            for dz in -radius..=radius {
                let (Some(x), Some(z)) = (road.x.checked_add(dx), road.z.checked_add(dz)) else {
                    continue;
                };
                if let Some(neighbors) = by_tile.get(&(x, z)) {
                    candidate_pairs.extend(
                        neighbors
                            .iter()
                            .filter(|&&second_index| second_index > first_index)
                            .map(|&second_index| (first_index, second_index)),
                    );
                }
            }
        }
    }
    let mut seams = Vec::new();
    let mut invalid_left_ramps = BTreeSet::new();

    for (first_index, second_index) in candidate_pairs {
        let first = &roads[first_index];
        let first_shape = definition(index, first)?;
        let first_profile = road_profile(&first_shape.profile).ok_or_else(|| {
            WorldError::InvalidEdit(format!("unknown road profile {}", first_shape.profile))
        })?;
        let second = &roads[second_index];
        let second_shape = definition(index, second)?;
        let second_profile = road_profile(&second_shape.profile).ok_or_else(|| {
            WorldError::InvalidEdit(format!("unknown road profile {}", second_shape.profile))
        })?;
        if first_profile.id == "highway"
            && second_profile.id == "highway"
            && (first.flags & crate::constants::roads::BRIDGE_FLAG as u8)
                == (second.flags & crate::constants::roads::BRIDGE_FLAG as u8)
            && !(matches!(first_shape.shape.as_str(), "diag" | "diag_in")
                && matches!(second_shape.shape.as_str(), "diag" | "diag_in")
                && (first.x != second.x || first.z != second.z))
        {
            let first_barrier = geometries[first_index]
                .as_ref()
                .or(barrier_geometries[first_index].as_ref());
            let second_barrier = geometries[second_index]
                .as_ref()
                .or(barrier_geometries[second_index].as_ref());
            if let (Some(first_geometry), Some(second_geometry)) = (first_barrier, second_barrier) {
                if let Some(side) = opposing_separation_side(first_geometry, second_geometry) {
                    seams.push(RoadMergeSeam {
                        first: barrier_roads[first_index]
                            .clone()
                            .unwrap_or_else(|| first.clone()),
                        second: barrier_roads[second_index]
                            .clone()
                            .unwrap_or_else(|| second.clone()),
                        seam_type: RoadSeamType::MedianBarrier,
                        normal: seam_normal(first_geometry.direction, side),
                        aux_start: false,
                        aux_end: false,
                        gore: false,
                    });
                    continue;
                }
            }
        }
        if first_profile.id == second_profile.id && first_profile.mergeable {
            if !same_height_and_direction(&geometries[first_index], &geometries[second_index]) {
                continue;
            }
            let (Some(first_geometry), Some(second_geometry)) =
                (&geometries[first_index], &geometries[second_index])
            else {
                continue;
            };
            if let Some(side) = separation_side(first_geometry, second_geometry) {
                seams.push(RoadMergeSeam {
                    first: first.clone(),
                    second: second.clone(),
                    seam_type: RoadSeamType::LaneDivider,
                    normal: seam_normal(first_geometry.direction, side),
                    aux_start: false,
                    aux_end: false,
                    gore: false,
                });
            }
            continue;
        }
        if !same_height_and_direction(
            &auxiliary_geometries[first_index],
            &auxiliary_geometries[second_index],
        ) {
            continue;
        }
        let (Some(first_geometry), Some(second_geometry)) = (
            &auxiliary_geometries[first_index],
            &auxiliary_geometries[second_index],
        ) else {
            continue;
        };

        let (highway, highway_geometry, ramp, ramp_geometry, ramp_profile) =
            if first_profile.id == "highway" && second_profile.merge_target_highway {
                (
                    first,
                    first_geometry,
                    second,
                    second_geometry,
                    second_profile,
                )
            } else if second_profile.id == "highway" && first_profile.merge_target_highway {
                (
                    second,
                    second_geometry,
                    first,
                    first_geometry,
                    first_profile,
                )
            } else {
                continue;
            };
        if ramp_profile.id != "ramp" {
            continue;
        }
        let Some(side) = separation_side(highway_geometry, ramp_geometry) else {
            continue;
        };
        match side {
            1 => seams.push(RoadMergeSeam {
                first: highway.clone(),
                second: ramp.clone(),
                seam_type: RoadSeamType::AuxLane,
                normal: seam_normal(highway_geometry.direction, side),
                aux_start: false,
                aux_end: false,
                gore: false,
            }),
            -1 => {
                if geometries[first_index].is_some() && geometries[second_index].is_some() {
                    invalid_left_ramps.insert(ramp.clone());
                }
            }
            _ => {}
        }
    }
    // A dead end joins the auxiliary lane only as the free end of a merged ramp.
    let mut merged_ramps = BTreeMap::<(i32, i32), Vec<PlacedRoad>>::new();
    let mut dead_end_seams = Vec::new();
    for (seam_index, seam) in seams.iter().enumerate() {
        if seam.seam_type != RoadSeamType::AuxLane {
            continue;
        }
        if ramp_dead_end_straight(index, &seam.second)?.is_some() {
            dead_end_seams.push(seam_index);
        } else {
            merged_ramps
                .entry((seam.second.x, seam.second.z))
                .or_default()
                .push(seam.second.clone());
        }
    }
    let mut detached = BTreeSet::new();
    for seam_index in dead_end_seams {
        let dead_end = &seams[seam_index].second;
        let mut attached = false;
        for (dx, dz) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
            let (Some(x), Some(z)) = (dead_end.x.checked_add(dx), dead_end.z.checked_add(dz))
            else {
                continue;
            };
            for ramp in merged_ramps.get(&(x, z)).into_iter().flatten() {
                attached |= are_connected(ramp, dead_end)?;
            }
        }
        if !attached {
            detached.insert(seam_index);
        }
    }
    let mut seam_index = 0;
    seams.retain(|_| {
        seam_index += 1;
        !detached.contains(&(seam_index - 1))
    });
    let auxiliary_lanes = build_auxiliary_groups(&mut seams, &roads)?;
    let parallel_groups = build_parallel_groups(&seams);
    Ok(RoadMergeMap {
        seams,
        parallel_groups,
        auxiliary_lanes,
        invalid_left_ramps: invalid_left_ramps.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn placed(id: &str, x: i32, z: i32, rotation: u8, flags: u8) -> PlacedRoad {
        PlacedRoad {
            id: id.into(),
            x,
            z,
            rot_mirror: rotation,
            base_height: 0,
            flags,
            regional_id: 0,
            overrides_index: 0xffff,
        }
    }

    #[test]
    fn same_direction_one_way_roads_merge_across_two_and_three_tiles() {
        for count in [2, 3] {
            let roads = (0..count)
                .map(|x| placed("core:highway/straight", x, 0, 0, 0))
                .collect::<Vec<_>>();
            let merges = compute_road_merges(&roads).unwrap();
            assert_eq!(merges.seams.len(), count as usize - 1);
            assert_eq!(merges.parallel_groups.len(), 1);
            assert_eq!(merges.parallel_groups[0].members.len(), count as usize);
            assert!(merges
                .seams
                .iter()
                .all(|seam| seam.seam_type == RoadSeamType::LaneDivider));
        }
    }

    #[test]
    fn parallel_merge_uses_the_right_side_for_each_cardinal_direction() {
        for (rotation, offset) in [(0, (1, 0)), (1, (0, -1)), (2, (-1, 0)), (3, (0, 1))] {
            let roads = [
                placed("core:highway/straight", 0, 0, rotation, 0),
                placed("core:highway/straight", offset.0, offset.1, rotation, 0),
            ];
            let merges = compute_road_merges(&roads).unwrap();
            assert_eq!(merges.seams.len(), 1, "rotation {rotation}");
            assert_eq!(merges.seams[0].seam_type, RoadSeamType::LaneDivider);
        }
    }

    #[test]
    fn opposing_highways_have_a_barrier_but_other_opposing_roads_do_not_merge() {
        let same_profile = [
            placed("core:highway/straight", 0, 0, 0, 0),
            placed("core:highway/straight", 1, 0, 0, ONEWAY_REVERSE),
        ];
        let highway_merges = compute_road_merges(&same_profile).unwrap();
        assert_eq!(highway_merges.seams.len(), 1);
        assert_eq!(
            highway_merges.seams[0].seam_type,
            RoadSeamType::MedianBarrier
        );
        for profile in ["street_oneway", "transit_oneway"] {
            let opposing_roads = [
                placed(&format!("core:{profile}/straight"), 0, 0, 0, 0),
                placed(&format!("core:{profile}/straight"), 1, 0, 0, ONEWAY_REVERSE),
            ];
            assert!(compute_road_merges(&opposing_roads)
                .unwrap()
                .seams
                .is_empty());
        }

        let different_profiles = [
            placed("core:highway/straight", 0, 0, 0, 0),
            placed("core:street_oneway/straight", 1, 0, 0, 0),
        ];
        assert!(compute_road_merges(&different_profiles)
            .unwrap()
            .seams
            .is_empty());
    }

    #[test]
    fn opposing_highways_get_barriers_across_directions_chunks_and_bridges() {
        for (rotation, offset) in [(0, (1, 0)), (1, (0, -1)), (2, (-1, 0)), (3, (0, 1))] {
            let first = placed("core:highway/straight", 0, 0, rotation, 0);
            let second = placed(
                "core:highway/straight",
                offset.0,
                offset.1,
                rotation,
                ONEWAY_REVERSE,
            );
            let merges = compute_road_merges(&[first, second]).unwrap();
            assert_eq!(merges.seams.len(), 1, "rotation {rotation}");
            assert_eq!(merges.seams[0].seam_type, RoadSeamType::MedianBarrier);
            assert!(merges.parallel_groups.is_empty());
        }

        let mut west = placed("core:highway/straight", 15, 0, 0, 0);
        west.flags |= crate::constants::roads::BRIDGE_FLAG as u8;
        west.regional_id = 1;
        let mut east = placed(
            "core:highway/straight",
            16,
            0,
            0,
            ONEWAY_REVERSE | crate::constants::roads::BRIDGE_FLAG as u8,
        );
        east.regional_id = 1;
        let bridges = compute_road_merges(&[west.clone(), east.clone()]).unwrap();
        assert_eq!(bridges.seams.len(), 1);
        assert_eq!(bridges.seams[0].seam_type, RoadSeamType::MedianBarrier);

        east.base_height += 1;
        assert!(compute_road_merges(&[west, east]).unwrap().seams.is_empty());
    }

    #[test]
    fn corners_break_parallel_merge_groups() {
        let roads = [
            placed("core:highway/straight", 0, 0, 0, 0),
            placed("core:highway/turn_90", 1, 0, 0, 0),
        ];
        assert!(compute_road_merges(&roads).unwrap().seams.is_empty());
    }

    #[test]
    fn highway_intersections_interrupt_median_barriers() {
        let roads = [
            placed("core:highway/straight", 0, 0, 0, 0),
            placed(
                "core:highway/side_join_highway_main_straight_00",
                1,
                0,
                0,
                ONEWAY_REVERSE,
            ),
        ];
        assert!(compute_road_merges(&roads).unwrap().seams.is_empty());

        let outer_join = [
            placed("core:highway/straight", 0, 0, 0, 0),
            placed("core:highway/side_join_street_00", 1, 0, 0, ONEWAY_REVERSE),
        ];
        let merges = compute_road_merges(&outer_join).unwrap();
        assert_eq!(merges.seams.len(), 1);
        assert_eq!(merges.seams[0].seam_type, RoadSeamType::MedianBarrier);
        assert_eq!(merges.seams[0].second.id, "core:highway/straight");
    }

    #[test]
    fn parallel_diagonal_halves_in_one_tile_merge() {
        let roads = [
            placed("core:highway/diag", 0, 0, 0, 0),
            placed("core:highway/diag", 0, 0, 2, ONEWAY_REVERSE),
        ];
        let merges = compute_road_merges(&roads).unwrap();
        assert_eq!(merges.seams.len(), 1);
        assert_eq!(merges.seams[0].seam_type, RoadSeamType::LaneDivider);
    }

    #[test]
    fn opposing_diagonal_highways_and_transitions_have_median_barriers() {
        for first_shape in ["diag", "diag_in"] {
            for second_shape in ["diag", "diag_in"] {
                for rotation in 0..8 {
                    let first = placed(&format!("core:highway/{first_shape}"), 15, 15, rotation, 0);
                    let second = placed(
                        &format!("core:highway/{second_shape}"),
                        15,
                        15,
                        (rotation & 4) | ((rotation + 2) % 4),
                        0,
                    );
                    let merges = compute_road_merges(&[first, second]).unwrap();
                    assert_eq!(
                        merges.seams.len(),
                        1,
                        "{first_shape}, {second_shape}, rotation {rotation}"
                    );
                    assert_eq!(merges.seams[0].seam_type, RoadSeamType::MedianBarrier);
                    assert!(merges.parallel_groups.is_empty());
                }
            }
        }
    }

    #[test]
    fn diagonal_highways_touching_only_at_a_corner_do_not_create_a_barrier() {
        let roads = [
            placed("core:highway/diag", 0, 0, 1, 0),
            placed("core:highway/diag_in", 1, 1, 3, 0),
        ];
        assert!(compute_road_merges(&roads).unwrap().seams.is_empty());
    }

    #[test]
    fn diagonal_ramp_merges_with_a_parallel_highway_half() {
        let roads = [
            placed("core:highway/diag", 0, 0, 0, 0),
            placed("core:ramp/diag", 0, 0, 2, ONEWAY_REVERSE),
        ];
        let merges = compute_road_merges(&roads).unwrap();
        assert_eq!(merges.seams.len(), 1);
        assert_eq!(merges.seams[0].seam_type, RoadSeamType::AuxLane);
    }

    #[test]
    fn ramp_merges_only_on_highways_right_and_reports_length() {
        for (length, expected_short) in [(2, true), (5, false)] {
            let mut roads = Vec::new();
            for z in 0..length {
                roads.push(placed("core:highway/straight", 0, z, 0, 0));
                roads.push(placed("core:ramp/straight", 1, z, 0, 0));
            }
            let merges = compute_road_merges(&roads).unwrap();
            assert_eq!(merges.auxiliary_lanes.len(), 1);
            let group = &merges.auxiliary_lanes[0];
            assert_eq!(group.length_tiles, length as usize);
            assert_eq!(group.short, expected_short);
            assert_eq!(group.seam_indices.len(), length as usize);
            assert_eq!(merges.seams.iter().filter(|seam| seam.aux_start).count(), 1);
            assert_eq!(merges.seams.iter().filter(|seam| seam.aux_end).count(), 1);
            assert!(merges.seams.iter().all(|seam| !seam.gore));
        }
    }

    #[test]
    fn ramp_on_left_is_reported_but_not_merged() {
        let roads = [
            placed("core:highway/straight", 0, 0, 0, 0),
            placed("core:ramp/straight", -1, 0, 0, 0),
        ];
        let merges = compute_road_merges(&roads).unwrap();
        assert!(merges.seams.is_empty());
        assert_eq!(merges.invalid_left_ramps.len(), 1);
        assert_eq!(merges.invalid_left_ramps[0].x, -1);
    }

    #[test]
    fn different_heights_do_not_merge() {
        let mut ramp = placed("core:ramp/straight", 1, 0, 0, 0);
        ramp.base_height = 1;
        let roads = [placed("core:highway/straight", 0, 0, 0, 0), ramp];
        let merges = compute_road_merges(&roads).unwrap();
        assert!(merges.seams.is_empty());
        assert!(merges.invalid_left_ramps.is_empty());
    }

    #[test]
    fn matching_slopes_merge_and_opposing_slopes_get_a_median() {
        let first = placed("core:highway/slope", 0, 0, 0, 0);
        let mut second = placed("core:highway/slope", 1, 0, 0, 0);
        let merged = compute_road_merges(&[first.clone(), second.clone()]).unwrap();
        assert_eq!(merged.seams.len(), 1);
        assert_eq!(merged.seams[0].seam_type, RoadSeamType::LaneDivider);

        second.flags |= ONEWAY_REVERSE;
        let opposing = compute_road_merges(&[first.clone(), second.clone()]).unwrap();
        assert_eq!(opposing.seams.len(), 1);
        assert_eq!(opposing.seams[0].seam_type, RoadSeamType::MedianBarrier);

        second.rot_mirror = 2;
        assert!(compute_road_merges(&[first, second])
            .unwrap()
            .seams
            .is_empty());
    }

    #[test]
    fn removing_a_middle_road_breaks_and_restores_the_parallel_group() {
        let roads = (0..3)
            .map(|x| placed("core:highway/straight", x, 0, 0, 0))
            .collect::<Vec<_>>();
        let before = compute_road_merges(&roads).unwrap();
        let broken = compute_road_merges(&[roads[0].clone(), roads[2].clone()]).unwrap();
        let restored = compute_road_merges(&roads).unwrap();

        assert_eq!(before.seams.len(), 2);
        assert!(broken.seams.is_empty());
        assert_eq!(restored, before);
    }
}
