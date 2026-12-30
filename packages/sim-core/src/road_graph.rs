//! Builds deterministic lane graphs, road connections, and conflict zones.
// spec: 23#граф полос
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::road_catalog::{
    RoadCurveSegment, RoadLane, RoadLaneDirection, RoadLaneType, RoadPiece, RoadPoint,
};
use crate::road_profiles::road_profile;

use super::{
    catalog, compute_intersection_clusters, compute_lane_layouts, compute_road_merges, definition,
    LaneLayouts, PlacedRoad, RoadMergeMap, ONEWAY_REVERSE,
};
use crate::world::WorldError;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPoint {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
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
    /// Регион-владелец по середине полосы; полоса целиком принадлежит одному региону.
    pub region: [i32; 2],
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GraphConnectionKind {
    Continue,
    LaneChange,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphConnection {
    pub from_lane: String,
    pub to_lane: String,
    pub kind: GraphConnectionKind,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictZone {
    pub cluster_id: String,
    pub first_lane: String,
    pub second_lane: String,
    pub point: GraphPoint,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntersectionNode {
    pub id: String,
    pub members: Vec<PlacedRoad>,
    pub priority: i32,
    pub control: String,
    pub lane_ids: Vec<String>,
}

/// Цепочка полос между узлами (кластерами, развилками, концами) внутри одного региона.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneSegment {
    pub id: String,
    pub lane_ids: Vec<String>,
    pub region: [i32; 2],
    pub from_node: Option<String>,
    pub to_node: Option<String>,
    pub length_meters: f64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneRegion {
    pub x: i32,
    pub z: i32,
    pub lane_ids: Vec<String>,
    pub segment_ids: Vec<String>,
}

/// Связь `continue` между полосами разных регионов-владельцев.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanePortal {
    pub from_lane: String,
    pub to_lane: String,
    pub from_region: [i32; 2],
    pub to_region: [i32; 2],
    pub point: GraphPoint,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneGraph {
    pub lanes: Vec<GraphLane>,
    pub connections: Vec<GraphConnection>,
    pub intersections: Vec<IntersectionNode>,
    pub conflicts: Vec<ConflictZone>,
    pub segments: Vec<LaneSegment>,
    pub regions: Vec<LaneRegion>,
    pub portals: Vec<LanePortal>,
}

impl LaneGraph {
    /// Часть графа, принадлежащая региону: его полосы, сегменты и узлы,
    /// а также связи и порталы, у которых хотя бы одна сторона в регионе.
    pub fn region_view(&self, region: [i32; 2]) -> LaneGraph {
        let owned = self
            .lanes
            .iter()
            .filter(|lane| lane.region == region)
            .map(|lane| lane.id.as_str())
            .collect::<BTreeSet<_>>();
        let touches = |first: &str, second: &str| owned.contains(first) || owned.contains(second);
        LaneGraph {
            lanes: self
                .lanes
                .iter()
                .filter(|lane| lane.region == region)
                .cloned()
                .collect(),
            connections: self
                .connections
                .iter()
                .filter(|connection| touches(&connection.from_lane, &connection.to_lane))
                .cloned()
                .collect(),
            intersections: self
                .intersections
                .iter()
                .filter(|node| node.lane_ids.iter().any(|id| owned.contains(id.as_str())))
                .cloned()
                .collect(),
            conflicts: self
                .conflicts
                .iter()
                .filter(|zone| touches(&zone.first_lane, &zone.second_lane))
                .cloned()
                .collect(),
            segments: self
                .segments
                .iter()
                .filter(|segment| segment.region == region)
                .cloned()
                .collect(),
            regions: self
                .regions
                .iter()
                .filter(|entry| [entry.x, entry.z] == region)
                .cloned()
                .collect(),
            portals: self
                .portals
                .iter()
                .filter(|portal| portal.from_region == region || portal.to_region == region)
                .cloned()
                .collect(),
        }
    }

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

pub(crate) fn lane_id_prefix(road: &PlacedRoad) -> String {
    lane_id(road, "")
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

fn lane_endpoints(lane: &RoadLane) -> Option<(RoadPoint, RoadPoint)> {
    let RoadCurveSegment::Line { start, .. } = lane.segments.first()?;
    let RoadCurveSegment::Line { end, .. } = lane.segments.last()?;
    Some((*start, *end))
}

fn same_catalog_point(first: RoadPoint, second: RoadPoint) -> bool {
    (first.x - second.x).abs() <= f64::EPSILON && (first.z - second.z).abs() <= f64::EPSILON
}

fn is_diagonal(start: RoadPoint, end: RoadPoint) -> bool {
    ((start.x - end.x).abs() - (start.z - end.z).abs()).abs() <= f64::EPSILON
}

fn lane_geometry(road: &PlacedRoad, piece: &RoadPiece) -> Result<Vec<LaneGeometry>, WorldError> {
    let mut result = Vec::new();
    // Mixed junctions also contain lanes that must not all be reversed.
    let uniform_ramp = piece.profile == "ramp"
        && piece
            .connectors
            .iter()
            .all(|connector| connector.signature.profile == "ramp");
    let reversible = uniform_ramp
        || matches!(
            piece.profile.as_str(),
            "street_oneway" | "transit_oneway" | "highway"
        );
    let drive_lanes = piece
        .lanes
        .iter()
        .filter(|lane| matches!(lane.lane_type, RoadLaneType::Drive | RoadLaneType::Aux));
    let diagonal_lanes = drive_lanes
        .clone()
        .filter_map(lane_endpoints)
        .filter(|&(start, end)| is_diagonal(start, end))
        .collect::<Vec<_>>();
    for lane in drive_lanes {
        let Some((start, end)) = lane_endpoints(lane) else {
            continue;
        };
        if matches!(piece.shape.as_str(), "straight" | "slope")
            && (start.x - end.x).abs() > f64::EPSILON
            && (start.z - end.z).abs() > f64::EPSILON
        {
            continue;
        }
        // A crossing lane of a diagonal fan is an unchecked lane change: both of
        // its ends are already served by parallel 45° lanes joined by LaneChange.
        if matches!(piece.shape.as_str(), "diag" | "diag_in")
            && !is_diagonal(start, end)
            && diagonal_lanes
                .iter()
                .any(|&(from, _)| same_catalog_point(from, start))
            && diagonal_lanes
                .iter()
                .any(|&(_, to)| same_catalog_point(to, end))
        {
            continue;
        }
        let mut points = vec![world_point(road, start)];
        points.extend(lane.segments.iter().map(|segment| match segment {
            RoadCurveSegment::Line { end, .. } => world_point(road, *end),
        }));
        let reverse = (lane.direction == RoadLaneDirection::Reverse)
            ^ (road.flags & ONEWAY_REVERSE != 0 && reversible);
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
        let region = points_midpoint(&points).map_or([0, 0], region_of);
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
                region,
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

fn points_midpoint(points: &[GraphPoint]) -> Option<GraphPoint> {
    let first = *points.first()?;
    let last = *points.last()?;
    Some(GraphPoint {
        x: (first.x + last.x) / 2.0,
        y: (first.y + last.y) / 2.0,
        z: (first.z + last.z) / 2.0,
    })
}

fn lane_midpoint(lane: &GraphLane) -> Option<GraphPoint> {
    points_midpoint(&lane.points)
}

fn lane_change_allowed(first: &LaneGeometry, second: &LaneGeometry) -> bool {
    if first.lane.id == second.lane.id
        || !matches!(
            first.shape.as_str(),
            "straight" | "slope" | "diag" | "diag_in"
        )
        || !matches!(
            second.shape.as_str(),
            "straight" | "slope" | "diag" | "diag_in"
        )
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
    directions: (bool, bool),
    graph: &mut LaneGraph,
    seen: &mut BTreeSet<(String, String)>,
) {
    if !lane_change_allowed(first, second) {
        return;
    }
    for (allowed, from, to) in [
        (directions.0, &first.lane.id, &second.lane.id),
        (directions.1, &second.lane.id, &first.lane.id),
    ] {
        if allowed && seen.insert((from.clone(), to.clone())) {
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
    directions: (bool, bool),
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
            add_lane_change(first_lane, second_lane, directions, graph, seen);
        }
    }
}

/// Разрешённые направления перестроения через шов «шоссе → съезд» группы `aux`:
/// полоса разгона ведёт только из своего въезда (съезд → шоссе), торможения —
/// только в свой выезд (шоссе → съезд). Если съезд и входит, и выходит, разрешены оба.
fn auxiliary_directions(
    lanes: &[LaneGeometry],
    merges: &RoadMergeMap,
    graph: &LaneGraph,
) -> BTreeMap<usize, (bool, bool)> {
    let road_of = lanes
        .iter()
        .map(|lane| (lane.lane.id.as_str(), &lane.road))
        .collect::<BTreeMap<_, _>>();
    let mut result = BTreeMap::new();
    for group in &merges.auxiliary_lanes {
        let ramps = group.ramp_pieces.iter().collect::<BTreeSet<_>>();
        let in_group = |id: &str| road_of.get(id).is_some_and(|road| ramps.contains(road));
        let continues = graph
            .connections
            .iter()
            .filter(|connection| connection.kind == GraphConnectionKind::Continue);
        let mut from_ramp = false;
        let mut to_ramp = false;
        for connection in continues {
            let from = in_group(&connection.from_lane);
            let to = in_group(&connection.to_lane);
            from_ramp |= to && !from;
            to_ramp |= from && !to;
        }
        let directions = match (from_ramp, to_ramp) {
            (true, false) => (false, true),
            (false, true) => (true, false),
            _ => (true, true),
        };
        for &seam_index in &group.seam_indices {
            result.insert(seam_index, directions);
        }
    }
    result
}

fn add_lane_changes(lanes: &[LaneGeometry], merges: &RoadMergeMap, graph: &mut LaneGraph) {
    let auxiliary = auxiliary_directions(lanes, merges, graph);
    let mut seen = BTreeSet::new();
    let mut by_road = BTreeMap::<_, Vec<&LaneGeometry>>::new();
    for lane in lanes {
        by_road.entry(&lane.road).or_default().push(lane);
    }
    for road_lanes in by_road.values() {
        for (index, first) in road_lanes.iter().enumerate() {
            for second in &road_lanes[index + 1..] {
                add_lane_change(first, second, (true, true), graph, &mut seen);
            }
        }
    }
    for (seam_index, seam) in merges.seams.iter().enumerate() {
        let (Some(first), Some(second)) = (by_road.get(&seam.first), by_road.get(&seam.second))
        else {
            continue;
        };
        let directions = auxiliary.get(&seam_index).copied().unwrap_or((true, true));
        add_merged_lane_changes(first, second, directions, graph, &mut seen);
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

fn segment_direction(start: GraphPoint, end: GraphPoint) -> Option<(f64, f64)> {
    let dx = end.x - start.x;
    let dz = end.z - start.z;
    let length = dx.hypot(dz);
    (length > f64::EPSILON).then_some((dx / length, dz / length))
}

/// Синус поворота от первого к последнему отрезку; отрицательный — направо
/// (x на восток, z на север).
fn turn_sine(lane: &GraphLane) -> f64 {
    let points = &lane.points;
    if points.len() < 2 {
        return 0.0;
    }
    let (Some(first), Some(last)) = (
        segment_direction(points[0], points[1]),
        segment_direction(points[points.len() - 2], points[points.len() - 1]),
    ) else {
        return 0.0;
    };
    first.0 * last.1 - first.1 * last.0
}

/// Правило `20`: в каждом подходе к узлу (включая склеенную группу целиком)
/// направо поворачивает только крайняя правая полоса, налево — крайняя левая.
/// Возвращает ID поворотных полос узла, которые нарушают правило.
fn restricted_cluster_turns(cluster_lanes: &[&LaneGeometry]) -> BTreeSet<String> {
    let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS;
    let min_sine = crate::constants::roads::LANE_TURN_MIN_SINE;
    let is_internal = |start: GraphPoint| {
        cluster_lanes.iter().any(|other| {
            other
                .lane
                .points
                .last()
                .is_some_and(|&end| endpoint_matches(end, start))
        })
    };
    let mut starts = Vec::<(GraphPoint, Vec<&LaneGeometry>)>::new();
    for lane in cluster_lanes {
        let Some(&start) = lane.lane.points.first() else {
            continue;
        };
        if is_internal(start) {
            continue;
        }
        match starts
            .iter_mut()
            .find(|(point, _)| endpoint_matches(*point, start))
        {
            Some((_, group)) => group.push(lane),
            None => starts.push((start, vec![lane])),
        }
    }
    let step = std::f64::consts::FRAC_PI_4;
    let headings = (std::f64::consts::TAU / step).round() as i32;
    let mut approaches = BTreeMap::<(i32, i64), Vec<(f64, &Vec<&LaneGeometry>)>>::new();
    for (start, group) in &starts {
        let Some(straightest) = group.iter().min_by(|first, second| {
            turn_sine(&first.lane)
                .abs()
                .total_cmp(&turn_sine(&second.lane).abs())
                .then_with(|| first.lane.id.cmp(&second.lane.id))
        }) else {
            continue;
        };
        let Some(direction) =
            segment_direction(straightest.lane.points[0], straightest.lane.points[1])
        else {
            continue;
        };
        let heading = ((direction.1.atan2(direction.0) / step).round() as i32).rem_euclid(headings);
        let angle = f64::from(heading) * step;
        let (hx, hz) = (angle.cos(), angle.sin());
        let along = ((start.x * hx + start.z * hz) / tolerance).round() as i64;
        let lateral = start.x * hz - start.z * hx;
        approaches
            .entry((heading, along))
            .or_default()
            .push((lateral, group));
    }
    let mut restricted = BTreeSet::new();
    for positions in approaches.values() {
        let rightmost = positions
            .iter()
            .map(|(lateral, _)| *lateral)
            .fold(f64::NEG_INFINITY, f64::max);
        let leftmost = positions
            .iter()
            .map(|(lateral, _)| *lateral)
            .fold(f64::INFINITY, f64::min);
        if rightmost - leftmost <= tolerance {
            continue;
        }
        for (lateral, group) in positions {
            for lane in group.iter() {
                let sine = turn_sine(&lane.lane);
                if (sine <= -min_sine && *lateral < rightmost - tolerance)
                    || (sine >= min_sine && *lateral > leftmost + tolerance)
                {
                    restricted.insert(lane.lane.id.clone());
                }
            }
        }
    }
    restricted
}

fn lane_indices_by_road(lanes: &[LaneGeometry]) -> BTreeMap<&PlacedRoad, Vec<usize>> {
    let mut by_road = BTreeMap::<_, Vec<usize>>::new();
    for (index, lane) in lanes.iter().enumerate() {
        by_road.entry(&lane.road).or_default().push(index);
    }
    by_road
}

/// Полосы членов кластера в исходном порядке `lanes`.
fn cluster_lanes<'a>(
    members: &[PlacedRoad],
    lanes: &'a [LaneGeometry],
    lanes_by_road: &BTreeMap<&PlacedRoad, Vec<usize>>,
) -> Vec<&'a LaneGeometry> {
    let mut indices = members
        .iter()
        .filter_map(|member| lanes_by_road.get(member))
        .flatten()
        .copied()
        .collect::<Vec<_>>();
    indices.sort_unstable();
    indices.dedup();
    indices.into_iter().map(|index| &lanes[index]).collect()
}

fn intersection_graph(
    clusters: &[super::IntersectionCluster],
    lanes: &[LaneGeometry],
    controls: &BTreeMap<PlacedRoad, String>,
    graph: &mut LaneGraph,
) {
    let lanes_by_road = lane_indices_by_road(lanes);
    for cluster in clusters {
        let cluster_lanes = cluster_lanes(&cluster.members, lanes, &lanes_by_road);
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
            members: cluster.members.clone(),
            priority,
            lane_ids: cluster_lanes
                .iter()
                .map(|lane| lane.lane.id.clone())
                .collect(),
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
}

fn region_of(point: GraphPoint) -> [i32; 2] {
    let region_meters = f64::from(crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE);
    [
        (point.x / region_meters).floor() as i32,
        (point.z / region_meters).floor() as i32,
    ]
}

fn lane_length(lane: &GraphLane) -> f64 {
    lane.points
        .windows(2)
        .map(|pair| (pair[1].x - pair[0].x).hypot(pair[1].z - pair[0].z))
        .sum()
}

/// Сегменты: цепочки полос вне узлов, где каждая связь `continue` единственная
/// в обе стороны; цепочка режется на границе региона-владельца.
fn add_segments_and_regions(graph: &mut LaneGraph) {
    const UNKNOWN: usize = usize::MAX;
    let index_of = graph
        .lanes
        .iter()
        .enumerate()
        .map(|(index, lane)| (lane.id.as_str(), index))
        .collect::<BTreeMap<_, _>>();
    let lookup = |id: &str| index_of.get(id).copied().unwrap_or(UNKNOWN);
    // Lanes in ID order: segment heads and region lists keep this order.
    let order = index_of.values().copied().collect::<Vec<_>>();
    let lanes = &graph.lanes;
    let mut node_of = vec![None::<&str>; lanes.len()];
    for node in &graph.intersections {
        for lane_id in &node.lane_ids {
            if let Some(&index) = index_of.get(lane_id.as_str()) {
                node_of[index] = Some(node.id.as_str());
            }
        }
    }
    let mut successors = vec![Vec::<usize>::new(); lanes.len()];
    let mut predecessors = vec![Vec::<usize>::new(); lanes.len()];
    for connection in &graph.connections {
        if connection.kind != GraphConnectionKind::Continue {
            continue;
        }
        let (from, to) = (lookup(&connection.from_lane), lookup(&connection.to_lane));
        if from != UNKNOWN {
            successors[from].push(to);
        }
        if to != UNKNOWN {
            predecessors[to].push(from);
        }
    }
    let chained_next = |id: usize| -> Option<usize> {
        if node_of[id].is_some() {
            return None;
        }
        let [next] = successors[id].as_slice() else {
            return None;
        };
        if *next == UNKNOWN {
            return None;
        }
        let [previous] = predecessors[*next].as_slice() else {
            return None;
        };
        (*previous == id && node_of[*next].is_none() && lanes[id].region == lanes[*next].region)
            .then_some(*next)
    };
    let mut has_chained_previous = vec![false; lanes.len()];
    for &id in &order {
        if let Some(next) = chained_next(id) {
            has_chained_previous[next] = true;
        }
    }
    let free_lanes = order
        .iter()
        .copied()
        .filter(|&id| node_of[id].is_none())
        .collect::<Vec<_>>();
    // Кольца без узлов не имеют головы: их обходим с наименьшего ID.
    let heads = free_lanes
        .iter()
        .copied()
        .filter(|&id| !has_chained_previous[id])
        .chain(free_lanes.iter().copied());
    let mut visited = vec![false; lanes.len()];
    let mut segments = Vec::new();
    let neighbor_node = |ids: &[usize]| {
        ids.iter()
            .filter(|&&id| id != UNKNOWN)
            .filter_map(|&id| node_of[id])
            .min()
            .map(str::to_owned)
    };
    for head in heads {
        if std::mem::replace(&mut visited[head], true) {
            continue;
        }
        let mut chain = vec![head];
        let mut current = head;
        while let Some(next) = chained_next(current) {
            if std::mem::replace(&mut visited[next], true) {
                break;
            }
            chain.push(next);
            current = next;
        }
        let first = chain[0];
        let last = chain[chain.len() - 1];
        segments.push(LaneSegment {
            id: format!("seg:{}", lanes[first].id),
            lane_ids: chain.iter().map(|&id| lanes[id].id.clone()).collect(),
            region: lanes[first].region,
            from_node: neighbor_node(&predecessors[first]),
            to_node: neighbor_node(&successors[last]),
            length_meters: chain.iter().map(|&id| lane_length(&lanes[id])).sum(),
        });
    }
    segments.sort_by(|first, second| first.id.cmp(&second.id));

    let mut regions = BTreeMap::<[i32; 2], (Vec<String>, Vec<String>)>::new();
    for &id in &order {
        regions
            .entry(lanes[id].region)
            .or_default()
            .0
            .push(lanes[id].id.clone());
    }
    for segment in &segments {
        let ids = &mut regions.entry(segment.region).or_default().1;
        if ids.last() != Some(&segment.id) {
            ids.push(segment.id.clone());
        }
    }
    let portals = graph
        .connections
        .iter()
        .filter(|connection| connection.kind == GraphConnectionKind::Continue)
        .filter_map(|connection| {
            let from = &lanes[index_of.get(connection.from_lane.as_str()).copied()?];
            let to = &lanes[index_of.get(connection.to_lane.as_str()).copied()?];
            let point = *from.points.last()?;
            (from.region != to.region).then(|| LanePortal {
                from_lane: from.id.clone(),
                to_lane: to.id.clone(),
                from_region: from.region,
                to_region: to.region,
                point,
            })
        })
        .collect();
    graph.regions = regions
        .into_iter()
        .map(|(region, (lane_ids, segment_ids))| LaneRegion {
            x: region[0],
            z: region[1],
            lane_ids,
            segment_ids,
        })
        .collect();
    graph.portals = portals;
    graph.segments = segments;
}

pub fn build_lane_graph(roads: &[PlacedRoad]) -> Result<LaneGraph, WorldError> {
    build_lane_graph_with_controls(roads, &BTreeMap::new())
}

/// Сдвигает полосы склеенных кусков на равномерную раскладку. Связи уже
/// построены по каталожной геометрии, поэтому сдвиг меняет только точки.
fn apply_lane_layouts(lanes: &[LaneGeometry], layouts: &LaneLayouts, graph: &mut LaneGraph) {
    if layouts.is_empty() {
        return;
    }
    let meters = crate::constants::grid::METERS_PER_PIXEL;
    let by_id = lanes
        .iter()
        .map(|lane| (lane.lane.id.as_str(), lane))
        .collect::<BTreeMap<_, _>>();
    for lane in &mut graph.lanes {
        let Some(geometry) = by_id.get(lane.id.as_str()) else {
            continue;
        };
        let (Some(first), Some(last)) = (lane.points.first(), lane.points.last()) else {
            continue;
        };
        let base = i32::from(geometry.road.base_height);
        let offset = |point: &GraphPoint, height: i32| {
            layouts
                .offset_at(
                    &geometry.road,
                    (point.x / meters, point.z / meters),
                    base + height,
                )
                .unwrap_or_default()
        };
        let start = offset(first, geometry.from_height);
        let end = offset(last, geometry.to_height);
        if start == (0.0, 0.0) && end == (0.0, 0.0) {
            continue;
        }
        let total = lane
            .points
            .windows(2)
            .map(|pair| (pair[1].x - pair[0].x).hypot(pair[1].z - pair[0].z))
            .sum::<f64>();
        let mut travelled = 0.0;
        let mut previous = *first;
        for point in &mut lane.points {
            travelled += (point.x - previous.x).hypot(point.z - previous.z);
            previous = *point;
            let fraction = if total > f64::EPSILON {
                travelled / total
            } else {
                0.0
            };
            point.x += (start.0 + (end.0 - start.0) * fraction) * meters;
            point.z += (start.1 + (end.1 - start.1) * fraction) * meters;
        }
    }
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
    let clusters = compute_intersection_clusters(&roads)?;
    let mut restricted = BTreeSet::new();
    let lanes_by_road = lane_indices_by_road(&lanes);
    for cluster in &clusters {
        let cluster_lanes = cluster_lanes(&cluster.members, &lanes, &lanes_by_road);
        restricted.extend(restricted_cluster_turns(&cluster_lanes));
    }
    lanes.retain(|lane| !restricted.contains(&lane.lane.id));
    let merges = compute_road_merges(&roads)?;
    let taper_roads = merges
        .auxiliary_lanes
        .iter()
        .flat_map(|group| &group.seam_indices)
        .filter_map(|&index| {
            let seam = &merges.seams[index];
            ((seam.aux_start || seam.aux_end) && !seam.gore).then_some(&seam.second)
        })
        .collect::<BTreeSet<_>>();
    lanes.retain(|lane| !taper_roads.contains(&lane.road));
    let mut graph = LaneGraph {
        lanes: lanes.iter().map(|lane| lane.lane.clone()).collect(),
        ..LaneGraph::default()
    };
    add_continuations(&lanes, &mut graph)?;
    add_lane_changes(&lanes, &merges, &mut graph);
    intersection_graph(&clusters, &lanes, controls, &mut graph);
    apply_lane_layouts(&lanes, &compute_lane_layouts(&roads, &merges)?, &mut graph);
    graph.connections.sort_by(|first, second| {
        first
            .from_lane
            .cmp(&second.from_lane)
            .then_with(|| first.to_lane.cmp(&second.to_lane))
            .then_with(|| first.kind.cmp(&second.kind))
    });
    add_segments_and_regions(&mut graph);
    graph.conflicts.sort_by(|first, second| {
        first
            .cluster_id
            .cmp(&second.cluster_id)
            .then_with(|| first.first_lane.cmp(&second.first_lane))
            .then_with(|| first.second_lane.cmp(&second.second_lane))
            .then_with(|| first.point.x.total_cmp(&second.point.x))
            .then_with(|| first.point.z.total_cmp(&second.point.z))
    });
    Ok(graph)
}

pub trait IntersectionControl {
    fn can_reserve(
        &self,
        maneuver: &Maneuver,
        active_conflict_owners: &[usize],
        owner: usize,
        _tick: u64,
    ) -> bool;
    fn on_enter(&mut self, _maneuver: &Maneuver) {}
    fn on_exit(&mut self, _maneuver: &Maneuver) {}
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Maneuver {
    pub id: String,
    pub conflict_ids: Vec<usize>,
    pub priority: i32,
    pub wait_ticks: u64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Priority;

impl IntersectionControl for Priority {
    fn can_reserve(
        &self,
        maneuver: &Maneuver,
        active_conflict_owners: &[usize],
        owner: usize,
        _tick: u64,
    ) -> bool {
        maneuver.conflict_ids.iter().all(|zone| {
            active_conflict_owners
                .get(*zone)
                .is_some_and(|active_owner| *active_owner == usize::MAX || *active_owner == owner)
        })
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Signal;

impl IntersectionControl for Signal {
    fn can_reserve(
        &self,
        maneuver: &Maneuver,
        active_conflict_owners: &[usize],
        owner: usize,
        tick: u64,
    ) -> bool {
        Priority.can_reserve(maneuver, active_conflict_owners, owner, tick)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::road_catalog::RoadSide;
    use std::collections::BTreeMap;

    fn golden_digest(graph: &LaneGraph) -> String {
        let bytes = serde_json::to_vec(graph).unwrap();
        let hash = bytes.iter().fold(0xcbf29ce484222325_u64, |hash, byte| {
            (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
        });
        format!("{hash:016x}")
    }

    #[test]
    fn road_graph_goldens() {
        let cases = [
            (
                "straight-chain",
                vec![
                    road("core:street/straight", 0, 0, 0),
                    road("core:street/straight", 0, 1, 0),
                    road("core:street/straight", 0, 2, 0),
                ],
            ),
            ("diagonal-crossing", vec![road("core:street/x", 0, 0, 0)]),
            ("auxiliary-lane-weaving", {
                let mut roads = (0..3)
                    .map(|z| road("core:highway/straight", 0, z, 0))
                    .collect::<Vec<_>>();
                roads.extend((-1..=3).map(|z| road("core:ramp/straight", 1, z, 0)));
                roads
            }),
            (
                "M5-29-highway-parallel-ramp-split",
                vec![
                    road("core:highway/straight", 0, -1, 0),
                    road("core:highway/ramp_junction", 0, 2, 0),
                    road("core:ramp/straight", 0, 3, 0),
                    road("core:ramp/straight", 1, 3, 0),
                ],
            ),
            ("M5-31-highway-parallel-ramp-merge", {
                let mut roads = vec![
                    road("core:highway/straight", 0, -1, 0),
                    road("core:highway/ramp_junction", 0, 2, 0),
                    road("core:ramp/straight", 0, 3, 0),
                    road("core:ramp/straight", 1, 3, 0),
                ];
                for road in &mut roads {
                    road.flags |= super::ONEWAY_REVERSE;
                }
                roads
            }),
            (
                "M5-30-two-ramp-highway-fork",
                vec![
                    road("core:highway/t_ramp_main_through_00", 0, 0, 0),
                    road("core:highway/t_ramp_main_through_00", 0, 1, 4),
                ],
            ),
            (
                "M5-30-two-ramp-highway-merge",
                vec![
                    road("core:highway/t_ramp_minor_through_00", 0, 0, 0),
                    road("core:highway/t_ramp_minor_through_00", 0, 1, 4),
                ],
            ),
            ("transit-crosses-terminal-join-off", {
                let mut world = crate::world::ChunkWorld::new(
                    crate::world::WorldBounds {
                        min_x: -16,
                        min_z: -16,
                        max_x: 15,
                        max_z: 15,
                    },
                    crate::world::FlatSource::new().unwrap(),
                )
                .unwrap();
                let options = crate::roads::RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: false,
                    join: false,
                };
                world
                    .build_road_path_levels(&[(0, 3), (0, 0)], "transit", options)
                    .unwrap();
                world
                    .build_road_path_levels(&[(-3, 0), (3, 0)], "transit", options)
                    .unwrap();
                [
                    (-3, 0),
                    (-2, 0),
                    (-1, 0),
                    (0, 0),
                    (0, 1),
                    (0, 2),
                    (0, 3),
                    (1, 0),
                    (2, 0),
                    (3, 0),
                ]
                .into_iter()
                .flat_map(|(x, z)| world.road_pieces_at(x, z).unwrap())
                .collect()
            }),
            ("M5-19-bridge-corner-ramp-branch", {
                let mut world = crate::world::ChunkWorld::new(
                    crate::world::WorldBounds {
                        min_x: -16,
                        min_z: -16,
                        max_x: 15,
                        max_z: 15,
                    },
                    crate::world::FlatSource::new().unwrap(),
                )
                .unwrap();
                let options = crate::roads::RoadLevelOptions {
                    start_level: 1,
                    end_level: 1,
                    constant_height: true,
                    join: true,
                };
                world
                    .build_road_path_levels(&[(-3, 0), (0, 0), (0, 3)], "transit", options)
                    .unwrap();
                world
                    .build_road_path_levels(&[(0, 0), (3, 0)], "ramp", options)
                    .unwrap();
                [
                    (-3, 0),
                    (-2, 0),
                    (-1, 0),
                    (0, 0),
                    (0, 1),
                    (0, 2),
                    (0, 3),
                    (1, 0),
                    (2, 0),
                    (3, 0),
                ]
                .into_iter()
                .flat_map(|(x, z)| world.road_pieces_at(x, z).unwrap())
                .collect()
            }),
        ];
        let actual = cases
            .into_iter()
            .map(|(name, roads)| {
                let graph = build_lane_graph(&roads).unwrap();
                (name.to_owned(), golden_digest(&graph))
            })
            .collect::<BTreeMap<_, _>>();
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/road_graph_goldens.json");
        let existing: BTreeMap<String, String> =
            serde_json::from_str(include_str!("../tests/road_graph_goldens.json")).unwrap();

        if std::env::var("UPDATE_ROAD_GOLDENS").as_deref() == Ok("1") {
            for (name, digest) in &actual {
                if existing.get(name) != Some(digest) {
                    println!(
                        "{name}: {} -> {digest}",
                        existing.get(name).map_or("<missing>", String::as_str)
                    );
                }
            }
            for name in existing.keys().filter(|name| !actual.contains_key(*name)) {
                println!("{name}: removed");
            }
            std::fs::write(
                path,
                format!("{}\n", serde_json::to_string_pretty(&actual).unwrap()),
            )
            .unwrap();
        } else {
            assert_eq!(actual, existing, "road graph golden hashes changed");
        }
    }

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
    fn highway_ramp_t_branches_use_smooth_paths_in_both_directions() {
        let index = catalog().unwrap();
        let variants = [
            "core:highway/t_ramp_main_through_00",
            "core:highway/t_ramp_main_through_01",
            "core:highway/t_ramp_main_through_10",
            "core:highway/t_ramp_main_through_11",
            "core:highway/t_ramp_minor_through_00",
            "core:highway/t_ramp_minor_through_01",
            "core:highway/t_ramp_minor_through_10",
            "core:highway/t_ramp_minor_through_11",
        ];
        let mut branch_directions = BTreeSet::new();
        for id in variants {
            for rotation in 0..8 {
                let placement = road(id, 0, 0, rotation);
                let piece = definition(index, &placement).unwrap();
                let mut branch_paths = 0;
                for lane in piece
                    .lanes
                    .iter()
                    .filter(|lane| lane.lane_type == RoadLaneType::Drive)
                {
                    let from = piece
                        .connectors
                        .iter()
                        .find(|connector| connector.id == lane.from)
                        .unwrap();
                    let to = piece
                        .connectors
                        .iter()
                        .find(|connector| connector.id == lane.to)
                        .unwrap();
                    if !matches!(
                        (
                            from.signature.profile.as_str(),
                            to.signature.profile.as_str()
                        ),
                        ("highway", "ramp") | ("ramp", "highway")
                    ) {
                        continue;
                    }
                    branch_directions.insert(format!(
                        "{}->{}",
                        from.signature.profile, to.signature.profile
                    ));
                    let vertical = |side| matches!(side, RoadSide::North | RoadSide::South);
                    if vertical(from.side) == vertical(to.side) {
                        continue;
                    }
                    branch_paths += 1;
                    assert!(
                        lane.segments.len() >= 5,
                        "{id}, rotation {rotation}, lane {}",
                        lane.id
                    );
                    let mut points = Vec::new();
                    for segment in &lane.segments {
                        match segment {
                            RoadCurveSegment::Line { start, end } => {
                                if points.is_empty() {
                                    points.push((start.x, start.z));
                                }
                                points.push((end.x, end.z));
                            }
                        }
                    }
                    for triple in points.windows(3) {
                        let first = (triple[1].0 - triple[0].0, triple[1].1 - triple[0].1);
                        let second = (triple[2].0 - triple[1].0, triple[2].1 - triple[1].1);
                        let cosine = (first.0 * second.0 + first.1 * second.1)
                            / (first.0.hypot(first.1) * second.0.hypot(second.1));
                        assert!(
                            cosine > 0.5,
                            "{id}, rotation {rotation}, lane {} has a sharp kink",
                            lane.id
                        );
                    }
                }
                assert!(branch_paths > 0, "{id}, rotation {rotation}");
            }
        }
        assert_eq!(
            branch_directions,
            BTreeSet::from(["highway->ramp".to_string(), "ramp->highway".to_string()])
        );
    }

    #[test]
    fn highway_ramp_t_branch_graph_is_stable_when_road_order_changes() {
        for id in [
            "core:highway/t_ramp_main_through_00",
            "core:highway/t_ramp_minor_through_00",
        ] {
            let forward = [road(id, 0, 0, 0), road(id, 0, 1, 4)];
            let reversed = [road(id, 0, 1, 4), road(id, 0, 0, 0)];
            assert_eq!(
                build_lane_graph(&forward).unwrap(),
                build_lane_graph(&reversed).unwrap(),
                "{id}"
            );
        }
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
    fn reversing_a_ramp_reverses_its_graph_and_continuations() {
        let mut south = road("core:ramp/straight", 0, 0, 0);
        let mut north = road("core:ramp/straight", 0, 1, 0);
        let forward = build_lane_graph(&[south.clone(), north.clone()]).unwrap();
        let forward_connection = forward
            .connections
            .iter()
            .find(|connection| connection.kind == GraphConnectionKind::Continue)
            .expect("forward ramps must be connected");

        south.flags = ONEWAY_REVERSE;
        north.flags = ONEWAY_REVERSE;
        let reverse = build_lane_graph(&[south, north]).unwrap();
        let reverse_connection = reverse
            .connections
            .iter()
            .find(|connection| connection.kind == GraphConnectionKind::Continue)
            .expect("reversed ramps must be connected");
        assert_eq!(reverse_connection.from_lane, forward_connection.to_lane);
        assert_eq!(reverse_connection.to_lane, forward_connection.from_lane);
        for lane in &forward.lanes {
            let reversed = reverse
                .lanes
                .iter()
                .find(|other| other.id == lane.id)
                .unwrap();
            assert_eq!(reversed.points.first(), lane.points.last());
            assert_eq!(reversed.points.last(), lane.points.first());
        }
    }

    #[test]
    fn reversing_ramp_shapes_reverses_lane_geometry() {
        for id in [
            "core:ramp/straight",
            "core:ramp/turn_90",
            "core:ramp/diag",
            "core:ramp/diag_in",
            "core:ramp/slope",
        ] {
            for rotation in 0..4 {
                let mut placement = road(id, 0, 0, rotation);
                let shape = definition(catalog().unwrap(), &placement).unwrap();
                let forward = lane_geometry(&placement, shape).unwrap();
                assert!(!forward.is_empty(), "{id} rotation {rotation}");
                placement.flags = ONEWAY_REVERSE;
                let reversed = lane_geometry(&placement, shape).unwrap();
                for lane in &forward {
                    let other = reversed
                        .iter()
                        .find(|other| other.lane.id == lane.lane.id)
                        .unwrap();
                    assert_eq!(other.lane.points.first(), lane.lane.points.last());
                    assert_eq!(other.lane.points.last(), lane.lane.points.first());
                }
            }
        }
    }

    #[test]
    fn reversing_a_mixed_ramp_junction_does_not_reverse_street_lanes() {
        let mut junction = road("core:ramp/x_street_00", 0, 0, 0);
        let piece = definition(catalog().unwrap(), &junction).unwrap();
        let street_lanes = piece
            .lanes
            .iter()
            .filter(|lane| {
                [&lane.from, &lane.to].iter().all(|id| {
                    piece.connectors.iter().any(|connector| {
                        &connector.id == *id && connector.signature.profile == "street"
                    })
                })
            })
            .map(|lane| lane_id(&junction, &lane.id))
            .collect::<BTreeSet<_>>();
        assert!(!street_lanes.is_empty());
        let forward = lane_geometry(&junction, piece).unwrap();
        junction.flags = ONEWAY_REVERSE;
        let reversed = lane_geometry(&junction, piece).unwrap();
        for lane in forward
            .iter()
            .filter(|lane| street_lanes.contains(&lane.lane.id))
        {
            let other = reversed
                .iter()
                .find(|other| other.lane.id == lane.lane.id)
                .unwrap();
            assert_eq!(other.lane.points, lane.lane.points);
        }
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
    fn matching_slopes_allow_lane_changes_only_in_the_same_direction() {
        let first = road("core:highway/slope", 0, 0, 0);
        let mut second = road("core:highway/slope", 1, 0, 0);
        let cross_road_changes = |roads: &[PlacedRoad]| {
            let first_id = lane_id(&roads[0], "");
            let second_id = lane_id(&roads[1], "");
            build_lane_graph(roads)
                .unwrap()
                .connections
                .into_iter()
                .filter(|connection| {
                    connection.kind == GraphConnectionKind::LaneChange
                        && connection.from_lane.starts_with(&first_id)
                        && connection.to_lane.starts_with(&second_id)
                })
                .count()
        };
        assert!(cross_road_changes(&[first.clone(), second.clone()]) > 0);
        second.flags |= ONEWAY_REVERSE;
        assert_eq!(cross_road_changes(&[first, second]), 0);
    }

    #[test]
    fn opposing_highways_keep_traffic_separate() {
        let first = road("core:highway/straight", 0, 0, 0);
        let mut second = road("core:highway/straight", 1, 0, 0);
        second.flags = ONEWAY_REVERSE;
        let graph = build_lane_graph(&[first, second]).unwrap();
        let first_id = "@0,0,0,0,0:";
        let second_id = "@1,0,0,0,0:";
        assert!(graph.connections.iter().all(|connection| {
            !((connection.from_lane.contains(first_id) && connection.to_lane.contains(second_id))
                || (connection.from_lane.contains(second_id)
                    && connection.to_lane.contains(first_id)))
        }));
    }

    #[test]
    fn glued_highway_lanes_are_evenly_spaced_in_the_graph() {
        let roads = [
            road("core:highway/straight", 0, 0, 0),
            road("core:highway/straight", 1, 0, 0),
        ];
        let graph = build_lane_graph(&roads).unwrap();
        let mut positions = graph
            .lanes
            .iter()
            .filter(|lane| {
                let first = lane.points[0];
                let last = lane.points[lane.points.len() - 1];
                (first.x - last.x).abs() < 1e-9
            })
            .map(|lane| lane.points[0].x)
            .collect::<Vec<_>>();
        positions.sort_by(f64::total_cmp);
        assert_eq!(positions.len(), 4);
        let pitch = positions[1] - positions[0];
        assert!(
            pitch
                > f64::from(crate::constants::roads::LANE_WIDTH_PIXELS)
                    * crate::constants::grid::METERS_PER_PIXEL
        );
        for pair in positions.windows(2) {
            assert!((pair[1] - pair[0] - pitch).abs() < 1e-9, "{positions:?}");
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
    fn region_owned_lanes_meet_through_connection_portals() {
        let graph = build_lane_graph(&[
            road("core:street/straight", 63, 0, 1),
            road("core:street/straight", 64, 0, 1),
        ])
        .unwrap();
        let region_of_lane = |id: &str| {
            graph
                .lanes
                .iter()
                .find(|lane| lane.id == id)
                .map(|lane| lane.region)
                .unwrap()
        };
        assert_eq!(graph.portals.len(), 2);
        for portal in &graph.portals {
            assert_eq!(region_of_lane(&portal.from_lane), portal.from_region);
            assert_eq!(region_of_lane(&portal.to_lane), portal.to_region);
            assert_ne!(portal.from_region, portal.to_region);
        }
        assert!(graph
            .segments
            .iter()
            .all(|segment| segment.lane_ids.len() == 1));
        let view = graph.region_view([1, 0]);
        assert!(view.lanes.iter().all(|lane| lane.region == [1, 0]));
        assert_eq!(view.portals.len(), 2);
        assert_eq!(view.regions.len(), 1);
    }

    #[test]
    fn segments_chain_lanes_between_intersection_nodes() {
        let free = build_lane_graph(&[
            road("core:street/straight", 0, 0, 0),
            road("core:street/straight", 0, 1, 0),
            road("core:street/straight", 0, 2, 0),
        ])
        .unwrap();
        assert_eq!(free.segments.len(), 2);
        assert!(free.segments.iter().all(|segment| {
            segment.lane_ids.len() == 3
                && segment.from_node.is_none()
                && segment.to_node.is_none()
                && segment.length_meters
                    >= 3.0 * f64::from(crate::constants::grid::METERS_PER_TILE) - 1e-9
        }));

        let junction = build_lane_graph(&[
            road("core:street/straight", 0, -1, 0),
            road("core:street/x", 0, 0, 0),
            road("core:street/straight", 0, 1, 0),
        ])
        .unwrap();
        let node = &junction.intersections[0];
        assert!(!node.lane_ids.is_empty());
        assert!(junction.segments.iter().all(|segment| {
            segment
                .lane_ids
                .iter()
                .all(|lane_id| !node.lane_ids.contains(lane_id))
        }));
        assert_eq!(
            junction
                .segments
                .iter()
                .filter(|segment| segment.to_node.as_ref() == Some(&node.id))
                .count(),
            2
        );
        assert_eq!(
            junction
                .segments
                .iter()
                .filter(|segment| segment.from_node.as_ref() == Some(&node.id))
                .count(),
            2
        );
    }

    fn lanes_named<'a>(graph: &'a LaneGraph, catalog_lane: &str) -> Vec<&'a GraphLane> {
        let suffix = format!(":{catalog_lane}");
        graph
            .lanes
            .iter()
            .filter(|lane| lane.id.ends_with(&suffix))
            .collect()
    }

    #[test]
    fn only_outer_lanes_of_an_approach_turn_at_an_intersection() {
        // В каталожном куске обе полосы односторонней улицы поворачивают в обе стороны:
        // lane_9/lane_13 налево с левой/правой полосы, lane_10/lane_14 направо.
        let single =
            build_lane_graph(&[road("core:regional/x_street_oneway_00", 0, 0, 0)]).unwrap();
        assert_eq!(lanes_named(&single, "lane_9").len(), 1);
        assert_eq!(lanes_named(&single, "lane_14").len(), 1);
        assert!(lanes_named(&single, "lane_10").is_empty());
        assert!(lanes_named(&single, "lane_13").is_empty());
        // Регион с одной полосой в каждую сторону сохраняет оба поворота.
        assert_eq!(lanes_named(&single, "lane_1").len(), 1);
        assert_eq!(lanes_named(&single, "lane_2").len(), 1);

        let group = build_lane_graph(
            &(0..3)
                .map(|x| road("core:regional/x_street_oneway_00", x, 0, 1))
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let left = lanes_named(&group, "lane_9");
        let right = lanes_named(&group, "lane_14");
        assert_eq!(left.len(), 1);
        assert_eq!(right.len(), 1);
        let tile_x = |lane: &GraphLane| lane.id.split(['@', ',']).nth(1).unwrap().to_owned();
        assert_ne!(
            tile_x(left[0]),
            tile_x(right[0]),
            "left and right turns must come from opposite edges of the group"
        );
        assert!(lanes_named(&group, "lane_10").is_empty());
        assert!(lanes_named(&group, "lane_13").is_empty());
    }

    #[test]
    fn highway_exit_leaves_only_from_the_rightmost_lane() {
        let graph = build_lane_graph(&[
            road("core:highway/straight", 0, -1, 0),
            road("core:highway/side_join_ramp_00", 0, 0, 0),
            road("core:ramp/straight", 1, 0, 1),
        ])
        .unwrap();
        assert!(lanes_named(&graph, "lane_2")
            .iter()
            .all(|lane| !lane.road_id.contains("side_join")));
        let exit = lanes_named(&graph, "lane_5")
            .into_iter()
            .find(|lane| lane.road_id.contains("side_join"))
            .unwrap();
        assert!(graph.connections.iter().any(|connection| {
            connection.kind == GraphConnectionKind::Continue && connection.to_lane == exit.id
        }));
    }

    fn lane_changes_between(graph: &LaneGraph, from_x: i32, to_x: i32) -> usize {
        let from = format!("@{from_x},");
        let to = format!("@{to_x},");
        graph
            .connections
            .iter()
            .filter(|connection| {
                connection.kind == GraphConnectionKind::LaneChange
                    && connection.from_lane.contains(&from)
                    && connection.to_lane.contains(&to)
            })
            .count()
    }

    #[test]
    fn auxiliary_lane_changes_follow_their_own_ramp() {
        let layout = |ramp_z: std::ops::RangeInclusive<i32>| {
            let mut roads = (0..3)
                .map(|z| road("core:highway/straight", 0, z, 0))
                .collect::<Vec<_>>();
            roads.extend(ramp_z.map(|z| road("core:ramp/straight", 1, z, 0)));
            build_lane_graph(&roads).unwrap()
        };
        let acceleration = layout(-1..=2);
        assert!(lane_changes_between(&acceleration, 1, 0) > 0);
        assert_eq!(lane_changes_between(&acceleration, 0, 1), 0);
        let deceleration = layout(0..=3);
        assert!(lane_changes_between(&deceleration, 0, 1) > 0);
        assert_eq!(lane_changes_between(&deceleration, 1, 0), 0);
        let weaving = layout(-1..=3);
        assert!(lane_changes_between(&weaving, 0, 1) > 0);
        assert!(lane_changes_between(&weaving, 1, 0) > 0);
    }

    #[test]
    fn reversed_auxiliary_lane_keeps_exit_and_entry_directions() {
        let layout = |ramp_z: std::ops::RangeInclusive<i32>| {
            let mut roads = (0..3)
                .map(|z| road("core:highway/straight", 0, z, 0))
                .collect::<Vec<_>>();
            roads.extend(ramp_z.map(|z| road("core:ramp/straight", -1, z, 0)));
            for road in &mut roads {
                road.flags = ONEWAY_REVERSE;
            }
            build_lane_graph(&roads).unwrap()
        };
        let exit = layout(-1..=2);
        assert!(lane_changes_between(&exit, 0, -1) > 0);
        assert_eq!(lane_changes_between(&exit, -1, 0), 0);
        let entry = layout(0..=3);
        assert!(lane_changes_between(&entry, -1, 0) > 0);
        assert_eq!(lane_changes_between(&entry, 0, -1), 0);
    }

    #[test]
    fn merged_diagonal_halves_allow_lane_changes() {
        let mut reversed = road("core:highway/diag", 0, 0, 2);
        reversed.flags = ONEWAY_REVERSE;
        let first = road("core:highway/diag", 0, 0, 0);
        let graph = build_lane_graph(&[first.clone(), reversed.clone()]).unwrap();
        let first_ids = lane_id(&first, "");
        let second_ids = lane_id(&reversed, "");
        assert!(graph.connections.iter().any(|connection| {
            connection.kind == GraphConnectionKind::LaneChange
                && connection.from_lane.starts_with(&first_ids)
                && connection.to_lane.starts_with(&second_ids)
        }));
        assert!(graph.connections.iter().any(|connection| {
            connection.kind == GraphConnectionKind::LaneChange
                && connection.from_lane.starts_with(&second_ids)
                && connection.to_lane.starts_with(&first_ids)
        }));
    }

    #[test]
    fn priority_control_reserves_only_unoccupied_conflicts() {
        let maneuver = Maneuver {
            id: "m".into(),
            conflict_ids: vec![0],
            priority: 1,
            wait_ticks: 0,
        };
        assert!(Priority.can_reserve(&maneuver, &[usize::MAX], 0, 0));
        assert!(!Priority.can_reserve(&maneuver, &[1], 0, 0));
    }

    #[test]
    fn signal_stub_implements_the_intersection_control_contract() {
        let maneuver = Maneuver {
            id: "m".into(),
            conflict_ids: vec![0],
            priority: 1,
            wait_ticks: 0,
        };
        assert!(Signal.can_reserve(&maneuver, &[usize::MAX], 0, 0));
        assert!(!Signal.can_reserve(&maneuver, &[1], 0, 0));
        Signal.on_enter(&maneuver);
        Signal.on_exit(&maneuver);
    }
}
