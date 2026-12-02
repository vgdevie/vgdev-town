use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use crate::road_catalog::{RoadCurveSegment, RoadLaneDirection, RoadLaneType, RoadPiece};
use crate::road_profiles::road_profile;

use super::{
    catalog, compute_intersection_clusters, compute_road_merges, definition, PlacedRoad,
    RoadMergeMap, ONEWAY_REVERSE,
};
use crate::world::WorldError;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPoint {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphLane {
    pub id: String,
    pub road_id: String,
    pub profile: String,
    pub lane_type: RoadLaneType,
    pub speed_kmh: f64,
    pub priority: i32,
    pub points: Vec<GraphPoint>,
    pub kink45: bool,
    pub closed: bool,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GraphConnectionKind {
    Continue,
    LaneChange,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphConnection {
    pub from_lane: String,
    pub to_lane: String,
    pub kind: GraphConnectionKind,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictZone {
    pub cluster_id: String,
    pub first_lane: String,
    pub second_lane: String,
    pub point: GraphPoint,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntersectionNode {
    pub id: String,
    pub members: Vec<PlacedRoad>,
    pub priority: i32,
    pub control: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneRegion {
    pub x: i32,
    pub z: i32,
    pub lane_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanePortal {
    pub lane_id: String,
    pub from_region: [i32; 2],
    pub to_region: [i32; 2],
    pub point: GraphPoint,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneGraph {
    pub lanes: Vec<GraphLane>,
    pub connections: Vec<GraphConnection>,
    pub intersections: Vec<IntersectionNode>,
    pub conflicts: Vec<ConflictZone>,
    pub regions: Vec<LaneRegion>,
    pub portals: Vec<LanePortal>,
}

impl LaneGraph {
    pub fn close_lane(&mut self, lane_id: &str) -> bool {
        let Some(lane) = self.lanes.iter_mut().find(|lane| lane.id == lane_id) else {
            return false;
        };
        lane.closed = true;
        true
    }

    pub fn open_lane(&mut self, lane_id: &str) -> bool {
        let Some(lane) = self.lanes.iter_mut().find(|lane| lane.id == lane_id) else {
            return false;
        };
        lane.closed = false;
        true
    }
}

#[derive(Clone, Debug)]
struct LaneGeometry {
    lane: GraphLane,
    road: PlacedRoad,
    shape: String,
    from_height: i32,
    to_height: i32,
}

fn lane_id(road: &PlacedRoad, lane_id: &str) -> String {
    format!(
        "{}@{},{},{},{},{}:{}",
        road.id, road.x, road.z, road.rot_mirror, road.base_height, road.regional_id, lane_id
    )
}

fn world_point(road: &PlacedRoad, point: crate::road_catalog::RoadPoint) -> GraphPoint {
    let pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
    GraphPoint {
        x: (f64::from(road.x) * pixels + point.x) * crate::constants::grid::METERS_PER_PIXEL,
        y: f64::from(road.base_height) * crate::constants::terrain::HEIGHT_STEP_METERS,
        z: ((f64::from(road.z) + 1.0) * pixels - point.z)
            * crate::constants::grid::METERS_PER_PIXEL,
    }
}

fn lane_geometry(road: &PlacedRoad, piece: &RoadPiece) -> Result<Vec<LaneGeometry>, WorldError> {
    let mut result = Vec::new();
    for lane in piece
        .lanes
        .iter()
        .filter(|lane| matches!(lane.lane_type, RoadLaneType::Drive | RoadLaneType::Aux))
    {
        let Some(first) = lane.segments.first() else {
            continue;
        };
        let Some(last) = lane.segments.last() else {
            continue;
        };
        let RoadCurveSegment::Line { start, .. } = first;
        let RoadCurveSegment::Line { end, .. } = last;
        if matches!(piece.shape.as_str(), "straight" | "slope")
            && (start.x - end.x).abs() > f64::EPSILON
            && (start.z - end.z).abs() > f64::EPSILON
        {
            continue;
        }
        let mut points = vec![world_point(road, *start)];
        points.extend(lane.segments.iter().map(|segment| match segment {
            RoadCurveSegment::Line { end, .. } => world_point(road, *end),
        }));
        let reverse = (lane.direction == RoadLaneDirection::Reverse)
            ^ (road.flags & ONEWAY_REVERSE != 0
                && matches!(
                    piece.profile.as_str(),
                    "street_oneway" | "transit_oneway" | "highway"
                ));
        if reverse {
            points.reverse();
        }
        let connector_height = |connector_id: &str| {
            piece
                .connectors
                .iter()
                .find(|connector| connector.id == connector_id)
                .map(|connector| connector.height_steps)
                .ok_or_else(|| {
                    WorldError::InvalidEdit(format!(
                        "lane {} references missing connector {connector_id}",
                        lane.id
                    ))
                })
        };
        let (from_height, to_height) = if reverse {
            (connector_height(&lane.to)?, connector_height(&lane.from)?)
        } else {
            (connector_height(&lane.from)?, connector_height(&lane.to)?)
        };
        let total_length = points
            .windows(2)
            .map(|pair| (pair[1].x - pair[0].x).hypot(pair[1].z - pair[0].z))
            .sum::<f64>();
        let mut distance = 0.0;
        if total_length > f64::EPSILON {
            for position in 0..points.len() {
                if position > 0 {
                    let previous = points[position - 1];
                    let point = points[position];
                    distance += (point.x - previous.x).hypot(point.z - previous.z);
                }
                let fraction = distance / total_length;
                points[position].y += (f64::from(from_height)
                    + f64::from(to_height - from_height) * fraction)
                    * crate::constants::terrain::HEIGHT_STEP_METERS;
            }
        }
        let lane_id = lane_id(road, &lane.id);
        let approach_connector = if reverse { &lane.to } else { &lane.from };
        let approach_profile = piece
            .connectors
            .iter()
            .find(|connector| connector.id == *approach_connector)
            .map(|connector| connector.signature.profile.as_str())
            .ok_or_else(|| {
                WorldError::InvalidEdit(format!(
                    "lane {} references missing connector {approach_connector}",
                    lane.id
                ))
            })?;
        let priority = road_profile(approach_profile)
            .ok_or_else(|| {
                WorldError::InvalidEdit(format!("unknown road profile {approach_profile}"))
            })?
            .priority_class;
        result.push(LaneGeometry {
            lane: GraphLane {
                id: lane_id,
                road_id: road.id.clone(),
                profile: piece.profile.clone(),
                lane_type: lane.lane_type,
                speed_kmh: lane.speed_kmh,
                priority,
                points,
                kink45: piece.shape == "diag_in",
                closed: false,
            },
            road: road.clone(),
            shape: piece.shape.clone(),
            from_height,
            to_height,
        });
    }
    Ok(result)
}

fn endpoint_matches(first: GraphPoint, second: GraphPoint) -> bool {
    let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS;
    (first.x - second.x).abs() <= tolerance
        && (first.y - second.y).abs() <= tolerance
        && (first.z - second.z).abs() <= tolerance
}

fn add_continuations(lanes: &[LaneGeometry], graph: &mut LaneGraph) -> Result<(), WorldError> {
    let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS;
    let key = |point: GraphPoint| {
        (
            (point.x / tolerance).floor() as i64,
            (point.y / tolerance).floor() as i64,
            (point.z / tolerance).floor() as i64,
        )
    };
    let mut starts = BTreeMap::<_, Vec<&LaneGeometry>>::new();
    for lane in lanes {
        if let Some(start) = lane.lane.points.first() {
            starts.entry(key(*start)).or_default().push(lane);
        }
    }
    for first in lanes {
        let Some(end) = first.lane.points.last().copied() else {
            continue;
        };
        let (x, y, z) = key(end);
        let candidates = (-1..=1).flat_map(|dx| {
            (-1..=1).flat_map(move |dy| (-1..=1).map(move |dz| (x + dx, y + dy, z + dz)))
        });
        for second in candidates.filter_map(|key| starts.get(&key)).flatten() {
            if first.lane.id == second.lane.id {
                continue;
            }
            let Some(start) = second.lane.points.first().copied() else {
                continue;
            };
            if endpoint_matches(end, start)
                && i32::from(first.road.base_height) + first.to_height
                    == i32::from(second.road.base_height) + second.from_height
                && super::roads_connected(&first.road, &second.road)?
            {
                graph.connections.push(GraphConnection {
                    from_lane: first.lane.id.clone(),
                    to_lane: second.lane.id.clone(),
                    kind: GraphConnectionKind::Continue,
                });
            }
        }
    }
    Ok(())
}

fn lane_direction(lane: &GraphLane) -> Option<(f64, f64)> {
    let first = *lane.points.first()?;
    let last = *lane.points.last()?;
    let dx = last.x - first.x;
    let dz = last.z - first.z;
    let length = dx.hypot(dz);
    (length > f64::EPSILON).then_some((dx / length, dz / length))
}

fn lane_midpoint(lane: &GraphLane) -> Option<GraphPoint> {
    let first = *lane.points.first()?;
    let last = *lane.points.last()?;
    Some(GraphPoint {
        x: (first.x + last.x) / 2.0,
        y: (first.y + last.y) / 2.0,
        z: (first.z + last.z) / 2.0,
    })
}

fn lane_change_allowed(first: &LaneGeometry, second: &LaneGeometry) -> bool {
    if first.lane.id == second.lane.id
        || !matches!(first.shape.as_str(), "straight" | "diag")
        || !matches!(second.shape.as_str(), "straight" | "diag")
        || i32::from(first.road.base_height) + first.from_height
            != i32::from(second.road.base_height) + second.from_height
        || i32::from(first.road.base_height) + first.to_height
            != i32::from(second.road.base_height) + second.to_height
    {
        return false;
    }
    let (Some(first_direction), Some(second_direction)) =
        (lane_direction(&first.lane), lane_direction(&second.lane))
    else {
        return false;
    };
    let dot = first_direction.0 * second_direction.0 + first_direction.1 * second_direction.1;
    if dot < 1.0 - f64::EPSILON * 8.0 {
        return false;
    }
    let (Some(first_mid), Some(second_mid)) =
        (lane_midpoint(&first.lane), lane_midpoint(&second.lane))
    else {
        return false;
    };
    let distance = (first_mid.x - second_mid.x).hypot(first_mid.z - second_mid.z);
    let width = road_profile(&first.lane.profile)
        .zip(road_profile(&second.lane.profile))
        .map(|(first_profile, second_profile)| {
            let width_pixels = if first.road == second.road {
                f64::from(first_profile.lane_width_pixels + second_profile.lane_width_pixels) / 2.0
            } else {
                f64::from(first_profile.width_pixels.min(second_profile.width_pixels))
            };
            width_pixels * crate::constants::grid::METERS_PER_PIXEL
        })
        .unwrap_or_default();
    distance > crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS && distance <= width
}

fn add_lane_change(
    first: &LaneGeometry,
    second: &LaneGeometry,
    graph: &mut LaneGraph,
    seen: &mut BTreeSet<(String, String)>,
) {
    if !lane_change_allowed(first, second) {
        return;
    }
    for (from, to) in [
        (&first.lane.id, &second.lane.id),
        (&second.lane.id, &first.lane.id),
    ] {
        if seen.insert((from.clone(), to.clone())) {
            graph.connections.push(GraphConnection {
                from_lane: from.clone(),
                to_lane: to.clone(),
                kind: GraphConnectionKind::LaneChange,
            });
        }
    }
}

fn add_merged_lane_changes(
    first: &[&LaneGeometry],
    second: &[&LaneGeometry],
    graph: &mut LaneGraph,
    seen: &mut BTreeSet<(String, String)>,
) {
    let candidates = first
        .iter()
        .flat_map(|first_lane| {
            second.iter().filter_map(move |second_lane| {
                if !lane_change_allowed(first_lane, second_lane) {
                    return None;
                }
                let (Some(first_mid), Some(second_mid)) = (
                    lane_midpoint(&first_lane.lane),
                    lane_midpoint(&second_lane.lane),
                ) else {
                    return None;
                };
                Some((
                    (first_mid.x - second_mid.x).hypot(first_mid.z - second_mid.z),
                    *first_lane,
                    *second_lane,
                ))
            })
        })
        .collect::<Vec<_>>();
    for (distance, first_lane, second_lane) in &candidates {
        let nearest_first = candidates
            .iter()
            .filter(|(_, candidate, _)| candidate.lane.id == first_lane.lane.id)
            .map(|(distance, _, _)| *distance)
            .fold(f64::INFINITY, f64::min);
        let nearest_second = candidates
            .iter()
            .filter(|(_, _, candidate)| candidate.lane.id == second_lane.lane.id)
            .map(|(distance, _, _)| *distance)
            .fold(f64::INFINITY, f64::min);
        if *distance == nearest_first && *distance == nearest_second {
            add_lane_change(first_lane, second_lane, graph, seen);
        }
    }
}

fn add_lane_changes(lanes: &[LaneGeometry], merges: &RoadMergeMap, graph: &mut LaneGraph) {
    let mut seen = BTreeSet::new();
    let mut by_road = BTreeMap::<_, Vec<&LaneGeometry>>::new();
    for lane in lanes {
        by_road.entry(&lane.road).or_default().push(lane);
    }
    for road_lanes in by_road.values() {
        for (index, first) in road_lanes.iter().enumerate() {
            for second in &road_lanes[index + 1..] {
                add_lane_change(first, second, graph, &mut seen);
            }
        }
    }
    for seam in &merges.seams {
        let (Some(first), Some(second)) = (by_road.get(&seam.first), by_road.get(&seam.second))
        else {
            continue;
        };
        add_merged_lane_changes(first, second, graph, &mut seen);
    }
}

fn proper_segment_intersection(
    first_start: GraphPoint,
    first_end: GraphPoint,
    second_start: GraphPoint,
    second_end: GraphPoint,
) -> Option<GraphPoint> {
    let (rx, rz) = (first_end.x - first_start.x, first_end.z - first_start.z);
    let (sx, sz) = (second_end.x - second_start.x, second_end.z - second_start.z);
    let denominator = rx * sz - rz * sx;
    if denominator.abs() <= f64::EPSILON {
        return None;
    }
    let qpx = second_start.x - first_start.x;
    let qpz = second_start.z - first_start.z;
    let t = (qpx * sz - qpz * sx) / denominator;
    let u = (qpx * rz - qpz * rx) / denominator;
    if !(0.0..1.0).contains(&t) || !(0.0..1.0).contains(&u) {
        return None;
    }
    let first_y = first_start.y + (first_end.y - first_start.y) * t;
    let second_y = second_start.y + (second_end.y - second_start.y) * u;
    if (first_y - second_y).abs() > crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
    {
        return None;
    }
    Some(GraphPoint {
        x: first_start.x + rx * t,
        y: (first_y + second_y) / 2.0,
        z: first_start.z + rz * t,
    })
}

fn conflict_points(first: &GraphLane, second: &GraphLane) -> Vec<GraphPoint> {
    let mut points = Vec::new();
    for first_segment in first.points.windows(2) {
        for second_segment in second.points.windows(2) {
            if let Some(point) = proper_segment_intersection(
                first_segment[0],
                first_segment[1],
                second_segment[0],
                second_segment[1],
            ) {
                if !points.iter().any(|existing: &GraphPoint| {
                    (existing.x - point.x).hypot(existing.z - point.z)
                        <= crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
                }) {
                    points.push(point);
                }
            }
        }
    }
    points
}

fn intersection_graph(
    roads: &[PlacedRoad],
    lanes: &[LaneGeometry],
    controls: &BTreeMap<PlacedRoad, String>,
    graph: &mut LaneGraph,
) -> Result<(), WorldError> {
    for cluster in compute_intersection_clusters(roads)? {
        let members = cluster.members.iter().collect::<BTreeSet<_>>();
        let cluster_lanes = lanes
            .iter()
            .filter(|lane| members.contains(&lane.road))
            .collect::<Vec<_>>();
        let mut priority = 0;
        for lane in &cluster_lanes {
            priority = priority.max(lane.lane.priority);
        }
        graph.intersections.push(IntersectionNode {
            id: cluster.id.clone(),
            control: cluster
                .members
                .iter()
                .find_map(|member| controls.get(member))
                .cloned()
                .unwrap_or_else(|| "auto".to_owned()),
            members: cluster.members,
            priority,
        });
        for (index, first) in cluster_lanes.iter().enumerate() {
            for second in &cluster_lanes[index + 1..] {
                if first.lane.id == second.lane.id {
                    continue;
                }
                for point in conflict_points(&first.lane, &second.lane) {
                    graph.conflicts.push(ConflictZone {
                        cluster_id: cluster.id.clone(),
                        first_lane: first.lane.id.clone(),
                        second_lane: second.lane.id.clone(),
                        point,
                    });
                }
            }
        }
    }
    Ok(())
}

fn region_of(point: GraphPoint) -> [i32; 2] {
    let region_meters = f64::from(crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE);
    [
        (point.x / region_meters).floor() as i32,
        (point.z / region_meters).floor() as i32,
    ]
}

fn add_region_portals(lanes: &[LaneGeometry], graph: &mut LaneGraph) {
    let region_meters = f64::from(crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE);
    let mut regions = BTreeMap::<[i32; 2], BTreeSet<String>>::new();
    for lane in lanes {
        for segment in lane.lane.points.windows(2) {
            let start = segment[0];
            let end = segment[1];
            let dx = end.x - start.x;
            let dz = end.z - start.z;
            let length = dx.hypot(dz);
            if length <= f64::EPSILON {
                continue;
            }
            let from_region = region_of(start);
            let to_region = region_of(end);
            regions
                .entry(from_region)
                .or_default()
                .insert(lane.lane.id.clone());
            regions
                .entry(to_region)
                .or_default()
                .insert(lane.lane.id.clone());
            if from_region == to_region {
                continue;
            }
            let mut crossings = Vec::new();
            for (start_axis, end_axis) in [(start.x, end.x), (start.z, end.z)] {
                if (start_axis - end_axis).abs() <= f64::EPSILON {
                    continue;
                }
                let min_region = (start_axis.min(end_axis) / region_meters).floor() as i32;
                let max_region = (start_axis.max(end_axis) / region_meters).floor() as i32;
                for boundary_index in min_region + 1..=max_region {
                    let boundary = f64::from(boundary_index) * region_meters;
                    let t = (boundary - start_axis) / (end_axis - start_axis);
                    if !(0.0..=1.0).contains(&t) {
                        continue;
                    }
                    let point = GraphPoint {
                        x: start.x + (end.x - start.x) * t,
                        y: start.y + (end.y - start.y) * t,
                        z: start.z + (end.z - start.z) * t,
                    };
                    let epsilon = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS;
                    let before = region_of(GraphPoint {
                        x: point.x - dx / length * epsilon,
                        y: point.y,
                        z: point.z - dz / length * epsilon,
                    });
                    let after = region_of(GraphPoint {
                        x: point.x + dx / length * epsilon,
                        y: point.y,
                        z: point.z + dz / length * epsilon,
                    });
                    if before != after
                        && !crossings.iter().any(|&(from, to, previous)| {
                            from == before && to == after && endpoint_matches(previous, point)
                        })
                    {
                        crossings.push((before, after, point));
                    }
                }
            }
            for (from_region, to_region, point) in crossings {
                regions
                    .entry(from_region)
                    .or_default()
                    .insert(lane.lane.id.clone());
                regions
                    .entry(to_region)
                    .or_default()
                    .insert(lane.lane.id.clone());
                graph.portals.push(LanePortal {
                    lane_id: lane.lane.id.clone(),
                    from_region,
                    to_region,
                    point,
                });
            }
        }
    }
    graph.regions = regions
        .into_iter()
        .map(|(region, lane_ids)| LaneRegion {
            x: region[0],
            z: region[1],
            lane_ids: lane_ids.into_iter().collect(),
        })
        .collect();
}

pub fn build_lane_graph(roads: &[PlacedRoad]) -> Result<LaneGraph, WorldError> {
    build_lane_graph_with_controls(roads, &BTreeMap::new())
}

pub fn build_lane_graph_with_controls(
    roads: &[PlacedRoad],
    controls: &BTreeMap<PlacedRoad, String>,
) -> Result<LaneGraph, WorldError> {
    let index = catalog()?;
    let roads = roads.iter().cloned().collect::<BTreeSet<_>>();
    let roads = roads.into_iter().collect::<Vec<_>>();
    let mut lanes = Vec::new();
    for road in &roads {
        lanes.extend(lane_geometry(road, definition(index, road)?)?);
    }
    let merges = compute_road_merges(&roads)?;
    let mut graph = LaneGraph {
        lanes: lanes.iter().map(|lane| lane.lane.clone()).collect(),
        ..LaneGraph::default()
    };
    add_continuations(&lanes, &mut graph)?;
    add_lane_changes(&lanes, &merges, &mut graph);
    intersection_graph(&roads, &lanes, controls, &mut graph)?;
    add_region_portals(&lanes, &mut graph);
    graph.connections.sort_by(|first, second| {
        first
            .from_lane
            .cmp(&second.from_lane)
            .then_with(|| first.to_lane.cmp(&second.to_lane))
            .then_with(|| first.kind.cmp(&second.kind))
    });
    graph.conflicts.sort_by(|first, second| {
        first
            .cluster_id
            .cmp(&second.cluster_id)
            .then_with(|| first.first_lane.cmp(&second.first_lane))
            .then_with(|| first.second_lane.cmp(&second.second_lane))
            .then_with(|| first.point.x.total_cmp(&second.point.x))
            .then_with(|| first.point.z.total_cmp(&second.point.z))
    });
    graph.portals.sort_by(|first, second| {
        first
            .lane_id
            .cmp(&second.lane_id)
            .then_with(|| first.from_region.cmp(&second.from_region))
            .then_with(|| first.to_region.cmp(&second.to_region))
            .then_with(|| first.point.x.total_cmp(&second.point.x))
            .then_with(|| first.point.z.total_cmp(&second.point.z))
    });
    Ok(graph)
}

pub trait IntersectionControl {
    fn can_reserve(&self, maneuver: &Maneuver, active_conflicts: &BTreeSet<String>) -> bool;
    fn on_enter(&mut self, _maneuver: &Maneuver) {}
    fn on_exit(&mut self, _maneuver: &Maneuver) {}
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Maneuver {
    pub id: String,
    pub conflict_ids: BTreeSet<String>,
    pub priority: i32,
    pub wait_ticks: u64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Priority;

impl IntersectionControl for Priority {
    fn can_reserve(&self, maneuver: &Maneuver, active_conflicts: &BTreeSet<String>) -> bool {
        maneuver.conflict_ids.is_disjoint(active_conflicts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn road(id: &str, x: i32, z: i32, rotation: u8) -> PlacedRoad {
        PlacedRoad {
            id: id.into(),
            x,
            z,
            rot_mirror: rotation,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: u16::MAX,
        }
    }

    #[test]
    fn graph_ids_and_connections_are_stable_across_rebuilds() {
        let roads = [
            road("core:street/straight", 0, 0, 0),
            road("core:street/straight", 0, 1, 0),
            road("core:street/straight", 0, 2, 0),
        ];
        let first = build_lane_graph(&roads).unwrap();
        let second = build_lane_graph(&roads).unwrap();
        assert_eq!(first, second);
        assert!(!first.lanes.is_empty());
        assert!(first
            .connections
            .iter()
            .any(|connection| connection.kind == GraphConnectionKind::Continue));
    }

    #[test]
    fn one_way_dead_end_has_no_reverse_connection() {
        let graph = build_lane_graph(&[
            road("core:street_oneway/straight", 0, 0, 0),
            road("core:street_oneway/dead_end", 0, 1, 0),
        ])
        .unwrap();
        assert!(graph
            .lanes
            .iter()
            .any(|lane| lane.lane_type == RoadLaneType::Drive));
        assert!(graph
            .connections
            .iter()
            .all(|connection| connection.kind == GraphConnectionKind::LaneChange));
    }

    #[test]
    fn diagonal_turn_crossing_has_conflicts_and_a_cluster_node() {
        let roads = [road("core:street/x", 0, 0, 0)];
        let graph = build_lane_graph(&roads).unwrap();
        assert!(!graph.intersections.is_empty());
        assert!(!graph.conflicts.is_empty());
    }

    #[test]
    fn mixed_priority_t_and_x_junctions_have_conflict_zones() {
        for id in [
            "core:street/t_dirt_main_through_00",
            "core:street/x_dirt_00",
        ] {
            let graph = build_lane_graph(&[road(id, 0, 0, 0)]).unwrap();
            assert!(!graph.intersections.is_empty(), "{id}");
            assert!(!graph.conflicts.is_empty(), "{id}");
            assert!(
                graph
                    .lanes
                    .iter()
                    .any(|lane| lane.priority == road_profile("dirt").unwrap().priority_class),
                "{id}"
            );
        }
    }

    #[test]
    fn parallel_intersections_share_one_conflict_node() {
        let roads = (0..3)
            .map(|x| road("core:regional/x_street_oneway_00", x, 0, 1))
            .collect::<Vec<_>>();
        let graph = build_lane_graph(&roads).unwrap();
        assert_eq!(graph.intersections.len(), 1);
        assert_eq!(graph.intersections[0].members.len(), 3);
        assert!(!graph.conflicts.is_empty());
        assert!(graph
            .conflicts
            .iter()
            .all(|zone| zone.cluster_id == graph.intersections[0].id));
    }

    #[test]
    fn rotated_two_tile_junction_points_stay_inside_its_footprint() {
        let graph =
            build_lane_graph(&[road("core:street/diag_t_dirt_main_straight_00", 0, 0, 1)]).unwrap();
        let max_z = graph
            .lanes
            .iter()
            .flat_map(|lane| lane.points.iter().map(|point| point.z))
            .reduce(f64::max)
            .unwrap();
        let min_z = graph
            .lanes
            .iter()
            .flat_map(|lane| lane.points.iter().map(|point| point.z))
            .reduce(f64::min)
            .unwrap();
        let tile_meters = f64::from(crate::constants::grid::METERS_PER_TILE);
        assert!(min_z >= -tile_meters);
        assert!(max_z <= tile_meters);
    }

    #[test]
    fn diagonal_entry_marks_the_bend_without_reducing_catalog_speed() {
        let graph = build_lane_graph(&[road("core:street/diag_in", 0, 0, 0)]).unwrap();
        assert!(!graph.lanes.is_empty());
        assert!(graph.lanes.iter().all(|lane| lane.kink45));
        assert!(graph
            .lanes
            .iter()
            .all(|lane| lane.speed_kmh > crate::constants::roads::TURN_CORNER_SPEED_KMH as f64));
    }

    #[test]
    fn lane_change_is_only_available_between_parallel_lanes() {
        let roads = [
            road("core:highway/straight", 0, 0, 0),
            road("core:highway/straight", 1, 0, 0),
            road("core:highway/straight", 2, 0, 0),
        ];
        let graph = build_lane_graph(&roads).unwrap();
        let changes = graph
            .connections
            .iter()
            .filter(|connection| connection.kind == GraphConnectionKind::LaneChange)
            .collect::<Vec<_>>();
        assert!(changes.len() >= 4);
        assert!(graph.connections.iter().all(|connection| {
            connection.kind != GraphConnectionKind::LaneChange
                || connection.from_lane != connection.to_lane
        }));
        for (first_x, second_x) in [(0, 1), (1, 2)] {
            let first = format!("@{first_x},0,0,0,0:");
            let second = format!("@{second_x},0,0,0,0:");
            assert!(changes.iter().any(|connection| {
                (connection.from_lane.contains(&first) && connection.to_lane.contains(&second))
                    || (connection.from_lane.contains(&second)
                        && connection.to_lane.contains(&first))
            }));
        }
    }

    #[test]
    fn lane_closure_can_be_opened_and_unknown_ids_are_reported() {
        let mut graph = build_lane_graph(&[road("core:street/straight", 0, 0, 0)]).unwrap();
        let id = graph.lanes[0].id.clone();
        assert!(!graph.close_lane("missing"));
        assert!(graph.close_lane(&id));
        assert!(graph.lanes[0].closed);
        assert!(graph.open_lane(&id));
        assert!(!graph.lanes[0].closed);
    }

    #[test]
    fn graph_splits_region_membership_and_reports_portals() {
        let roads = [
            road("core:street/straight", 63, 0, 1),
            road("core:street/straight", 64, 0, 1),
        ];
        let graph = build_lane_graph(&roads).unwrap();
        assert!(graph.regions.iter().any(|region| region.x == 0));
        assert!(graph.regions.iter().any(|region| region.x == 1));
        assert!(!graph.portals.is_empty());
    }

    #[test]
    fn a_lane_ending_at_a_region_boundary_still_has_a_portal() {
        let graph = build_lane_graph(&[road("core:street/straight", 63, 0, 1)]).unwrap();
        assert!(graph
            .portals
            .iter()
            .any(|portal| { portal.from_region == [0, 0] && portal.to_region == [1, 0] }));
    }

    #[test]
    fn priority_control_reserves_only_unoccupied_conflicts() {
        let maneuver = Maneuver {
            id: "m".into(),
            conflict_ids: BTreeSet::from(["crossing".into()]),
            priority: 1,
            wait_ticks: 0,
        };
        assert!(Priority.can_reserve(&maneuver, &BTreeSet::new()));
        assert!(!Priority.can_reserve(&maneuver, &BTreeSet::from(["crossing".into()])));
    }
}
