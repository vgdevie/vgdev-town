use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::hash::{Hash, Hasher};

use serde::Serialize;

mod cell_times;
mod city;
mod routing;
mod transit;
mod warm_start;
pub(crate) use cell_times::{cell_of, Cell};
use city::{Arrival, CityDemand, PendingCityTrip};
use routing::{RoutePlanner, RouteSearchMetrics};
use transit::TransitDemand;
use wasm_bindgen::prelude::*;

use crate::constants::{roads, traffic as traffic_constants};
use crate::road_catalog::RoadLaneType;
use crate::roads::{
    GraphConnectionKind, GraphLane, GraphPoint, IntersectionControl, LaneGraph, Maneuver, Priority,
    Signal,
};

const NO_AGENT: usize = usize::MAX;
const NO_ZONE: usize = usize::MAX;
const NO_LANE: u32 = u32::MAX;
const TRAFFIC_SAVE_MAGIC: &[u8; 4] = b"VGTF";

fn push_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn push_u64(bytes: &mut Vec<u8>, value: u64) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn push_f64(bytes: &mut Vec<u8>, value: f64) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn take_u32(bytes: &[u8], offset: &mut usize) -> Option<u32> {
    let end = (*offset).checked_add(4)?;
    let value = u32::from_le_bytes(bytes.get(*offset..end)?.try_into().ok()?);
    *offset = end;
    Some(value)
}

fn take_u64(bytes: &[u8], offset: &mut usize) -> Option<u64> {
    let end = (*offset).checked_add(8)?;
    let value = u64::from_le_bytes(bytes.get(*offset..end)?.try_into().ok()?);
    *offset = end;
    Some(value)
}

fn take_f64(bytes: &[u8], offset: &mut usize) -> Option<f64> {
    let end = (*offset).checked_add(8)?;
    let value = f64::from_le_bytes(bytes.get(*offset..end)?.try_into().ok()?);
    *offset = end;
    Some(value)
}

#[inline]
pub(crate) fn diagnostic_now_ms() -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        #[wasm_bindgen]
        extern "C" {
            #[wasm_bindgen(js_namespace = performance, js_name = now)]
            fn performance_now() -> f64;
        }
        performance_now()
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        static ORIGIN: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        ORIGIN
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_secs_f64()
            * 1000.0
    }
}

fn daily_factor(curve: &[f64], time: f64) -> f64 {
    let hour = time * curve.len() as f64 / f64::from(traffic_constants::GAME_DAY_SECONDS);
    let index = hour.floor() as usize % curve.len();
    curve[index] + (curve[(index + 1) % curve.len()] - curve[index]) * hour.fract()
}

fn vehicle_from_mix(mix: &[f64; VehicleType::ALL.len()], mut sample: f64) -> VehicleType {
    mix.iter()
        .zip(VehicleType::ALL)
        .find_map(|(&share, vehicle)| {
            sample -= share;
            (sample < 0.0).then_some(vehicle)
        })
        .expect("vehicle mix sums to one")
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
#[repr(u8)]
pub enum VehicleType {
    CarA = 0,
    CarB = 1,
    Truck = 2,
    Bus = 3,
}

impl VehicleType {
    const ALL: [Self; 4] = [Self::CarA, Self::CarB, Self::Truck, Self::Bus];

    fn from_index(index: u32) -> Self {
        Self::ALL[index as usize % Self::ALL.len()]
    }

    fn length_meters(self) -> f64 {
        match self {
            Self::CarA => traffic_constants::vehicles::car_a::LENGTH_METERS,
            Self::CarB => traffic_constants::vehicles::car_b::LENGTH_METERS,
            Self::Truck => f64::from(traffic_constants::vehicles::truck::LENGTH_METERS),
            Self::Bus => f64::from(traffic_constants::vehicles::bus::LENGTH_METERS),
        }
    }

    fn max_speed_meters_per_second(self) -> f64 {
        let kmh = match self {
            Self::CarA => traffic_constants::vehicles::car_a::MAX_SPEED_KMH,
            Self::CarB => traffic_constants::vehicles::car_b::MAX_SPEED_KMH,
            Self::Truck => traffic_constants::vehicles::truck::MAX_SPEED_KMH,
            Self::Bus => traffic_constants::vehicles::bus::MAX_SPEED_KMH,
        };
        f64::from(kmh) * traffic_constants::METERS_PER_SECOND_PER_KMH
    }

    fn index(self) -> usize {
        self as usize
    }

    fn debug_name(self) -> &'static str {
        match self {
            Self::CarA => "car_a",
            Self::CarB => "car_b",
            Self::Truck => "truck",
            Self::Bus => "bus",
        }
    }

    fn type_index(self) -> f64 {
        let index = match self {
            Self::CarA => traffic_constants::vehicles::car_a::TYPE_INDEX,
            Self::CarB => traffic_constants::vehicles::car_b::TYPE_INDEX,
            Self::Truck => traffic_constants::vehicles::truck::TYPE_INDEX,
            Self::Bus => traffic_constants::vehicles::bus::TYPE_INDEX,
        };
        f64::from(index)
    }

    fn max_length_meters() -> f64 {
        Self::ALL
            .into_iter()
            .map(Self::length_meters)
            .fold(0.0, f64::max)
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum AgentState {
    Driving,
    WaitingForConflict,
    WaitingForMerge,
}

#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentStopReason {
    #[default]
    None,
    IntersectionWait,
    ConflictZone,
    MergeWait,
    NoRoute,
    ZoneEdge,
    ClosedLane,
    Queue,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
pub struct TrafficStopReasonCounts {
    pub intersection_wait: usize,
    pub conflict_zone: usize,
    pub merge_wait: usize,
    pub no_route: usize,
    pub zone_edge: usize,
    pub closed_lane: usize,
    pub queue: usize,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct TrafficTickStats {
    pub trip_generation_ms: f64,
    pub route_queue_ms: f64,
    pub ordering_ms: f64,
    pub lane_changes_ms: f64,
    pub movement_ms: f64,
    pub intersections_ms: f64,
    pub frame_build_ms: f64,
    pub tick_ms_avg: f64,
    pub tick_ms_max: f64,
    pub ticks: u64,
    pub trip_generation_ms_max: f64,
    pub route_queue_ms_max: f64,
    pub ordering_ms_max: f64,
    pub lane_changes_ms_max: f64,
    pub movement_ms_max: f64,
    pub intersections_ms_max: f64,
    pub frame_build_ms_max: f64,
    pub route_searches: u64,
    pub route_search_ms: f64,
    pub route_search_ms_max: f64,
    pub route_cache_hits: u64,
    pub route_cache_misses: u64,
    pub route_local_ms: f64,
    pub route_partial: u64,
    pub route_trees: usize,
    pub route_tree_bytes: usize,
    pub route_tree_builds: u64,
    pub route_tree_ms: f64,
    pub route_queue_len: usize,
    pub route_queue_wait_s_max: f64,
    pub trips_waiting_route: usize,
    pub route_nodes_expanded: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq, Serialize)]
pub struct MergeMetrics {
    pub completed: u64,
    pub elapsed_ticks: u64,
    pub stops: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
pub struct TrafficDebugCounters {
    pub active_vehicles: usize,
    pub stuck_vehicles: usize,
    pub stuck_reroutes: u64,
    pub stuck_removals: u64,
    pub removed_lane_agents: u64,
    pub trips_per_minute: usize,
    pub simulation_tick: u64,
    pub stop_reasons: TrafficStopReasonCounts,
    pub traffic_restore_reason: &'static str,
    pub micro_agents: usize,
    pub meso_agents: usize,
    pub aggregate_agents: usize,
    pub transitions_micro_to_meso: u64,
    pub transitions_meso_to_micro: u64,
}

#[derive(Clone, Debug)]
struct MesoQueueEntry {
    vehicle_id: u64,
    vehicle_type: VehicleType,
    route: Vec<u32>,
    route_step: u32,
    destination_lane: u32,
    scheduled_trip: bool,
    elapsed_seconds: f64,
}

pub trait FlowLevel {
    fn deposit(&mut self, vehicle_type: VehicleType) -> Result<(), TrafficError>;
    fn withdraw(&mut self, vehicle_type: VehicleType) -> bool;
    fn balance(&self) -> [u64; 4];
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StubFlowLevel {
    balance: [u64; 4],
}

impl FlowLevel for StubFlowLevel {
    fn deposit(&mut self, vehicle_type: VehicleType) -> Result<(), TrafficError> {
        let balance = &mut self.balance[vehicle_type.index()];
        *balance = balance
            .checked_add(1)
            .ok_or(TrafficError::FlowBalanceOverflow)?;
        Ok(())
    }

    fn withdraw(&mut self, vehicle_type: VehicleType) -> bool {
        let balance = &mut self.balance[vehicle_type.index()];
        if *balance == 0 {
            return false;
        }
        *balance -= 1;
        true
    }

    fn balance(&self) -> [u64; 4] {
        self.balance
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TrafficError {
    InvalidGraph,
    InvalidTimeDelta,
    InvalidTimeScale,
    InvalidTripIntensity,
    InvalidInterpolation,
    InvalidAgentCapacity,
    InvalidTrafficState,
    FlowBalanceOverflow,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TrafficRestoreReason {
    Restored,
    Missing,
    VersionMismatch,
    NetworkMismatch,
    Invalid,
}

impl std::fmt::Display for TrafficError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::InvalidGraph => "lane graph contains invalid geometry or speed",
            Self::InvalidTimeDelta => {
                "elapsed time must be finite, non-negative and fit the fixed-step budget"
            }
            Self::InvalidTimeScale => "time scale must be 0, 1, 2, or 4",
            Self::InvalidTripIntensity => "trip intensity must be finite and between 0 and 5",
            Self::InvalidInterpolation => "interpolation alpha must be between 0 and 1",
            Self::InvalidAgentCapacity => "agent capacity exceeds the supported index range",
            Self::InvalidTrafficState => "invalid traffic save state",
            Self::FlowBalanceOverflow => "flow-level vehicle balance overflow",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for TrafficError {}

pub(crate) fn validate_controls(scale: u32, intensity: f64) -> Result<(), TrafficError> {
    if scale != 0 && !traffic_constants::TIME_SCALES.contains(&(scale as i32)) {
        return Err(TrafficError::InvalidTimeScale);
    }
    if !intensity.is_finite()
        || intensity < f64::from(traffic_constants::trip_intensity::MIN_MULTIPLIER)
        || intensity > f64::from(traffic_constants::trip_intensity::MAX_MULTIPLIER)
    {
        return Err(TrafficError::InvalidTripIntensity);
    }
    Ok(())
}

struct SimLane {
    id: String,
    profile: String,
    region: [i32; 2],
    segment_index: usize,
    congestion_speed_ratio: f64,
    priority: i32,
    speed_limit_meters_per_second: f64,
    drivable: bool,
    closed: bool,
    points: Vec<GraphPoint>,
    distances: Vec<f64>,
    turn_distances: Vec<f64>,
    length_meters: f64,
}

struct SimSegment {
    id: String,
    lane_indices: Vec<usize>,
    length_meters: f64,
    speed_ratio: f64,
    density_vehicles_per_lane_km: f64,
    vehicle_count: usize,
    sample_speed_ratio_sum: f64,
    sample_vehicle_count: usize,
    sample_occupied_meters: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CongestionSegmentData {
    pub id: String,
    pub speed_ratio: f64,
    pub density_vehicles_per_lane_km: f64,
    pub vehicle_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectedVehicleDebugData {
    pub vehicle_type: &'static str,
    pub stuck_time_seconds: f64,
    pub current_lane_id: String,
    pub current_goal: Option<String>,
    pub route: Vec<String>,
}

#[derive(Clone, Copy)]
struct RouteRequest {
    queued_tick: u64,
    work: RouteWork,
    lookup_counted: bool,
}

#[derive(Clone, Copy)]
enum RouteWork {
    Reroute {
        slot: usize,
        vehicle_id: u64,
        congestion_only: bool,
    },
    City(PendingCityTrip),
}

#[derive(Clone, Copy)]
struct MergeEnd {
    lane: usize,
    distance: f64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum IntersectionControlKind {
    Priority,
    Signal,
}

struct SimManeuver {
    lane: usize,
    cluster_id: String,
    zones: Vec<usize>,
    maneuver: Maneuver,
    entry_distance: f64,
    exit_distance: f64,
    incoming: [f64; 2],
    approach: [f64; 2],
    left_turn: bool,
    control: IntersectionControlKind,
}

#[derive(Clone, Copy)]
struct FrameEntry {
    vehicle_id: u64,
    values: [f64; traffic_constants::VEHICLE_FRAME_COMPONENTS as usize],
}

struct FrameBuffer {
    tick: u64,
    entries: Vec<FrameEntry>,
}

impl FrameBuffer {
    fn with_capacity(capacity: usize) -> Self {
        Self {
            tick: 0,
            entries: Vec::with_capacity(capacity),
        }
    }
}

pub struct TrafficSimulation {
    lanes: Vec<SimLane>,
    maneuvers: Vec<SimManeuver>,
    lane_maneuvers: Vec<Vec<usize>>,
    next_lanes: Vec<Vec<u32>>,
    lateral_lanes: Vec<Vec<u32>>,
    segments: Vec<SimSegment>,
    route_planner: RoutePlanner,
    straight_lanes: Vec<Option<u32>>,
    previous_straight_lanes: Vec<Option<u32>>,
    merge_ends: Vec<Option<MergeEnd>>,
    conflict_owners: Vec<usize>,
    conflict_pairs: Vec<[usize; 2]>,
    conflict_points: Vec<GraphPoint>,
    active_regions: BTreeSet<[i32; 2]>,
    meso_queues: Vec<Vec<MesoQueueEntry>>,
    meso_credit: Vec<f64>,
    meso_elapsed_seconds: f64,
    transitions_micro_to_meso: u64,
    transitions_meso_to_micro: u64,
    transit: TransitDemand,
    city: CityDemand,
    flow_level: Box<dyn FlowLevel>,
    capacity: usize,
    active: Vec<bool>,
    lane_id: Vec<u32>,
    pos_on_lane: Vec<f64>,
    speed: Vec<f64>,
    accel: Vec<f64>,
    vehicle_type: Vec<VehicleType>,
    driver_bias: Vec<f64>,
    route_id: Vec<u32>,
    route_step: Vec<u32>,
    destination_lane: Vec<u32>,
    scheduled_trip: Vec<bool>,
    route_pending: Vec<bool>,
    congestion_reroute_requested: Vec<bool>,
    target_lane: Vec<u32>,
    reroute_requested: Vec<bool>,
    merge_started: Vec<Option<u64>>,
    merge_metrics: MergeMetrics,
    state: Vec<AgentState>,
    stop_reason: Vec<AgentStopReason>,
    stuck_time: Vec<f64>,
    stuck_reroute_attempted: Vec<bool>,
    debug_counters: TrafficDebugCounters,
    active_maneuver: Vec<usize>,
    maneuver_clearance_remaining: Vec<f64>,
    wait_ticks: Vec<u64>,
    vehicle_ids: Vec<u64>,
    routes: Vec<Vec<u32>>,
    route_requests: VecDeque<RouteRequest>,
    trip_departure_ticks: VecDeque<u64>,
    route_refusals: usize,
    free_slots: Vec<usize>,
    spawn_positions: Vec<f64>,
    spawn_needs_rescan: Vec<bool>,
    sorted_agents: Vec<usize>,
    leader_by_lane: Vec<usize>,
    tail_by_lane: Vec<usize>,
    leader_of_agent: Vec<usize>,
    follower_of_agent: Vec<usize>,
    frames: [FrameBuffer; 2],
    current_frame: usize,
    tick: u64,
    congestion_sample_elapsed: f64,
    congestion_epoch: u64,
    route_tree_generation: Vec<u64>,
    random_state: u32,
    next_vehicle_id: u64,
    time_scale: u32,
    trip_intensity: f64,
    game_time_seconds: f64,
    accumulator_seconds: f64,
    origin: [f64; 3],
    tick_phase_ms_total: [f64; 7],
    tick_ms_total: f64,
    tick_ms_max: f64,
    tick_stats_count: u64,
    tick_phase_ms_max: [f64; 7],
    route_queue_wait_s_max: f64,
}

impl TrafficSimulation {
    pub fn new(graph: LaneGraph, seed: u32, capacity: usize) -> Result<Self, TrafficError> {
        Self::with_flow_level(graph, seed, capacity, Box::<StubFlowLevel>::default())
    }

    pub fn with_flow_level(
        graph: LaneGraph,
        seed: u32,
        capacity: usize,
        flow_level: Box<dyn FlowLevel>,
    ) -> Result<Self, TrafficError> {
        if capacity > u32::MAX as usize {
            return Err(TrafficError::InvalidAgentCapacity);
        }

        let cluster_controls = graph
            .intersections
            .iter()
            .map(|intersection| {
                let control = if intersection.control == "signal" {
                    IntersectionControlKind::Signal
                } else {
                    IntersectionControlKind::Priority
                };
                (intersection.id.clone(), control)
            })
            .collect::<BTreeMap<_, _>>();
        let mut lane_indices = BTreeMap::new();
        let mut lanes = Vec::with_capacity(graph.lanes.len());
        let mut active_regions = BTreeSet::new();
        for lane in graph.lanes {
            if lane.points.len() < 2
                || !lane.speed_kmh.is_finite()
                || lane.speed_kmh < 0.0
                || lane.points.iter().any(|point| {
                    !point.x.is_finite() || !point.y.is_finite() || !point.z.is_finite()
                })
            {
                return Err(TrafficError::InvalidGraph);
            }
            let index = lanes.len();
            lane_indices.insert(lane.id.clone(), index);
            active_regions.insert(lane.region);
            lanes.push(build_sim_lane(lane));
        }

        if lanes.len() > u32::MAX as usize {
            return Err(TrafficError::InvalidAgentCapacity);
        }

        let mut segments = Vec::with_capacity(graph.segments.len().max(lanes.len()));
        let mut lane_segment = vec![usize::MAX; lanes.len()];
        for segment in &graph.segments {
            let mut segment_lane_indices = Vec::with_capacity(segment.lane_ids.len());
            for lane_id in &segment.lane_ids {
                if let Some(&lane_index) = lane_indices.get(lane_id) {
                    if lane_segment[lane_index] == usize::MAX {
                        lane_segment[lane_index] = segments.len();
                        segment_lane_indices.push(lane_index);
                    }
                }
            }
            if segment_lane_indices.is_empty() {
                continue;
            }
            let length_meters =
                if segment.length_meters.is_finite() && segment.length_meters > f64::EPSILON {
                    segment.length_meters
                } else {
                    segment_lane_indices
                        .iter()
                        .map(|&lane_index| lanes[lane_index].length_meters)
                        .sum::<f64>()
                        / segment_lane_indices.len() as f64
                };
            segments.push(SimSegment {
                id: segment.id.clone(),
                lane_indices: segment_lane_indices,
                length_meters,
                speed_ratio: 1.0,
                density_vehicles_per_lane_km: 0.0,
                vehicle_count: 0,
                sample_speed_ratio_sum: 0.0,
                sample_vehicle_count: 0,
                sample_occupied_meters: 0.0,
            });
        }
        for (lane_index, segment_index) in lane_segment.iter_mut().enumerate() {
            if *segment_index == usize::MAX {
                *segment_index = segments.len();
                segments.push(SimSegment {
                    id: lanes[lane_index].id.clone(),
                    lane_indices: vec![lane_index],
                    length_meters: lanes[lane_index].length_meters,
                    speed_ratio: 1.0,
                    density_vehicles_per_lane_km: 0.0,
                    vehicle_count: 0,
                    sample_speed_ratio_sum: 0.0,
                    sample_vehicle_count: 0,
                    sample_occupied_meters: 0.0,
                });
            }
            lanes[lane_index].segment_index = *segment_index;
        }

        let mut next_lanes = vec![Vec::new(); lanes.len()];
        let mut lateral_lanes = vec![Vec::new(); lanes.len()];
        for connection in graph.connections {
            let (Some(&from), Some(&to)) = (
                lane_indices.get(&connection.from_lane),
                lane_indices.get(&connection.to_lane),
            ) else {
                continue;
            };
            if !lanes[from].drivable || !lanes[to].drivable {
                continue;
            }
            match connection.kind {
                GraphConnectionKind::Continue => next_lanes[from].push(to as u32),
                GraphConnectionKind::LaneChange if from != to => {
                    lateral_lanes[from].push(to as u32)
                }
                _ => {}
            }
        }
        for choices in next_lanes.iter_mut().chain(&mut lateral_lanes) {
            choices.sort_unstable();
            choices.dedup();
        }
        let straight_lanes = find_straight_lanes(&lanes, &next_lanes);
        let mut previous_straight_lanes = vec![None; lanes.len()];
        for (from, &to) in straight_lanes.iter().enumerate().rev() {
            if let Some(to) = to {
                previous_straight_lanes[to as usize] = Some(from as u32);
            }
        }
        let merge_ends = find_merge_ends(&lanes, &next_lanes, &lateral_lanes);

        let mut conflict_owners = Vec::with_capacity(graph.conflicts.len());
        let mut conflict_pairs = Vec::with_capacity(graph.conflicts.len());
        let mut zone_points = Vec::with_capacity(graph.conflicts.len());
        let mut maneuver_groups = vec![BTreeMap::<String, Vec<usize>>::new(); lanes.len()];
        for (zone, conflict) in graph.conflicts.iter().enumerate() {
            conflict_owners.push(NO_AGENT);
            zone_points.push(conflict.point);
            let first = lane_indices.get(&conflict.first_lane).copied();
            let second = lane_indices.get(&conflict.second_lane).copied();
            conflict_pairs.push([first.unwrap_or(NO_AGENT), second.unwrap_or(NO_AGENT)]);
            for lane_index in [first, second].into_iter().flatten() {
                maneuver_groups[lane_index]
                    .entry(conflict.cluster_id.clone())
                    .or_default()
                    .push(zone);
            }
        }

        let mut maneuvers = Vec::new();
        let mut lane_maneuvers = vec![Vec::new(); lanes.len()];
        for (lane_index, groups) in maneuver_groups.into_iter().enumerate() {
            for (cluster_id, mut zones) in groups {
                zones.sort_unstable_by(|first, second| {
                    let first_distance =
                        closest_distance_along_lane(&lanes[lane_index], zone_points[*first]);
                    let second_distance =
                        closest_distance_along_lane(&lanes[lane_index], zone_points[*second]);
                    first_distance
                        .total_cmp(&second_distance)
                        .then_with(|| first.cmp(second))
                });
                zones.dedup();
                let entry_distance = zones
                    .iter()
                    .map(|zone| closest_distance_along_lane(&lanes[lane_index], zone_points[*zone]))
                    .fold(f64::INFINITY, f64::min);
                let exit_distance = zones
                    .iter()
                    .map(|zone| closest_distance_along_lane(&lanes[lane_index], zone_points[*zone]))
                    .fold(0.0, f64::max);
                let incoming = direction_at_distance(&lanes[lane_index], entry_distance);
                let outgoing = direction_after_distance(&lanes[lane_index], exit_distance);
                let turn_sine = incoming[0] * outgoing[1] - incoming[1] * outgoing[0];
                let maneuver_index = maneuvers.len();
                let priority = lanes[lane_index].priority;
                let maneuver = Maneuver {
                    id: format!("{cluster_id}:{lane_index}"),
                    conflict_ids: zones.clone(),
                    priority,
                    wait_ticks: 0,
                };
                maneuvers.push(SimManeuver {
                    lane: lane_index,
                    cluster_id: cluster_id.clone(),
                    zones,
                    maneuver,
                    entry_distance,
                    exit_distance,
                    incoming,
                    approach: [lanes[lane_index].points[0].x, lanes[lane_index].points[0].z],
                    left_turn: turn_sine >= roads::LANE_TURN_MIN_SINE,
                    control: cluster_controls
                        .get(&cluster_id)
                        .copied()
                        .unwrap_or(IntersectionControlKind::Priority),
                });
                lane_maneuvers[lane_index].push(maneuver_index);
            }
        }

        let route_planner = RoutePlanner::new(
            &lanes,
            &next_lanes,
            &lateral_lanes,
            &lane_maneuvers,
            &maneuvers,
            &[],
        );
        let lane_count = lanes.len();
        let mut simulation = Self {
            lanes,
            maneuvers,
            lane_maneuvers,
            next_lanes,
            lateral_lanes,
            segments,
            route_planner,
            straight_lanes,
            previous_straight_lanes,
            merge_ends,
            conflict_owners,
            conflict_pairs,
            conflict_points: zone_points,
            active_regions,
            meso_queues: vec![Vec::new(); lane_count],
            meso_credit: vec![0.0; lane_count],
            meso_elapsed_seconds: 0.0,
            transitions_micro_to_meso: 0,
            transitions_meso_to_micro: 0,
            transit: TransitDemand::default(),
            city: CityDemand::default(),
            flow_level,
            capacity,
            active: vec![false; capacity],
            lane_id: vec![NO_LANE; capacity],
            pos_on_lane: vec![0.0; capacity],
            speed: vec![0.0; capacity],
            accel: vec![0.0; capacity],
            vehicle_type: vec![VehicleType::CarA; capacity],
            driver_bias: vec![0.0; capacity],
            route_id: (0..capacity).map(|index| index as u32).collect(),
            route_step: vec![0; capacity],
            destination_lane: vec![NO_LANE; capacity],
            scheduled_trip: vec![false; capacity],
            route_pending: vec![false; capacity],
            congestion_reroute_requested: vec![false; capacity],
            target_lane: vec![NO_LANE; capacity],
            reroute_requested: vec![false; capacity],
            merge_started: vec![None; capacity],
            merge_metrics: MergeMetrics::default(),
            state: vec![AgentState::Driving; capacity],
            stop_reason: vec![AgentStopReason::None; capacity],
            stuck_time: vec![0.0; capacity],
            stuck_reroute_attempted: vec![false; capacity],
            debug_counters: TrafficDebugCounters::default(),
            active_maneuver: vec![NO_ZONE; capacity],
            maneuver_clearance_remaining: vec![0.0; capacity],
            wait_ticks: vec![0; capacity],
            vehicle_ids: vec![0; capacity],
            routes: (0..capacity).map(|_| Vec::new()).collect(),
            route_requests: VecDeque::with_capacity(capacity),
            trip_departure_ticks: VecDeque::new(),
            route_refusals: 0,
            free_slots: (0..capacity).rev().collect(),
            spawn_positions: vec![0.0; lane_count],
            spawn_needs_rescan: vec![false; lane_count],
            sorted_agents: Vec::with_capacity(capacity),
            leader_by_lane: vec![NO_AGENT; lane_count],
            tail_by_lane: vec![NO_AGENT; lane_count],
            leader_of_agent: vec![NO_AGENT; capacity],
            follower_of_agent: vec![NO_AGENT; capacity],
            frames: [
                FrameBuffer::with_capacity(capacity),
                FrameBuffer::with_capacity(capacity),
            ],
            current_frame: 0,
            tick: 0,
            congestion_sample_elapsed: 0.0,
            congestion_epoch: 0,
            route_tree_generation: vec![0; capacity],
            random_state: seed,
            next_vehicle_id: 1,
            time_scale: traffic_constants::TIME_SCALES[0] as u32,
            trip_intensity: f64::from(traffic_constants::trip_intensity::DEFAULT_MULTIPLIER),
            game_time_seconds: f64::from(traffic_constants::GAME_DAY_SECONDS)
                * f64::from(traffic_constants::GAME_START_HOUR)
                / f64::from(traffic_constants::HOURS_PER_DAY),
            accumulator_seconds: 0.0,
            origin: [0.0; 3],
            tick_phase_ms_total: [0.0; 7],
            tick_ms_total: 0.0,
            tick_ms_max: 0.0,
            tick_stats_count: 0,
            tick_phase_ms_max: [0.0; 7],
            route_queue_wait_s_max: 0.0,
        };
        simulation.capture_frame();
        Ok(simulation)
    }

    pub(crate) fn road_graph_build_ms(&self) -> f64 {
        self.route_planner.build_ms
    }

    pub fn set_time_scale(&mut self, scale: u32) -> Result<(), TrafficError> {
        validate_controls(scale, self.trip_intensity)?;
        self.time_scale = scale;
        Ok(())
    }

    pub fn set_trip_intensity(&mut self, intensity: f64) -> Result<(), TrafficError> {
        validate_controls(self.time_scale, intensity)?;
        self.trip_intensity = intensity;
        Ok(())
    }

    pub fn set_active_regions(
        &mut self,
        regions: impl IntoIterator<Item = [i32; 2]>,
    ) -> Result<(), TrafficError> {
        self.update_active_regions(regions.into_iter().collect())
    }

    pub(crate) fn set_transit_regions(
        &mut self,
        regions: impl IntoIterator<Item = [i32; 2]>,
    ) -> Result<(), TrafficError> {
        let regions = regions.into_iter().collect();
        if self.active_regions != regions {
            self.update_active_regions(regions)?;
        }
        if !self.active_regions.is_empty() && self.warm_start_city_trips() {
            self.capture_frame();
        }
        Ok(())
    }

    fn collapse_agent_to_meso(&mut self, slot: usize) -> Result<(), TrafficError> {
        if !self.active[slot] {
            return Ok(());
        }
        let lane = self.lane_id[slot] as usize;
        let entry = MesoQueueEntry {
            vehicle_id: self.vehicle_ids[slot],
            vehicle_type: self.vehicle_type[slot],
            route: self.routes[slot].clone(),
            route_step: self.route_step[slot],
            destination_lane: self.destination_lane[slot],
            scheduled_trip: self.scheduled_trip[slot],
            elapsed_seconds: 0.0,
        };
        let scheduled_trip = entry.scheduled_trip;
        let vehicle_type = entry.vehicle_type;
        self.meso_queues[lane].push(entry);
        if !scheduled_trip {
            self.flow_level.deposit(vehicle_type)?;
        }
        self.unlink_agent(slot);
        self.release_agent_maneuver(slot);
        self.active[slot] = false;
        self.lane_id[slot] = NO_LANE;
        self.target_lane[slot] = NO_LANE;
        self.destination_lane[slot] = NO_LANE;
        self.route_pending[slot] = false;
        self.routes[slot].clear();
        self.stuck_reroute_attempted[slot] = false;
        self.free_slots.push(slot);
        self.transitions_micro_to_meso = self.transitions_micro_to_meso.saturating_add(1);
        Ok(())
    }

    fn materialize_meso_entry(
        &mut self,
        lane: usize,
        entry: MesoQueueEntry,
    ) -> Result<bool, TrafficError> {
        if self.free_slots.is_empty()
            || lane >= self.lanes.len()
            || !self.lanes[lane].drivable
            || self.lanes[lane].closed
            || !self.active_regions.contains(&self.lanes[lane].region)
        {
            return Ok(false);
        }
        if !entry.scheduled_trip && !self.flow_level.withdraw(entry.vehicle_type) {
            return Ok(false);
        }
        let vehicle_length = entry.vehicle_type.length_meters();
        let position = self.spawn_positions[lane]
            .min((self.lanes[lane].length_meters - vehicle_length / 2.0).max(0.0));
        let slot = self.free_slots.pop().expect("checked free slot");
        self.active[slot] = true;
        self.lane_id[slot] = lane as u32;
        self.pos_on_lane[slot] = position;
        self.speed[slot] = f64::from(self.lanes[lane].speed_limit_meters_per_second);
        self.accel[slot] = 0.0;
        self.vehicle_type[slot] = entry.vehicle_type;
        self.driver_bias[slot] = 0.0;
        self.route_id[slot] = slot as u32;
        self.route_step[slot] = entry.route_step;
        self.destination_lane[slot] = entry.destination_lane;
        self.scheduled_trip[slot] = entry.scheduled_trip;
        self.route_pending[slot] = false;
        self.congestion_reroute_requested[slot] = false;
        self.target_lane[slot] = NO_LANE;
        self.reroute_requested[slot] = false;
        self.merge_started[slot] = None;
        self.state[slot] = AgentState::Driving;
        self.stop_reason[slot] = AgentStopReason::None;
        self.stuck_time[slot] = 0.0;
        self.stuck_reroute_attempted[slot] = false;
        self.active_maneuver[slot] = NO_ZONE;
        self.maneuver_clearance_remaining[slot] = 0.0;
        self.wait_ticks[slot] = 0;
        self.vehicle_ids[slot] = entry.vehicle_id;
        self.routes[slot] = entry.route;
        if self.routes[slot].is_empty() {
            self.routes[slot].push(lane as u32);
            self.route_step[slot] = 0;
        }
        self.spawn_positions[lane] =
            position + vehicle_length + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
        self.register_agent_on_lane(slot, lane);
        self.transitions_meso_to_micro = self.transitions_meso_to_micro.saturating_add(1);
        Ok(true)
    }

    fn update_active_regions(&mut self, regions: BTreeSet<[i32; 2]>) -> Result<(), TrafficError> {
        let added = regions.difference(&self.active_regions).copied().collect();
        self.active_regions = regions;
        self.transit
            .update_entries(&self.active_regions, &self.lanes);
        for slot in 0..self.capacity {
            if self.active[slot] {
                let lane = self.lane_id[slot] as usize;
                if !self.active_regions.contains(&self.lanes[lane].region) {
                    self.collapse_agent_to_meso(slot)?;
                }
            }
        }
        for lane in 0..self.lanes.len() {
            if self.active_regions.contains(&self.lanes[lane].region)
                && self.lanes[lane].drivable
                && !self.lanes[lane].closed
                && self.lanes[lane].length_meters > 0.0
            {
                let entries = std::mem::take(&mut self.meso_queues[lane]);
                if self.trip_intensity == 0.0 {
                    self.meso_queues[lane] = entries;
                } else {
                    let mut retained = Vec::new();
                    for entry in entries {
                        if !self.materialize_meso_entry(lane, entry.clone())? {
                            retained.push(entry);
                        }
                    }
                    self.meso_queues[lane] = retained;
                }
                for vehicle_type in VehicleType::ALL {
                    while self.flow_level.balance()[vehicle_type.index()] > 0
                        && self.spawn_on_lane(vehicle_type, lane)
                    {
                        if !self.flow_level.withdraw(vehicle_type) {
                            break;
                        }
                    }
                }
            }
        }
        self.warm_start_transit(&added);
        self.queue_city_warm_start(&added);
        self.capture_frame();
        Ok(())
    }

    pub fn spawn_random(&mut self, count: usize) -> usize {
        let mut spawned = 0;
        for _ in 0..count {
            let start = if self.lanes.is_empty() {
                0
            } else {
                self.next_random() as usize % self.lanes.len()
            };
            let vehicle_type = VehicleType::from_index(self.next_random());
            let mut placed = false;
            for offset in 0..self.lanes.len() {
                let lane = (start + offset) % self.lanes.len();
                if self.spawn_on_lane(vehicle_type, lane) {
                    spawned += 1;
                    placed = true;
                    break;
                }
            }
            if !placed {
                break;
            }
        }
        self.capture_frame();
        spawned
    }

    pub fn advance(&mut self, elapsed_seconds: f64, origin: [f64; 3]) -> Result<u32, TrafficError> {
        if !elapsed_seconds.is_finite()
            || elapsed_seconds < 0.0
            || origin.iter().any(|coordinate| !coordinate.is_finite())
        {
            return Err(TrafficError::InvalidTimeDelta);
        }
        let accumulated = self.accumulator_seconds + elapsed_seconds * f64::from(self.time_scale);
        let pending_steps = accumulated / traffic_constants::SIMULATION_STEP_SECONDS;
        if pending_steps > f64::from(u32::MAX) {
            return Err(TrafficError::InvalidTimeDelta);
        }
        let steps = (pending_steps + f64::EPSILON * pending_steps.max(1.0)).floor() as u32;
        let shift = [
            origin[0] - self.origin[0],
            origin[1] - self.origin[1],
            origin[2] - self.origin[2],
        ];
        if shift.iter().any(|coordinate| *coordinate != 0.0) {
            for frame in &mut self.frames {
                for entry in &mut frame.entries {
                    entry.values[0] -= shift[0];
                    entry.values[1] -= shift[1];
                    entry.values[2] -= shift[2];
                }
            }
        }
        self.origin = origin;
        for _ in 0..steps {
            self.tick()?;
        }
        self.accumulator_seconds =
            (accumulated - f64::from(steps) * traffic_constants::SIMULATION_STEP_SECONDS).max(0.0);
        Ok(steps)
    }

    pub(crate) fn inherit_transit_clock(&mut self, previous: &Self) {
        self.route_planner.inherit_cache(&previous.route_planner);
        self.tick = previous.tick;
        self.game_time_seconds = previous.game_time_seconds;
        self.accumulator_seconds = previous.accumulator_seconds;
        self.random_state = previous.random_state;
        self.time_scale = previous.time_scale;
        self.trip_intensity = previous.trip_intensity;
        self.capture_frame();
    }

    pub(crate) fn interpolated_frame(&self) -> Result<Vec<f64>, TrafficError> {
        self.frame(self.accumulator_seconds / traffic_constants::SIMULATION_STEP_SECONDS)
    }

    fn step_meso(&mut self) {
        for lane in 0..self.lanes.len() {
            if self.active_regions.contains(&self.lanes[lane].region)
                || !self.lanes[lane].drivable
                || self.lanes[lane].closed
            {
                continue;
            }
            self.meso_credit[lane] = (self.meso_credit[lane]
                + traffic_constants::MESO_SATURATION_FLOW_VPS
                    * traffic_constants::MESO_STEP_SECONDS)
                .min(f64::from(traffic_constants::MESO_CREDIT_CAP));

            let queue = std::mem::take(&mut self.meso_queues[lane]);
            let mut retained = Vec::new();
            for mut entry in queue {
                entry.elapsed_seconds += traffic_constants::MESO_STEP_SECONDS;
                let speed = self.lanes[lane].speed_limit_meters_per_second
                    * self.lanes[lane].congestion_speed_ratio
                    * traffic_constants::METERS_PER_SECOND_PER_KMH;
                let travel_seconds = if speed > 0.0 {
                    self.lanes[lane].length_meters / speed
                } else {
                    f64::MAX
                };
                if entry.elapsed_seconds + f64::EPSILON < travel_seconds
                    || self.meso_credit[lane] < 1.0
                {
                    retained.push(entry);
                    continue;
                }

                let next_step = entry.route_step as usize + 1;
                let Some(&target_lane) = entry.route.get(next_step) else {
                    continue;
                };
                let target_lane = target_lane as usize;
                if target_lane >= self.lanes.len()
                    || !self.lanes[target_lane].drivable
                    || self.lanes[target_lane].closed
                {
                    continue;
                }
                let capacity = (self.lanes[target_lane].length_meters
                    / (entry.vehicle_type.length_meters()
                        + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS)))
                .floor()
                .max(1.0) as usize;
                if self.meso_queues[target_lane].len() >= capacity {
                    retained.push(entry);
                    continue;
                }

                entry.route_step = next_step as u32;
                entry.elapsed_seconds = 0.0;
                if self.trip_intensity > 0.0
                    && self
                        .active_regions
                        .contains(&self.lanes[target_lane].region)
                {
                    if self.free_slots.is_empty() {
                        retained.push(entry);
                    } else {
                        let materialized = self
                            .materialize_meso_entry(target_lane, entry.clone())
                            .unwrap_or(false);
                        if !materialized {
                            retained.push(entry);
                        } else {
                            self.meso_credit[lane] -= 1.0;
                        }
                    }
                } else {
                    self.meso_queues[target_lane].push(entry);
                    self.meso_credit[lane] -= 1.0;
                }
            }
            self.meso_queues[lane] = retained;
        }
    }

    pub fn tick(&mut self) -> Result<(), TrafficError> {
        let tick_start = diagnostic_now_ms();
        self.route_refusals = 0;
        let mut trip_budget = traffic_constants::TRIPS_PER_TICK;
        let trip_start = diagnostic_now_ms();
        self.spawn_transit_trips(&mut trip_budget);
        self.spawn_city_trips(&mut trip_budget);
        let trip_ms = diagnostic_now_ms() - trip_start;
        let route_start = diagnostic_now_ms();
        self.service_route_queue();
        let route_ms = diagnostic_now_ms() - route_start;
        let ordering_start = diagnostic_now_ms();
        self.sorted_agents.clear();
        for slot in 0..self.capacity {
            if self.active[slot] {
                self.sorted_agents.push(slot);
            }
        }
        self.sorted_agents.sort_unstable_by(|first, second| {
            self.lane_id[*first]
                .cmp(&self.lane_id[*second])
                .then_with(|| self.pos_on_lane[*second].total_cmp(&self.pos_on_lane[*first]))
                .then_with(|| first.cmp(second))
        });
        self.leader_by_lane.fill(NO_AGENT);
        self.tail_by_lane.fill(NO_AGENT);
        self.leader_of_agent.fill(NO_AGENT);
        self.follower_of_agent.fill(NO_AGENT);
        let mut previous_lane = NO_LANE;
        let mut previous_agent = NO_AGENT;
        for &slot in &self.sorted_agents {
            let lane_id = self.lane_id[slot];
            if lane_id != previous_lane {
                previous_lane = lane_id;
                self.leader_by_lane[lane_id as usize] = slot;
            } else {
                self.leader_of_agent[slot] = previous_agent;
                self.follower_of_agent[previous_agent] = slot;
            }
            self.tail_by_lane[lane_id as usize] = slot;
            previous_agent = slot;
        }
        let ordering_ms = diagnostic_now_ms() - ordering_start;

        let delta_seconds = traffic_constants::SIMULATION_STEP_SECONDS;
        let sorted_count = self.sorted_agents.len();
        let lane_change_start = diagnostic_now_ms();
        for order in 0..sorted_count {
            let slot = self.sorted_agents[order];
            if self.active[slot]
                && (!self.route_pending[slot] || self.congestion_reroute_requested[slot])
            {
                self.prepare_lane_change(slot);
            }
        }
        let lane_changes_ms = diagnostic_now_ms() - lane_change_start;
        let movement_start = diagnostic_now_ms();
        for order in 0..sorted_count {
            let slot = self.sorted_agents[order];
            if !self.active[slot]
                || (self.route_pending[slot] && !self.congestion_reroute_requested[slot])
            {
                continue;
            }
            let leader = self.find_leader(slot);
            self.move_agent(slot, leader, delta_seconds)?;
        }
        let movement_ms = diagnostic_now_ms() - movement_start;
        self.handle_stuck_agents()?;
        self.sample_congestion(delta_seconds);
        self.meso_elapsed_seconds += delta_seconds;
        if self.meso_elapsed_seconds + f64::EPSILON >= traffic_constants::MESO_STEP_SECONDS {
            self.meso_elapsed_seconds =
                (self.meso_elapsed_seconds - traffic_constants::MESO_STEP_SECONDS).max(0.0);
            self.step_meso();
        }
        for slot in 0..self.capacity {
            if self.active[slot] && self.reroute_requested[slot] && !self.route_pending[slot] {
                self.enqueue_route_search(slot);
            }
        }

        self.tick += 1;
        self.prune_trip_departures();
        self.game_time_seconds += delta_seconds;
        if self.game_time_seconds >= traffic_constants::GAME_DAY_SECONDS as f64 {
            self.game_time_seconds %= traffic_constants::GAME_DAY_SECONDS as f64;
        }
        let frame_start = diagnostic_now_ms();
        self.capture_frame();
        let frame_ms = diagnostic_now_ms() - frame_start;
        let total_ms = diagnostic_now_ms() - tick_start;
        let phases = [
            trip_ms,
            route_ms,
            ordering_ms,
            lane_changes_ms,
            movement_ms,
            0.0,
            frame_ms,
        ];
        for (total, phase) in self.tick_phase_ms_total.iter_mut().zip(phases) {
            *total += phase;
        }
        for (maximum, phase) in self.tick_phase_ms_max.iter_mut().zip(phases) {
            *maximum = maximum.max(phase);
        }
        self.tick_ms_total += total_ms;
        self.tick_ms_max = self.tick_ms_max.max(total_ms);
        self.tick_stats_count = self.tick_stats_count.saturating_add(1);
        Ok(())
    }

    fn sample_congestion(&mut self, delta_seconds: f64) {
        self.congestion_sample_elapsed += delta_seconds;
        let sample_interval = f64::from(traffic_constants::CONGESTION_SAMPLE_SECONDS);
        if self.congestion_sample_elapsed + f64::EPSILON < sample_interval {
            return;
        }
        self.congestion_sample_elapsed -= sample_interval;
        for segment in &mut self.segments {
            segment.sample_speed_ratio_sum = 0.0;
            segment.sample_vehicle_count = 0;
            segment.sample_occupied_meters = 0.0;
        }
        for slot in 0..self.capacity {
            if !self.active[slot] {
                continue;
            }
            let lane_index = self.lane_id[slot] as usize;
            let lane = &self.lanes[lane_index];
            let speed_ratio = if lane.speed_limit_meters_per_second > f64::EPSILON {
                (self.speed[slot] / lane.speed_limit_meters_per_second).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let segment = &mut self.segments[lane.segment_index];
            segment.sample_speed_ratio_sum += speed_ratio;
            segment.sample_vehicle_count += 1;
            segment.sample_occupied_meters += self.vehicle_type[slot].length_meters();
        }

        let smoothing = f64::from(traffic_constants::CONGESTION_SMOOTHING_ALPHA);
        for segment in &mut self.segments {
            let observed_speed_ratio = if segment.sample_vehicle_count == 0 {
                1.0
            } else {
                segment.sample_speed_ratio_sum / segment.sample_vehicle_count as f64
            };
            let lane_kilometers =
                segment.length_meters * segment.lane_indices.len() as f64 / 1000.0;
            let observed_density = if lane_kilometers > f64::EPSILON {
                segment.sample_vehicle_count as f64 / lane_kilometers
            } else {
                0.0
            };
            segment.speed_ratio += (observed_speed_ratio - segment.speed_ratio) * smoothing;
            segment.density_vehicles_per_lane_km +=
                (observed_density - segment.density_vehicles_per_lane_km) * smoothing;
            segment.vehicle_count = segment.sample_vehicle_count;
        }
        for segment in &self.segments {
            for &lane_index in &segment.lane_indices {
                self.lanes[lane_index].congestion_speed_ratio = segment.speed_ratio;
            }
        }
        if self.route_planner.update_weights(&self.lanes) {
            self.congestion_epoch = self.congestion_epoch.wrapping_add(1);
        }
    }

    fn service_route_queue(&mut self) {
        self.service_routes(diagnostic_now_ms);
    }

    fn service_routes(&mut self, mut now_ms: impl FnMut() -> f64) {
        let start = now_ms();
        let budget = if self.route_requests.len()
            > traffic_constants::ROUTE_QUEUE_ADAPTIVE_THRESHOLD as usize
        {
            f64::from(traffic_constants::ROUTE_BUDGET_MAX_MS)
        } else {
            f64::from(traffic_constants::ROUTE_BUDGET_MS)
        };
        let deadline = start + budget;
        self.route_planner
            .advance_waiting_trees(start + budget / 2.0, || now_ms());
        self.serve_route_requests(deadline, &mut now_ms);
        self.route_planner.advance_trees(deadline, || now_ms());
    }

    fn serve_route_requests(&mut self, deadline: f64, now_ms: &mut impl FnMut() -> f64) {
        // Only an A* interrupted by the clock stays at the head, preserving its frontier.
        while !self.route_requests.is_empty() && now_ms() < deadline {
            let request = self.route_requests.pop_front().expect("queue is nonempty");
            let queued_wait_seconds = (self.tick.saturating_sub(request.queued_tick) as f64)
                * traffic_constants::SIMULATION_STEP_SECONDS;
            self.route_queue_wait_s_max = self.route_queue_wait_s_max.max(queued_wait_seconds);
            let expired =
                queued_wait_seconds >= f64::from(traffic_constants::ROUTE_MAX_WAIT_SECONDS);
            match request.work {
                RouteWork::City(trip) => {
                    if expired {
                        self.route_planner.cancel_search();
                        let route = self.partial_city_route(&trip);
                        self.service_city_trip(trip, true, route);
                        continue;
                    }
                    match self.city_route_with_budget(
                        &trip,
                        request.lookup_counted,
                        queued_wait_seconds,
                        deadline,
                        now_ms,
                    ) {
                        routing::TreeRouteLookup::Pending => {
                            self.route_requests.push_front(RouteRequest {
                                lookup_counted: true,
                                ..request
                            });
                            break;
                        }
                        routing::TreeRouteLookup::Ready(route) => {
                            self.service_city_trip(trip, false, route);
                            continue;
                        }
                    }
                }
                RouteWork::Reroute {
                    slot,
                    vehicle_id,
                    congestion_only,
                } => {
                    if slot >= self.capacity
                        || !self.active[slot]
                        || self.vehicle_ids[slot] != vehicle_id
                        || !self.route_pending[slot]
                    {
                        self.route_planner.cancel_search();
                        continue;
                    }
                    let congestion_only =
                        congestion_only && self.congestion_reroute_requested[slot];
                    let start = self.lane_id[slot] as usize;
                    let goal = self.destination_lane[slot] as usize;
                    let vehicle_type = self.vehicle_type[slot];
                    let driver_bias = self.driver_bias[slot];
                    let current_route_cost = if congestion_only && !expired {
                        let step = self.route_step[slot] as usize;
                        self.route_planner.path_cost(
                            &self.lanes,
                            &self.next_lanes,
                            &self.lateral_lanes,
                            &self.lane_maneuvers,
                            &self.maneuvers,
                            self.routes[slot].get(step..).unwrap_or_default(),
                            vehicle_type,
                            driver_bias,
                        )
                    } else {
                        f64::INFINITY
                    };
                    let route = if start == goal && !expired {
                        self.route_planner.cancel_search();
                        None
                    } else if expired {
                        self.route_planner.cancel_search();
                        self.route_planner.partial_route(
                            start,
                            goal,
                            vehicle_type,
                            driver_bias,
                            false,
                        )
                    } else {
                        match self.route_planner.route_with_budget_waited(
                            start,
                            goal,
                            vehicle_type,
                            driver_bias,
                            false,
                            true,
                            request.lookup_counted,
                            queued_wait_seconds,
                            deadline,
                            now_ms,
                        ) {
                            routing::TreeRouteLookup::Pending => {
                                self.route_requests.push_front(RouteRequest {
                                    lookup_counted: true,
                                    ..request
                                });
                                break;
                            }
                            routing::TreeRouteLookup::Ready(route) => route,
                        }
                    };
                    self.route_pending[slot] = false;
                    self.reroute_requested[slot] = false;
                    self.congestion_reroute_requested[slot] = false;
                    self.route_tree_generation[slot] = self
                        .route_planner
                        .tree_generation(start, goal, vehicle_type)
                        .unwrap_or(0);
                    if start == goal && !expired {
                        if congestion_only {
                            continue;
                        }
                        // This is the common sink-only route and is already fully
                        // represented by the vehicle's current lane. Avoid creating
                        // temporary search buffers (or a new route Vec) in the tick.
                        self.routes[slot].clear();
                        self.routes[slot].push(start as u32);
                        self.route_step[slot] = 0;
                        self.stop_reason[slot] = AgentStopReason::None;
                    } else if let Some(route) = route {
                        self.stop_reason[slot] = AgentStopReason::None;
                        let should_replace = if congestion_only {
                            let new_route_cost = self.route_planner.path_cost(
                                &self.lanes,
                                &self.next_lanes,
                                &self.lateral_lanes,
                                &self.lane_maneuvers,
                                &self.maneuvers,
                                &route,
                                vehicle_type,
                                driver_bias,
                            );
                            !current_route_cost.is_finite()
                                || new_route_cost
                                    < current_route_cost
                                        * (1.0
                                            - f64::from(traffic_constants::CONGESTION_REROUTE_GAIN))
                        } else {
                            true
                        };
                        if should_replace {
                            self.routes[slot] = route;
                            self.route_step[slot] = 0;
                        }
                    } else if congestion_only {
                        continue;
                    } else {
                        // A failed search is not allowed to fabricate a reverse edge;
                        // keep the car on its current segment and let normal sink
                        // handling remove it.
                        self.routes[slot].clear();
                        self.routes[slot].push(start as u32);
                        self.route_step[slot] = 0;
                        self.destination_lane[slot] = start as u32;
                        self.stop_reason[slot] = AgentStopReason::NoRoute;
                    }
                }
            }
        }
    }

    /// A congestion check can change the route only after the destination
    /// tree was rebuilt with newer weights than the tree the route came from.
    fn destination_tree_refreshed(&self, slot: usize) -> bool {
        self.route_planner
            .tree_generation(
                self.lane_id[slot] as usize,
                self.destination_lane[slot] as usize,
                self.vehicle_type[slot],
            )
            .is_some_and(|generation| generation > self.route_tree_generation[slot])
    }

    fn enqueue_route_search(&mut self, slot: usize) {
        if slot >= self.capacity || !self.active[slot] || self.route_pending[slot] {
            return;
        }
        self.route_pending[slot] = true;
        if self.speed[slot] <= f64::EPSILON && !self.congestion_reroute_requested[slot] {
            self.stop_reason[slot] = AgentStopReason::Queue;
        }
        let start = self.lane_id[slot] as usize;
        let goal = self.destination_lane[slot] as usize;
        let lookup_counted =
            !self
                .route_planner
                .request_tree_for_trip(start, goal, self.vehicle_type[slot], false);
        self.route_requests.push_back(RouteRequest {
            queued_tick: self.tick,
            lookup_counted,
            work: RouteWork::Reroute {
                slot,
                vehicle_id: self.vehicle_ids[slot],
                congestion_only: self.congestion_reroute_requested[slot],
            },
        });
    }

    pub fn frame(&self, interpolation: f64) -> Result<Vec<f64>, TrafficError> {
        if !interpolation.is_finite() || !(0.0..=1.0).contains(&interpolation) {
            return Err(TrafficError::InvalidInterpolation);
        }
        let current = &self.frames[self.current_frame];
        let previous = &self.frames[1 - self.current_frame];
        let mut output = Vec::with_capacity(
            2 + current.entries.len() * traffic_constants::VEHICLE_FRAME_COMPONENTS as usize,
        );
        output.push(current.tick as f64);
        output.push(current.entries.len() as f64);
        for entry in &current.entries {
            let before = previous
                .entries
                .binary_search_by_key(&entry.vehicle_id, |candidate| candidate.vehicle_id)
                .ok()
                .map(|index| previous.entries[index].values);
            let values = before
                .map(|before| interpolate_values(before, entry.values, interpolation))
                .unwrap_or(entry.values);
            output.extend_from_slice(&values);
        }
        Ok(output)
    }

    pub fn frame_vehicle_ids(&self) -> Vec<u64> {
        self.frames[self.current_frame]
            .entries
            .iter()
            .map(|entry| entry.vehicle_id)
            .collect()
    }

    pub fn game_time_seconds(&self) -> f64 {
        self.game_time_seconds
    }

    pub fn active_count(&self) -> usize {
        self.active.iter().filter(|&&active| active).count()
    }

    pub fn debug_counters(&self) -> TrafficDebugCounters {
        let mut stop_reasons = TrafficStopReasonCounts::default();
        stop_reasons.no_route = self.route_refusals;
        for slot in 0..self.capacity {
            if !self.active[slot] {
                continue;
            }
            match self.stop_reason[slot] {
                AgentStopReason::IntersectionWait => stop_reasons.intersection_wait += 1,
                AgentStopReason::ConflictZone => stop_reasons.conflict_zone += 1,
                AgentStopReason::MergeWait => stop_reasons.merge_wait += 1,
                AgentStopReason::NoRoute => stop_reasons.no_route += 1,
                AgentStopReason::ZoneEdge => stop_reasons.zone_edge += 1,
                AgentStopReason::ClosedLane => stop_reasons.closed_lane += 1,
                AgentStopReason::Queue => stop_reasons.queue += 1,
                AgentStopReason::None => {}
            }
        }

        TrafficDebugCounters {
            active_vehicles: self.active_count()
                + self
                    .meso_queues
                    .iter()
                    .map(|queue| queue.len())
                    .sum::<usize>(),
            stuck_vehicles: (0..self.capacity)
                .filter(|&slot| self.active[slot] && self.stuck_time[slot] > 0.0)
                .count(),
            trips_per_minute: self.trip_departure_ticks.len(),
            simulation_tick: self.tick,
            stop_reasons,
            micro_agents: self.active_count(),
            meso_agents: self.meso_queues.iter().map(|queue| queue.len()).sum(),
            aggregate_agents: 0,
            transitions_micro_to_meso: self.transitions_micro_to_meso,
            transitions_meso_to_micro: self.transitions_meso_to_micro,
            ..self.debug_counters
        }
    }

    pub fn tick_stats(&mut self) -> TrafficTickStats {
        let ticks = self.tick_stats_count;
        let divisor = if ticks == 0 { 1.0 } else { ticks as f64 };
        let route_metrics = self.route_planner.reset_interval_metrics();
        let stats = TrafficTickStats {
            trip_generation_ms: self.tick_phase_ms_total[0] / divisor,
            route_queue_ms: self.tick_phase_ms_total[1] / divisor,
            ordering_ms: self.tick_phase_ms_total[2] / divisor,
            lane_changes_ms: self.tick_phase_ms_total[3] / divisor,
            movement_ms: self.tick_phase_ms_total[4] / divisor,
            intersections_ms: self.tick_phase_ms_total[5] / divisor,
            frame_build_ms: self.tick_phase_ms_total[6] / divisor,
            tick_ms_avg: self.tick_ms_total / divisor,
            tick_ms_max: self.tick_ms_max,
            ticks,
            trip_generation_ms_max: self.tick_phase_ms_max[0],
            route_queue_ms_max: self.tick_phase_ms_max[1],
            ordering_ms_max: self.tick_phase_ms_max[2],
            lane_changes_ms_max: self.tick_phase_ms_max[3],
            movement_ms_max: self.tick_phase_ms_max[4],
            intersections_ms_max: self.tick_phase_ms_max[5],
            frame_build_ms_max: self.tick_phase_ms_max[6],
            route_searches: route_metrics.searches,
            route_search_ms: route_metrics.search_ms,
            route_search_ms_max: route_metrics.search_ms_max,
            route_cache_hits: route_metrics.cache_hits,
            route_cache_misses: route_metrics.cache_misses,
            route_local_ms: route_metrics.route_local_ms,
            route_partial: route_metrics.route_partial,
            route_trees: route_metrics.route_trees,
            route_tree_bytes: route_metrics.route_tree_bytes,
            route_tree_builds: route_metrics.route_tree_builds,
            route_tree_ms: route_metrics.route_tree_ms,
            route_queue_len: self.route_requests.len(),
            route_queue_wait_s_max: self.route_queue_wait_s_max,
            trips_waiting_route: self.city.pending_routes(),
            route_nodes_expanded: route_metrics.nodes_expanded,
        };
        self.tick_phase_ms_total.fill(0.0);
        self.tick_ms_total = 0.0;
        self.tick_ms_max = 0.0;
        self.tick_stats_count = 0;
        self.tick_phase_ms_max.fill(0.0);
        self.route_queue_wait_s_max = 0.0;
        stats
    }

    pub fn flow_balance(&self) -> [u64; 4] {
        self.flow_level.balance()
    }

    pub fn congestion_data(&self) -> Vec<CongestionSegmentData> {
        self.segments
            .iter()
            .map(|segment| CongestionSegmentData {
                id: segment.id.clone(),
                speed_ratio: segment.speed_ratio,
                density_vehicles_per_lane_km: segment.density_vehicles_per_lane_km,
                vehicle_count: segment.vehicle_count,
            })
            .collect()
    }

    pub fn merge_metrics(&self) -> MergeMetrics {
        self.merge_metrics
    }

    pub(crate) fn route_search_metrics(&self) -> &RouteSearchMetrics {
        self.route_planner.metrics()
    }

    /// Drop route trees that depend on any explicitly invalidated region.
    pub fn invalidate_route_cache(&mut self, regions: impl IntoIterator<Item = [i32; 2]>) -> usize {
        let regions = regions.into_iter().collect::<Vec<_>>();
        self.route_planner.invalidate_regions(&self.lanes, &regions)
    }

    fn rebuild_road_routing(&mut self) {
        let stops = self.city.route_stops();
        let mut planner = RoutePlanner::new(
            &self.lanes,
            &self.next_lanes,
            &self.lateral_lanes,
            &self.lane_maneuvers,
            &self.maneuvers,
            &stops,
        );
        planner.build_ms += self.route_planner.build_ms;
        planner.inherit_cache(&self.route_planner);
        planner.queue_warm_destinations(&self.city.route_destinations());
        self.route_planner = planner;
    }

    /// Update lane availability and retain cached routes on unchanged edges.
    pub fn set_lane_closed(&mut self, lane_id: &str, closed: bool) -> bool {
        let Some(lane) = self.lanes.iter().position(|lane| lane.id == lane_id) else {
            return false;
        };
        if self.lanes[lane].closed == closed {
            return false;
        }
        self.lanes[lane].closed = closed;
        self.city.forget_lanes();
        self.rebuild_road_routing();
        if closed {
            let affected = (0..self.capacity)
                .filter(|&slot| {
                    if !self.active[slot] {
                        return false;
                    }
                    if self.lane_id[slot] as usize == lane {
                        return true;
                    }
                    let step = self.route_step[slot] as usize;
                    self.routes[slot]
                        .iter()
                        .skip(step.saturating_add(1))
                        .any(|&route_lane| route_lane as usize == lane)
                })
                .collect::<Vec<_>>();
            for slot in affected {
                self.reroute_requested[slot] = true;
                self.congestion_reroute_requested[slot] = false;
                if self.lane_id[slot] as usize == lane {
                    self.route_pending[slot] = false;
                } else {
                    self.enqueue_route_search(slot);
                }
            }
        }
        true
    }

    pub fn close_lane(&mut self, lane_id: &str) -> bool {
        self.set_lane_closed(lane_id, true)
    }

    pub fn open_lane(&mut self, lane_id: &str) -> bool {
        self.set_lane_closed(lane_id, false)
    }

    pub fn remove_agents_on_lanes(&mut self, lane_ids: &[String]) -> Result<usize, TrafficError> {
        let mut removed_lanes = BTreeSet::new();
        for lane_id in lane_ids {
            if let Some(lane) = self.lanes.iter().position(|lane| lane.id == *lane_id) {
                self.set_lane_closed(lane_id, true);
                removed_lanes.insert(lane);
            }
        }
        let agents = (0..self.capacity)
            .filter(|&slot| {
                self.active[slot] && removed_lanes.contains(&(self.lane_id[slot] as usize))
            })
            .collect::<Vec<_>>();
        for slot in &agents {
            self.remove_agent(*slot, false)?;
        }
        self.debug_counters.removed_lane_agents += agents.len() as u64;
        Ok(agents.len())
    }

    /// Route chosen for a vehicle, for the existing `debug.traffic` view.
    pub fn debug_route(&self, vehicle_id: u64) -> Option<Vec<String>> {
        let slot = (0..self.capacity)
            .find(|&slot| self.active[slot] && self.vehicle_ids[slot] == vehicle_id)?;
        let step = self.route_step[slot] as usize;
        Some(
            self.routes[slot]
                .iter()
                .skip(step)
                .filter_map(|&lane| self.lanes.get(lane as usize).map(|lane| lane.id.clone()))
                .collect(),
        )
    }

    pub fn debug_vehicle(&self, vehicle_id: u64) -> Option<SelectedVehicleDebugData> {
        let slot = (0..self.capacity)
            .find(|&slot| self.active[slot] && self.vehicle_ids[slot] == vehicle_id)?;
        let lane = self.lane_id[slot] as usize;
        let current_goal = self
            .lanes
            .get(self.destination_lane[slot] as usize)
            .map(|lane| lane.id.clone());
        let route = self.routes[slot]
            .iter()
            .skip(self.route_step[slot] as usize)
            .filter_map(|&lane| self.lanes.get(lane as usize).map(|lane| lane.id.clone()))
            .collect();
        Some(SelectedVehicleDebugData {
            vehicle_type: self.vehicle_type[slot].debug_name(),
            stuck_time_seconds: self.stuck_time[slot],
            current_lane_id: self.lanes[lane].id.clone(),
            current_goal,
            route,
        })
    }

    pub fn pending_reroutes(&self) -> impl Iterator<Item = (u64, u32)> + '_ {
        (0..self.capacity)
            .filter(|&slot| self.active[slot] && self.reroute_requested[slot])
            .map(|slot| (self.vehicle_ids[slot], self.lane_id[slot]))
    }

    pub fn network_hash(&self) -> u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        for lane in &self.lanes {
            lane.id.hash(&mut hasher);
            lane.profile.hash(&mut hasher);
            lane.region.hash(&mut hasher);
            lane.length_meters.to_bits().hash(&mut hasher);
            lane.closed.hash(&mut hasher);
            lane.drivable.hash(&mut hasher);
            lane.priority.hash(&mut hasher);
            lane.speed_limit_meters_per_second
                .to_bits()
                .hash(&mut hasher);
        }
        for lane in &self.next_lanes {
            lane.hash(&mut hasher);
        }
        for lane in &self.lateral_lanes {
            lane.hash(&mut hasher);
        }
        hasher.finish()
    }

    pub fn export_traffic_state(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(TRAFFIC_SAVE_MAGIC);
        push_u32(
            &mut bytes,
            crate::constants::autosave::TRAFFIC_SAVE_VERSION as u32,
        );
        push_u64(&mut bytes, self.network_hash());
        push_f64(&mut bytes, self.game_time_seconds);
        push_u64(&mut bytes, self.tick);
        push_u32(&mut bytes, self.time_scale);
        push_f64(&mut bytes, self.trip_intensity);
        push_u32(&mut bytes, self.random_state);
        push_u64(&mut bytes, self.next_vehicle_id);
        push_f64(&mut bytes, self.accumulator_seconds);
        push_f64(&mut bytes, self.meso_elapsed_seconds);

        let micro_count = self.active.iter().filter(|&&active| active).count();
        push_u32(&mut bytes, micro_count as u32);
        for slot in 0..self.capacity {
            if !self.active[slot] {
                continue;
            }
            push_u64(&mut bytes, self.vehicle_ids[slot]);
            push_u32(&mut bytes, self.lane_id[slot]);
            bytes.push(self.vehicle_type[slot] as u8);
            push_f64(&mut bytes, self.pos_on_lane[slot]);
            push_f64(&mut bytes, self.speed[slot]);
            push_f64(&mut bytes, self.accel[slot]);
            push_f64(&mut bytes, self.driver_bias[slot]);
            push_u32(&mut bytes, self.destination_lane[slot]);
            push_u32(&mut bytes, self.route_id[slot]);
            bytes.push(u8::from(self.scheduled_trip[slot]));
        }

        let meso_lane_count = self
            .meso_queues
            .iter()
            .filter(|queue| !queue.is_empty())
            .count();
        push_u32(&mut bytes, meso_lane_count as u32);
        for (lane, queue) in self.meso_queues.iter().enumerate() {
            if queue.is_empty() {
                continue;
            }
            push_u32(&mut bytes, lane as u32);
            push_u32(&mut bytes, queue.len() as u32);
            for entry in queue {
                push_u64(&mut bytes, entry.vehicle_id);
                bytes.push(entry.vehicle_type as u8);
                push_u32(&mut bytes, entry.destination_lane);
                push_u32(&mut bytes, entry.route_step);
                bytes.push(u8::from(entry.scheduled_trip));
                push_f64(&mut bytes, entry.elapsed_seconds);
            }
        }

        push_u64(&mut bytes, self.transitions_micro_to_meso);
        push_u64(&mut bytes, self.transitions_meso_to_micro);
        push_u64(
            &mut bytes,
            self.trip_departure_ticks.len().min(u64::MAX as usize) as u64,
        );
        for &departure in &self.trip_departure_ticks {
            push_u64(&mut bytes, departure);
        }
        bytes
    }

    pub fn import_traffic_state(
        &mut self,
        bytes: &[u8],
    ) -> Result<TrafficRestoreReason, TrafficError> {
        if bytes.is_empty() {
            self.debug_counters.traffic_restore_reason = "missing";
            return Ok(TrafficRestoreReason::Missing);
        }
        if bytes.len() < 4 || &bytes[..4] != TRAFFIC_SAVE_MAGIC {
            self.debug_counters.traffic_restore_reason = "invalid";
            return Ok(TrafficRestoreReason::Invalid);
        }
        let mut offset = 4;
        let Some(version) = take_u32(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        if version != crate::constants::autosave::TRAFFIC_SAVE_VERSION as u32 {
            self.debug_counters.traffic_restore_reason = "version_mismatch";
            return Ok(TrafficRestoreReason::VersionMismatch);
        }
        let Some(network_hash) = take_u64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        if network_hash != self.network_hash() {
            self.debug_counters.traffic_restore_reason = "network_mismatch";
            return Ok(TrafficRestoreReason::NetworkMismatch);
        }
        let Some(game_time) = take_f64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(tick) = take_u64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(time_scale) = take_u32(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(trip_intensity) = take_f64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(random_state) = take_u32(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(next_vehicle_id) = take_u64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(accumulator) = take_f64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        let Some(meso_elapsed) = take_f64(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        if !game_time.is_finite()
            || !trip_intensity.is_finite()
            || !accumulator.is_finite()
            || !meso_elapsed.is_finite()
        {
            return Ok(TrafficRestoreReason::Invalid);
        }
        validate_controls(time_scale, trip_intensity)
            .map_err(|_| TrafficError::InvalidTrafficState)?;

        let Some(micro_count) = take_u32(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        if micro_count as usize > self.capacity {
            return Ok(TrafficRestoreReason::Invalid);
        }

        for slot in 0..self.capacity {
            self.active[slot] = false;
            self.lane_id[slot] = NO_LANE;
            self.target_lane[slot] = NO_LANE;
            self.destination_lane[slot] = NO_LANE;
            self.route_pending[slot] = false;
            self.routes[slot].clear();
        }
        self.free_slots.clear();
        self.free_slots.extend((0..self.capacity).rev());

        for _ in 0..micro_count {
            let Some(vehicle_id) = take_u64(bytes, &mut offset) else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            let Some(lane) = take_u32(bytes, &mut offset) else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            let Some(&vehicle_type_byte) = bytes.get(offset) else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            offset += 1;
            let Some(vehicle_type) = (match vehicle_type_byte {
                0 => Some(VehicleType::CarA),
                1 => Some(VehicleType::CarB),
                2 => Some(VehicleType::Truck),
                3 => Some(VehicleType::Bus),
                _ => None,
            }) else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            let (Some(position), Some(speed), Some(acceleration), Some(driver_bias)) = (
                take_f64(bytes, &mut offset),
                take_f64(bytes, &mut offset),
                take_f64(bytes, &mut offset),
                take_f64(bytes, &mut offset),
            ) else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            let (Some(destination), Some(route_id), Some(&scheduled_byte)) = (
                take_u32(bytes, &mut offset),
                take_u32(bytes, &mut offset),
                bytes.get(offset),
            ) else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            offset += 1;
            if scheduled_byte > 1
                || lane as usize >= self.lanes.len()
                || !position.is_finite()
                || !speed.is_finite()
                || !acceleration.is_finite()
                || !driver_bias.is_finite()
                || position < 0.0
                || position > self.lanes[lane as usize].length_meters
            {
                return Ok(TrafficRestoreReason::Invalid);
            }
            let Some(slot) = self.free_slots.pop() else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            self.active[slot] = true;
            self.lane_id[slot] = lane;
            self.pos_on_lane[slot] = position;
            self.speed[slot] = speed;
            self.accel[slot] = acceleration;
            self.vehicle_type[slot] = vehicle_type;
            self.driver_bias[slot] = driver_bias;
            self.route_id[slot] = route_id;
            self.route_step[slot] = 0;
            self.destination_lane[slot] = destination;
            self.scheduled_trip[slot] = scheduled_byte == 1;
            self.route_pending[slot] = false;
            self.congestion_reroute_requested[slot] = false;
            self.target_lane[slot] = NO_LANE;
            self.reroute_requested[slot] = false;
            self.merge_started[slot] = None;
            self.state[slot] = AgentState::Driving;
            self.stop_reason[slot] = AgentStopReason::None;
            self.stuck_time[slot] = 0.0;
            self.stuck_reroute_attempted[slot] = false;
            self.active_maneuver[slot] = NO_ZONE;
            self.maneuver_clearance_remaining[slot] = 0.0;
            self.wait_ticks[slot] = 0;
            self.vehicle_ids[slot] = vehicle_id;
            self.routes[slot].clear();
            self.routes[slot].push(lane);
            self.register_agent_on_lane(slot, lane as usize);
        }

        let Some(meso_lane_count) = take_u32(bytes, &mut offset) else {
            return Ok(TrafficRestoreReason::Invalid);
        };
        for queue in &mut self.meso_queues {
            queue.clear();
        }
        for _ in 0..meso_lane_count {
            let (Some(lane), Some(count)) =
                (take_u32(bytes, &mut offset), take_u32(bytes, &mut offset))
            else {
                return Ok(TrafficRestoreReason::Invalid);
            };
            if lane as usize >= self.lanes.len() || count as usize > self.capacity {
                return Ok(TrafficRestoreReason::Invalid);
            }
            for _ in 0..count {
                let (Some(vehicle_id), Some(&vehicle_type_byte)) =
                    (take_u64(bytes, &mut offset), bytes.get(offset))
                else {
                    return Ok(TrafficRestoreReason::Invalid);
                };
                offset += 1;
                let Some(vehicle_type) = (match vehicle_type_byte {
                    0 => Some(VehicleType::CarA),
                    1 => Some(VehicleType::CarB),
                    2 => Some(VehicleType::Truck),
                    3 => Some(VehicleType::Bus),
                    _ => None,
                }) else {
                    return Ok(TrafficRestoreReason::Invalid);
                };
                let (Some(destination), Some(_saved_route_step), Some(&scheduled_byte)) = (
                    take_u32(bytes, &mut offset),
                    take_u32(bytes, &mut offset),
                    bytes.get(offset),
                ) else {
                    return Ok(TrafficRestoreReason::Invalid);
                };
                offset += 1;
                let Some(elapsed) = take_f64(bytes, &mut offset) else {
                    return Ok(TrafficRestoreReason::Invalid);
                };
                if scheduled_byte > 1 || !elapsed.is_finite() {
                    return Ok(TrafficRestoreReason::Invalid);
                }
                self.meso_queues[lane as usize].push(MesoQueueEntry {
                    vehicle_id,
                    vehicle_type,
                    route: vec![lane],
                    // The original route is not serialized.
                    route_step: 0,
                    destination_lane: destination,
                    scheduled_trip: scheduled_byte == 1,
                    elapsed_seconds: elapsed,
                });
            }
        }

        if let (Some(micro_to_meso), Some(meso_to_micro)) =
            (take_u64(bytes, &mut offset), take_u64(bytes, &mut offset))
        {
            self.transitions_micro_to_meso = micro_to_meso;
            self.transitions_meso_to_micro = meso_to_micro;
        }
        if let Some(departure_count) = take_u64(bytes, &mut offset) {
            self.trip_departure_ticks.clear();
            for _ in 0..departure_count.min(self.capacity as u64) {
                if let Some(departure) = take_u64(bytes, &mut offset) {
                    self.trip_departure_ticks.push_back(departure);
                }
            }
        }

        self.game_time_seconds = game_time;
        self.tick = tick;
        self.time_scale = time_scale;
        self.trip_intensity = trip_intensity;
        self.random_state = random_state;
        self.next_vehicle_id = next_vehicle_id;
        self.accumulator_seconds = accumulator;
        self.meso_elapsed_seconds = meso_elapsed;
        self.debug_counters.traffic_restore_reason = "restored";
        self.capture_frame();
        Ok(TrafficRestoreReason::Restored)
    }

    pub fn state_hash(&self) -> u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        self.tick.hash(&mut hasher);
        self.congestion_sample_elapsed.to_bits().hash(&mut hasher);
        self.congestion_epoch.hash(&mut hasher);
        for segment in &self.segments {
            segment.speed_ratio.to_bits().hash(&mut hasher);
            segment
                .density_vehicles_per_lane_km
                .to_bits()
                .hash(&mut hasher);
            segment.vehicle_count.hash(&mut hasher);
        }
        self.random_state.hash(&mut hasher);
        self.next_vehicle_id.hash(&mut hasher);
        self.trip_departure_ticks.hash(&mut hasher);
        self.time_scale.hash(&mut hasher);
        self.trip_intensity.to_bits().hash(&mut hasher);
        self.game_time_seconds.to_bits().hash(&mut hasher);
        self.accumulator_seconds.to_bits().hash(&mut hasher);
        self.flow_level.balance().hash(&mut hasher);
        self.debug_counters.stuck_reroutes.hash(&mut hasher);
        self.debug_counters.stuck_removals.hash(&mut hasher);
        self.debug_counters.removed_lane_agents.hash(&mut hasher);
        self.active_regions.hash(&mut hasher);
        self.transitions_micro_to_meso.hash(&mut hasher);
        self.transitions_meso_to_micro.hash(&mut hasher);
        for queue in &self.meso_queues {
            for entry in queue {
                entry.vehicle_id.hash(&mut hasher);
                entry.vehicle_type.hash(&mut hasher);
                entry.route.hash(&mut hasher);
                entry.route_step.hash(&mut hasher);
                entry.destination_lane.hash(&mut hasher);
                entry.scheduled_trip.hash(&mut hasher);
                entry.elapsed_seconds.to_bits().hash(&mut hasher);
            }
        }
        for credit in &self.meso_credit {
            credit.to_bits().hash(&mut hasher);
        }
        for request in &self.route_requests {
            request.queued_tick.hash(&mut hasher);
            request.lookup_counted.hash(&mut hasher);
            match request.work {
                RouteWork::Reroute {
                    slot,
                    vehicle_id,
                    congestion_only,
                } => {
                    (slot, vehicle_id, congestion_only).hash(&mut hasher);
                }
                RouteWork::City(trip) => trip.hash(&mut hasher),
            }
        }
        self.free_slots.hash(&mut hasher);
        self.conflict_owners.hash(&mut hasher);
        self.active_maneuver.hash(&mut hasher);
        for clearance in &self.maneuver_clearance_remaining {
            clearance.to_bits().hash(&mut hasher);
        }
        self.wait_ticks.hash(&mut hasher);
        self.merge_metrics.hash(&mut hasher);
        for position in &self.spawn_positions {
            position.to_bits().hash(&mut hasher);
        }
        self.spawn_needs_rescan.hash(&mut hasher);
        for coordinate in self.origin {
            coordinate.to_bits().hash(&mut hasher);
        }
        for slot in 0..self.capacity {
            self.active[slot].hash(&mut hasher);
            if self.active[slot] {
                self.lane_id[slot].hash(&mut hasher);
                self.pos_on_lane[slot].to_bits().hash(&mut hasher);
                self.speed[slot].to_bits().hash(&mut hasher);
                self.accel[slot].to_bits().hash(&mut hasher);
                self.vehicle_type[slot].hash(&mut hasher);
                self.driver_bias[slot].to_bits().hash(&mut hasher);
                self.route_id[slot].hash(&mut hasher);
                self.route_step[slot].hash(&mut hasher);
                self.destination_lane[slot].hash(&mut hasher);
                self.route_pending[slot].hash(&mut hasher);
                self.target_lane[slot].hash(&mut hasher);
                self.reroute_requested[slot].hash(&mut hasher);
                self.merge_started[slot].hash(&mut hasher);
                self.state[slot].hash(&mut hasher);
                self.stop_reason[slot].hash(&mut hasher);
                self.stuck_time[slot].to_bits().hash(&mut hasher);
                self.stuck_reroute_attempted[slot].hash(&mut hasher);
                self.vehicle_ids[slot].hash(&mut hasher);
                self.routes[slot].hash(&mut hasher);
            }
        }
        hasher.finish()
    }

    fn spawn_on_lane(&mut self, vehicle_type: VehicleType, lane: usize) -> bool {
        if self.free_slots.is_empty()
            || lane >= self.lanes.len()
            || !self.lanes[lane].drivable
            || self.lanes[lane].closed
            || !self.active_regions.contains(&self.lanes[lane].region)
        {
            return false;
        }
        let vehicle_length = vehicle_type.length_meters();
        let mut position = self.spawn_positions[lane];
        let rescan = self.spawn_needs_rescan[lane]
            || position + vehicle_length / 2.0 > self.lanes[lane].length_meters;
        if rescan {
            position = 0.0;
        }
        loop {
            if position + vehicle_length / 2.0 > self.lanes[lane].length_meters {
                self.spawn_needs_rescan[lane] = true;
                return false;
            }
            let mut furthest_agent_position: f64 = 0.0;
            let overlaps = if rescan {
                let mut overlaps = false;
                for slot in 0..self.capacity {
                    if !self.active[slot] || self.lane_id[slot] as usize != lane {
                        continue;
                    }
                    furthest_agent_position = furthest_agent_position.max(self.pos_on_lane[slot]);
                    if (self.pos_on_lane[slot] - position).abs()
                        < (self.vehicle_type[slot].length_meters() + vehicle_length) / 2.0
                            + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS)
                    {
                        overlaps = true;
                    }
                }
                overlaps
            } else {
                false
            };
            if !overlaps {
                if rescan {
                    self.spawn_needs_rescan[lane] = position < furthest_agent_position;
                }
                break;
            }
            position += vehicle_length + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
        }

        let mut current = lane;
        for _ in 1..traffic_constants::DEBUG_ROUTE_LENGTH_LANES {
            let forward_count = self.next_lanes[current].len();
            if forward_count == 0 {
                break;
            }
            let mut selected = None;
            let offset = self.next_random() as usize % forward_count;
            for candidate_offset in 0..forward_count {
                let index = (offset + candidate_offset) % forward_count;
                let candidate = self.next_lanes[current][index] as usize;
                if self.lanes[candidate].closed {
                    continue;
                }
                if !self.active_regions.contains(&self.lanes[candidate].region) {
                    continue;
                }
                selected = Some(candidate);
                break;
            }
            let Some(next) = selected else {
                break;
            };
            current = next;
        }
        let slot = self.initialize_agent(vehicle_type, lane, position, current as u32, false);
        self.enqueue_route_search(slot);
        let next_spacing = (vehicle_length + VehicleType::max_length_meters()) / 2.0
            + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
        self.spawn_positions[lane] = position + next_spacing;
        true
    }

    fn initialize_agent(
        &mut self,
        vehicle_type: VehicleType,
        lane: usize,
        position: f64,
        destination: u32,
        scheduled_trip: bool,
    ) -> usize {
        let bias_bucket =
            self.next_random() % traffic_constants::ROUTE_DRIVER_BIAS_BUCKETS.max(2) as u32;
        let bias_fraction = f64::from(bias_bucket)
            / f64::from(traffic_constants::ROUTE_DRIVER_BIAS_BUCKETS.max(2) - 1);
        let driver_bias =
            (bias_fraction * 2.0 - 1.0) * f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA);
        let slot = self.free_slots.pop().expect("checked free slot");
        self.active[slot] = true;
        self.lane_id[slot] = lane as u32;
        self.pos_on_lane[slot] = position;
        self.speed[slot] = 0.0;
        self.accel[slot] = 0.0;
        self.vehicle_type[slot] = vehicle_type;
        self.driver_bias[slot] = driver_bias;
        self.route_id[slot] = slot as u32;
        self.route_step[slot] = 0;
        self.destination_lane[slot] = destination;
        self.scheduled_trip[slot] = scheduled_trip;
        self.route_pending[slot] = false;
        self.congestion_reroute_requested[slot] = false;
        self.target_lane[slot] = NO_LANE;
        self.reroute_requested[slot] = false;
        self.merge_started[slot] = None;
        self.state[slot] = AgentState::Driving;
        self.stop_reason[slot] = AgentStopReason::None;
        self.stuck_time[slot] = 0.0;
        self.stuck_reroute_attempted[slot] = false;
        self.active_maneuver[slot] = NO_ZONE;
        self.maneuver_clearance_remaining[slot] = 0.0;
        self.wait_ticks[slot] = 0;
        self.vehicle_ids[slot] = self.next_vehicle_id;
        self.route_tree_generation[slot] = self
            .route_planner
            .tree_generation(lane, destination as usize, vehicle_type)
            .unwrap_or(0);
        self.next_vehicle_id += 1;
        self.record_trip_departure();
        self.routes[slot].clear();
        self.routes[slot].push(lane as u32);
        slot
    }

    fn record_trip_departure(&mut self) {
        self.prune_trip_departures();
        self.trip_departure_ticks.push_back(self.tick);
    }

    fn prune_trip_departures(&mut self) {
        let window_ticks = (f64::from(traffic_constants::MINUTES_PER_HOUR)
            / traffic_constants::SIMULATION_STEP_SECONDS) as u64;
        let cutoff = self.tick.saturating_sub(window_ticks);
        while self
            .trip_departure_ticks
            .front()
            .is_some_and(|&tick| tick < cutoff)
        {
            self.trip_departure_ticks.pop_front();
        }
    }

    fn prepare_lane_change(&mut self, slot: usize) {
        let from = self.lane_id[slot] as usize;
        self.target_lane[slot] = NO_LANE;
        let merge_end = self.merge_ends[from];
        let merge_remaining = merge_end.map(|end| end.distance - self.pos_on_lane[slot]);
        if merge_remaining.is_some() {
            self.merge_started[slot].get_or_insert(self.tick);
        }
        if self.lanes[from].closed
            || self.active_maneuver[slot] != NO_ZONE
            || !self.lane_maneuvers[from].is_empty()
        {
            return;
        }
        let step = self.route_step[slot] as usize;
        let planned = self.planned_lane_change(slot);
        if let Some((_, target)) = planned {
            self.target_lane[slot] = target;
        }
        for &to in &self.lateral_lanes[from] {
            let merging = is_merge(&self.lanes, from, to as usize);
            if merging
                && merge_end.is_some_and(|end| {
                    let first = self.leader_by_lane[end.lane];
                    first != NO_AGENT
                        && first != slot
                        && self.state[first] == AgentState::WaitingForMerge
                })
            {
                continue;
            }
            let aligned = planned.is_some_and(|(change_step, target)| {
                self.follows_straight_to(to, target, change_step - step)
            });
            if !(aligned || merging && merge_remaining.is_some())
                || !self.lane_available(to)
                || !self.lane_maneuvers[to as usize].is_empty()
            {
                continue;
            }
            let (point, _, _, _) = sample_lane(&self.lanes[from], self.pos_on_lane[slot]);
            let position = closest_distance_along_lane(&self.lanes[to as usize], point);
            let gap_remaining = merging.then(|| merge_remaining.unwrap_or(f64::INFINITY));
            if !self.can_change_lane(slot, to as usize, position, gap_remaining) {
                continue;
            }

            if aligned {
                let (change_step, _) = planned.expect("aligned planned lane change");
                if change_step == step {
                    self.route_step[slot] += 1;
                } else {
                    let mut parallel = to;
                    for index in step..=change_step {
                        self.routes[slot][index] = parallel;
                        if index != change_step {
                            parallel = self.straight_lanes[parallel as usize]
                                .expect("validated parallel continuation");
                        }
                    }
                    self.routes[slot].remove(change_step + 1);
                }
            } else {
                self.reroute_requested[slot] = true;
                self.congestion_reroute_requested[slot] = false;
            }
            self.transfer_agent(slot, to, position);
            self.target_lane[slot] = NO_LANE;
            if merging {
                let started = self.merge_started[slot].take().unwrap_or(self.tick);
                self.merge_metrics.completed += 1;
                self.merge_metrics.elapsed_ticks += self.tick - started;
            }
            return;
        }
    }

    fn planned_lane_change(&self, slot: usize) -> Option<(usize, u32)> {
        if self.route_is_invalid(slot) {
            return None;
        }
        let step = self.route_step[slot] as usize;
        let lane = self.lane_id[slot] as usize;
        let prep_distance = if matches!(self.lanes[lane].profile.as_str(), "highway" | "ramp") {
            traffic_constants::LANE_PREP_HIGHWAY_METERS
        } else {
            traffic_constants::LANE_PREP_CITY_METERS
        };
        let mut distance = -self.pos_on_lane[slot];
        let route = &self.routes[slot];
        for (offset, edge) in route[step..].windows(2).enumerate() {
            let from = edge[0] as usize;
            distance += self.lanes[from].length_meters;
            if self.lateral_lanes[from].contains(&edge[1]) {
                return (distance <= f64::from(prep_distance)).then_some((step + offset, edge[1]));
            }
            if distance > f64::from(prep_distance) {
                break;
            }
        }
        None
    }

    fn follows_straight_to(&self, mut lane: u32, target: u32, steps: usize) -> bool {
        for _ in 0..steps {
            let Some(next) = self.straight_lanes[lane as usize] else {
                return false;
            };
            if !self.lane_available(next) {
                return false;
            }
            lane = next;
        }
        lane == target
    }

    fn lane_available(&self, lane: u32) -> bool {
        let lane = &self.lanes[lane as usize];
        !lane.closed && self.active_regions.contains(&lane.region)
    }

    fn has_spawn_gap(&self, lane: usize, position: f64) -> bool {
        let mut front = self.tail_by_lane[lane];
        let mut rear = NO_AGENT;
        while front != NO_AGENT && self.pos_on_lane[front] < position {
            rear = front;
            front = self.leader_of_agent[front];
        }
        let ahead = if front == NO_AGENT {
            self.across_lane_boundary(lane, self.lanes[lane].length_meters - position, true)
        } else {
            Some((front, self.pos_on_lane[front] - position))
        };
        let behind = if rear == NO_AGENT {
            self.across_lane_boundary(lane, position, false)
        } else {
            Some((rear, position - self.pos_on_lane[rear]))
        };
        let minimum_gap = VehicleType::max_length_meters()
            + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
        ahead.is_none_or(|(_, gap)| gap >= minimum_gap)
            && behind.is_none_or(|(agent, gap)| {
                gap >= minimum_gap
                    + self.speed[agent] * traffic_constants::idm::DESIRED_TIME_HEADWAY_SECONDS
            })
    }

    fn can_change_lane(
        &self,
        slot: usize,
        lane: usize,
        position: f64,
        merge_remaining: Option<f64>,
    ) -> bool {
        let mut neighbor = self.tail_by_lane[lane];
        let mut rear = NO_AGENT;
        while neighbor != NO_AGENT && self.pos_on_lane[neighbor] < position {
            rear = neighbor;
            neighbor = self.leader_of_agent[neighbor];
        }
        let minimum_gap = f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
        let safe_deceleration = -f64::from(traffic_constants::LANE_CHANGE_SAFE_DECELERATION);
        let gap_seconds = merge_remaining.map_or(0.0, |remaining| {
            let progress = 1.0
                - (remaining / f64::from(traffic_constants::MERGE_BRAKING_DISTANCE_METERS))
                    .clamp(0.0, 1.0);
            f64::from(traffic_constants::MERGE_GAP_SECONDS)
                + progress
                    * (traffic_constants::MERGE_END_GAP_SECONDS
                        - f64::from(traffic_constants::MERGE_GAP_SECONDS))
        });
        let safe_gap = |follower: usize, leader: usize, separation: f64| {
            let closing_speed = (self.speed[follower] - self.speed[leader]).max(0.0);
            let gap = separation
                - (self.vehicle_type[follower].length_meters()
                    + self.vehicle_type[leader].length_meters())
                    / 2.0;
            gap >= minimum_gap + gap_seconds * (self.speed[follower] + closing_speed)
                && self.idm_acceleration(
                    follower,
                    self.desired_speed(follower),
                    Some((leader, gap)),
                ) >= safe_deceleration
        };
        let front = if neighbor == NO_AGENT {
            self.across_lane_boundary(lane, self.lanes[lane].length_meters - position, true)
        } else {
            Some((neighbor, self.pos_on_lane[neighbor] - position))
        };
        let behind = if rear == NO_AGENT {
            self.across_lane_boundary(lane, position, false)
        } else {
            Some((rear, position - self.pos_on_lane[rear]))
        };
        front.is_none_or(|(agent, gap)| safe_gap(slot, agent, gap))
            && behind.is_none_or(|(agent, gap)| safe_gap(agent, slot, gap))
    }

    fn across_lane_boundary(
        &self,
        mut lane: usize,
        mut distance: f64,
        forward: bool,
    ) -> Option<(usize, f64)> {
        let start = lane;
        let lookahead = f64::from(traffic_constants::LOOKAHEAD_METERS);
        for _ in 0..self.lanes.len() {
            if distance > lookahead {
                break;
            }
            lane = if forward {
                self.straight_lanes[lane]?
            } else {
                self.previous_straight_lanes[lane]?
            } as usize;
            if lane == start {
                break;
            }
            let agent = if forward {
                self.tail_by_lane[lane]
            } else {
                self.leader_by_lane[lane]
            };
            let length = self.lanes[lane].length_meters;
            if agent != NO_AGENT {
                let position = self.pos_on_lane[agent];
                return Some((
                    agent,
                    distance + if forward { position } else { length - position },
                ));
            }
            distance += length;
        }
        None
    }

    fn next_forward_lane(&self, slot: usize) -> Option<(u32, bool)> {
        let lane = self.lane_id[slot] as usize;
        let fallback = || {
            self.straight_lanes[lane]
                .filter(|&next| !self.lanes[next as usize].closed)
                .or_else(|| {
                    self.next_lanes[lane]
                        .iter()
                        .copied()
                        .find(|&next| !self.lanes[next as usize].closed)
                })
                .map(|next| (next, false))
        };
        if self.route_is_invalid(slot) {
            return fallback();
        }
        let next = *self.routes[slot].get(self.route_step[slot] as usize + 1)?;
        if self.next_lanes[lane].contains(&next) {
            Some((next, true))
        } else {
            fallback()
        }
    }

    fn move_agent(
        &mut self,
        slot: usize,
        leader: Option<(usize, f64)>,
        delta_seconds: f64,
    ) -> Result<(), TrafficError> {
        let lane = self.lane_id[slot] as usize;
        if self.lanes[lane].closed
            && !self.reroute_requested[slot]
            && self.active_maneuver[slot] == NO_ZONE
        {
            self.speed[slot] = 0.0;
            self.accel[slot] = 0.0;
            self.state[slot] = AgentState::WaitingForConflict;
            self.stop_reason[slot] = if self.active_maneuver[slot] == NO_ZONE {
                AgentStopReason::IntersectionWait
            } else {
                AgentStopReason::ConflictZone
            };
            self.stuck_time[slot] += delta_seconds;
            return Ok(());
        }
        let was_moving = self.speed[slot] > f64::EPSILON;
        let was_waiting_to_merge = self.state[slot] == AgentState::WaitingForMerge;
        let desired_speed = self.desired_speed(slot);
        let acceleration = self.idm_acceleration(slot, desired_speed, leader);
        let next_speed = (self.speed[slot] + acceleration * delta_seconds).max(0.0);
        let mut distance = (self.speed[slot] + next_speed) * 0.5 * delta_seconds;
        let mut position = self.pos_on_lane[slot];
        self.accel[slot] = acceleration;
        self.state[slot] = AgentState::Driving;
        self.stop_reason[slot] = AgentStopReason::None;

        if self.active_maneuver[slot] == NO_ZONE {
            if let Some(maneuver) =
                self.next_maneuver_event(slot, lane, position, position + distance)
            {
                if self.try_reserve_maneuver(slot, maneuver) {
                    self.speed[slot] = next_speed;
                } else {
                    let stop_position = (self.maneuvers[maneuver].entry_distance
                        - self.vehicle_type[slot].length_meters() / 2.0
                        - f64::from(traffic_constants::idm::MINIMUM_GAP_METERS))
                    .max(position);
                    distance = stop_position - position;
                    self.speed[slot] = 0.0;
                    self.accel[slot] = -next_speed / delta_seconds;
                    self.state[slot] = AgentState::WaitingForConflict;
                    self.stop_reason[slot] = AgentStopReason::ConflictZone;
                    self.wait_ticks[slot] = self.wait_ticks[slot].saturating_add(1);
                }
            } else {
                self.speed[slot] = next_speed;
            }
        } else {
            self.speed[slot] = next_speed;
        }

        position += distance;
        if let Some(end) = self.merge_ends[lane] {
            let stop = (self.lanes[lane].length_meters
                - self.vehicle_type[slot].length_meters() / 2.0)
                .max(0.0);
            let reached_end = end.lane == lane && position >= stop;
            if reached_end {
                distance = (stop - self.pos_on_lane[slot]).max(0.0);
                position = stop;
                self.speed[slot] = 0.0;
                self.state[slot] = AgentState::WaitingForMerge;
                self.stop_reason[slot] = AgentStopReason::MergeWait;
            }
            if (was_moving && self.speed[slot] <= f64::EPSILON)
                || (reached_end && !was_waiting_to_merge && self.stuck_time[slot] == 0.0)
            {
                self.merge_metrics.stops += 1;
            }
        }
        let current_lane = self.lane_id[slot] as usize;
        if self.city_reached_destination(slot, position) {
            self.finish_city_trip(slot, Arrival::Reached);
            return self.remove_agent(slot, false);
        }
        let route_matches_destination =
            self.routes[slot].last().copied() == Some(self.destination_lane[slot]);
        if route_matches_destination
            && !self.reroute_requested[slot]
            && self.route_planner.ends_at_node(current_lane)
            && position
                >= self.lanes[current_lane].length_meters
                    - f64::from(traffic_constants::CONGESTION_PORTAL_LOOKAHEAD_METERS)
            && self.destination_tree_refreshed(slot)
        {
            self.reroute_requested[slot] = true;
            self.congestion_reroute_requested[slot] = true;
        }
        let mut remaining_transitions = self.lanes.len();
        while position >= self.lanes[self.lane_id[slot] as usize].length_meters
            && remaining_transitions > 0
        {
            let current_lane = self.lane_id[slot] as usize;
            let next_step = self.route_step[slot] as usize + 1;
            let Some((next_lane, on_route)) = self.next_forward_lane(slot) else {
                self.stop_reason[slot] = AgentStopReason::NoRoute;
                self.remove_agent(slot, true)?;
                return Ok(());
            };
            let next_lane_index = next_lane as usize;
            if self.lanes[next_lane_index].closed && self.active_maneuver[slot] == NO_ZONE {
                self.pos_on_lane[slot] = self.lanes[current_lane].length_meters;
                self.speed[slot] = 0.0;
                self.state[slot] = AgentState::WaitingForConflict;
                self.stop_reason[slot] = AgentStopReason::ClosedLane;
                return Ok(());
            }
            if !self
                .active_regions
                .contains(&self.lanes[next_lane_index].region)
            {
                self.stop_reason[slot] = AgentStopReason::ZoneEdge;
                self.finish_city_trip(slot, Arrival::Flow);
                self.remove_agent(slot, true)?;
                return Ok(());
            }
            if self
                .route_planner
                .crosses_node(current_lane, next_lane_index)
                && route_matches_destination
                && !self.reroute_requested[slot]
                && self.destination_tree_refreshed(slot)
            {
                self.reroute_requested[slot] = true;
                self.congestion_reroute_requested[slot] = true;
            }
            position -= self.lanes[current_lane].length_meters;
            if on_route {
                self.route_step[slot] = next_step as u32;
            } else {
                self.reroute_requested[slot] = true;
                self.congestion_reroute_requested[slot] = false;
            }
            self.target_lane[slot] = NO_LANE;
            self.transfer_agent(slot, next_lane, position);
            if self.city_reached_destination(slot, position) {
                self.finish_city_trip(slot, Arrival::Reached);
                return self.remove_agent(slot, false);
            }
            remaining_transitions -= 1;
        }

        if self.active[slot] {
            self.pos_on_lane[slot] = position;
            if self.speed[slot] <= f64::EPSILON {
                self.stuck_time[slot] += delta_seconds;
            } else {
                self.stuck_time[slot] = 0.0;
                self.stuck_reroute_attempted[slot] = false;
                self.wait_ticks[slot] = 0;
            }
            self.advance_maneuver_clearance(slot, distance);
        }
        Ok(())
    }

    fn route_is_invalid(&self, slot: usize) -> bool {
        self.reroute_requested[slot] && !self.congestion_reroute_requested[slot]
    }

    fn desired_speed(&self, slot: usize) -> f64 {
        let lane_index = self.lane_id[slot] as usize;
        let lane = &self.lanes[lane_index];
        let vehicle_type = self.vehicle_type[slot];
        let mut desired = lane
            .speed_limit_meters_per_second
            .min(vehicle_type.max_speed_meters_per_second());
        if vehicle_type == VehicleType::Truck
            && (lane.profile == "dirt" || lane.profile.starts_with("street"))
        {
            desired *= traffic_constants::TRUCK_SLOW_ROAD_SPEED_MULTIPLIER;
        }

        let lookahead = f64::from(traffic_constants::LOOKAHEAD_METERS);
        let corner_speed =
            f64::from(roads::TURN_CORNER_SPEED_KMH) * traffic_constants::METERS_PER_SECOND_PER_KMH;
        let braking =
            f64::from(traffic_constants::idm::COMFORTABLE_DECELERATION_METERS_PER_SECOND_SQUARED);
        if let Some(merge_end) = self.merge_ends[lane_index] {
            let remaining =
                (merge_end.distance - self.pos_on_lane[slot] - vehicle_type.length_meters() / 2.0)
                    .max(0.0);
            if remaining <= f64::from(traffic_constants::MERGE_BRAKING_DISTANCE_METERS) {
                desired = desired.min((2.0 * braking * remaining).sqrt());
            }
        }
        let step = self.route_step[slot] as usize;
        let current = [lane_index as u32];
        let route = if self.route_is_invalid(slot) {
            &current[..]
        } else {
            &self.routes[slot][step..]
        };
        let mut travelled = 0.0;
        for (route_index, &route_lane) in route.iter().enumerate() {
            let route_lane = route_lane as usize;
            if route_index != 0
                && !self.next_lanes[route[route_index - 1] as usize].contains(&(route_lane as u32))
            {
                break;
            }
            let lane = &self.lanes[route_lane];
            let start_distance = if route_index == 0 {
                self.pos_on_lane[slot]
            } else {
                0.0
            };
            for &turn_distance in &lane.turn_distances {
                if turn_distance < start_distance {
                    continue;
                }
                let distance_to_turn = travelled + turn_distance - start_distance;
                if distance_to_turn > lookahead {
                    break;
                }
                let limit = (corner_speed * corner_speed + 2.0 * braking * distance_to_turn).sqrt();
                desired = desired.min(limit);
            }
            travelled += lane.length_meters - start_distance;
            if travelled > lookahead {
                break;
            }
        }
        if self.active_maneuver[slot] == NO_ZONE {
            let stop_line_offset = vehicle_type.length_meters() / 2.0
                + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
            if let Some(maneuver) = self.lane_maneuvers[lane_index]
                .iter()
                .map(|index| &self.maneuvers[*index])
                .filter(|maneuver| {
                    maneuver.entry_distance - stop_line_offset >= self.pos_on_lane[slot]
                })
                .min_by(|first, second| first.entry_distance.total_cmp(&second.entry_distance))
            {
                let distance_to_stop =
                    maneuver.entry_distance - stop_line_offset - self.pos_on_lane[slot];
                let comfortable_deceleration = f64::from(
                    traffic_constants::idm::COMFORTABLE_DECELERATION_METERS_PER_SECOND_SQUARED,
                );
                desired = desired.min((2.0 * comfortable_deceleration * distance_to_stop).sqrt());
            }
        }
        desired
    }

    fn find_leader(&self, slot: usize) -> Option<(usize, f64)> {
        let lane = self.lane_id[slot] as usize;
        let immediate = self.leader_of_agent[slot];
        if immediate != NO_AGENT
            && self.active[immediate]
            && self.lane_id[immediate] as usize == lane
        {
            let gap = self.pos_on_lane[immediate]
                - self.pos_on_lane[slot]
                - self.vehicle_type[immediate].length_meters();
            return Some((immediate, gap));
        }

        let route = &self.routes[slot];
        let step = self.route_step[slot] as usize;
        let mut distance_to_lane = self.lanes[lane].length_meters - self.pos_on_lane[slot];
        if self.route_is_invalid(slot)
            || route
                .get(step + 1)
                .is_some_and(|next| !self.next_lanes[lane].contains(next))
        {
            return self.across_lane_boundary(lane, distance_to_lane, true).map(
                |(agent, distance)| (agent, distance - self.vehicle_type[agent].length_meters()),
            );
        }
        let mut previous_lane = lane;
        for &next_lane in route.iter().skip(step + 1) {
            if !self.next_lanes[previous_lane].contains(&next_lane) {
                break;
            }
            let next_lane = next_lane as usize;
            let candidate = self.tail_by_lane[next_lane];
            if candidate != NO_AGENT && candidate != slot {
                let gap = distance_to_lane + self.pos_on_lane[candidate]
                    - self.vehicle_type[candidate].length_meters();
                return Some((candidate, gap));
            }
            distance_to_lane += self.lanes[next_lane].length_meters;
            previous_lane = next_lane;
        }
        None
    }

    fn transfer_agent(&mut self, slot: usize, lane: u32, position: f64) {
        self.unlink_agent(slot);
        self.lane_id[slot] = lane;
        self.pos_on_lane[slot] = position;
        self.spawn_needs_rescan[lane as usize] = true;
        self.register_agent_on_lane(slot, lane as usize);
    }

    fn unlink_agent(&mut self, slot: usize) {
        let lane = self.lane_id[slot] as usize;
        let leader = self.leader_of_agent[slot];
        let follower = self.follower_of_agent[slot];
        if leader != NO_AGENT {
            self.follower_of_agent[leader] = follower;
        } else if self.leader_by_lane[lane] == slot {
            self.leader_by_lane[lane] = follower;
        }
        if follower != NO_AGENT {
            self.leader_of_agent[follower] = leader;
        } else if self.tail_by_lane[lane] == slot {
            self.tail_by_lane[lane] = leader;
        }
        self.leader_of_agent[slot] = NO_AGENT;
        self.follower_of_agent[slot] = NO_AGENT;
        self.spawn_needs_rescan[lane] = true;
    }

    fn register_agent_on_lane(&mut self, slot: usize, lane: usize) {
        let front = self.leader_by_lane[lane];
        if front == NO_AGENT {
            self.leader_by_lane[lane] = slot;
            self.tail_by_lane[lane] = slot;
            self.leader_of_agent[slot] = NO_AGENT;
            self.follower_of_agent[slot] = NO_AGENT;
            return;
        }

        if self.pos_on_lane[slot] > self.pos_on_lane[front] {
            self.leader_by_lane[lane] = slot;
            self.leader_of_agent[slot] = NO_AGENT;
            self.follower_of_agent[slot] = front;
            self.leader_of_agent[front] = slot;
            return;
        }

        let mut previous = front;
        let mut current = self.follower_of_agent[front];
        while current != NO_AGENT {
            if self.pos_on_lane[slot] > self.pos_on_lane[current] {
                break;
            }
            previous = current;
            current = self.follower_of_agent[current];
        }
        self.leader_of_agent[slot] = previous;
        self.follower_of_agent[slot] = current;
        self.follower_of_agent[previous] = slot;
        if current == NO_AGENT {
            self.tail_by_lane[lane] = slot;
        }
        if current != NO_AGENT {
            self.leader_of_agent[current] = slot;
        }
    }

    fn idm_acceleration(
        &self,
        slot: usize,
        desired_speed: f64,
        leader: Option<(usize, f64)>,
    ) -> f64 {
        let current_speed = self.speed[slot];
        let free_road_term = if desired_speed > 0.0 {
            (current_speed / desired_speed)
                .powf(f64::from(traffic_constants::idm::ACCELERATION_EXPONENT))
        } else {
            1.0
        };
        let mut interaction_term = 0.0;
        if let Some((leader, gap)) = leader {
            if gap <= f64::EPSILON {
                return -f64::from(
                    traffic_constants::idm::COMFORTABLE_DECELERATION_METERS_PER_SECOND_SQUARED,
                );
            }
            if gap <= f64::from(traffic_constants::LOOKAHEAD_METERS) {
                let delta_speed = current_speed - self.speed[leader];
                let root = (traffic_constants::idm::MAX_ACCELERATION_METERS_PER_SECOND_SQUARED
                    * f64::from(
                        traffic_constants::idm::COMFORTABLE_DECELERATION_METERS_PER_SECOND_SQUARED,
                    ))
                .sqrt();
                let desired_gap = f64::from(traffic_constants::idm::MINIMUM_GAP_METERS)
                    + (current_speed * traffic_constants::idm::DESIRED_TIME_HEADWAY_SECONDS
                        + current_speed * delta_speed / (2.0 * root))
                        .max(0.0);
                interaction_term = (desired_gap / gap).powi(2);
            }
        }
        traffic_constants::idm::MAX_ACCELERATION_METERS_PER_SECOND_SQUARED
            * (1.0 - free_road_term - interaction_term)
    }

    fn next_maneuver_event(&self, slot: usize, lane: usize, start: f64, end: f64) -> Option<usize> {
        let stop_line_offset = self.vehicle_type[slot].length_meters() / 2.0
            + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
        self.lane_maneuvers[lane].iter().copied().find(|maneuver| {
            let stop_line = self.maneuvers[*maneuver].entry_distance - stop_line_offset;
            stop_line >= start && stop_line <= end
        })
    }

    fn try_reserve_maneuver(&mut self, slot: usize, maneuver_index: usize) -> bool {
        let maneuver = &self.maneuvers[maneuver_index];
        let available = match maneuver.control {
            IntersectionControlKind::Priority => {
                Priority.can_reserve(&maneuver.maneuver, &self.conflict_owners, slot, self.tick)
            }
            IntersectionControlKind::Signal => {
                Signal.can_reserve(&maneuver.maneuver, &self.conflict_owners, slot, self.tick)
            }
        };
        if !available
            || !self.has_precedence(slot, maneuver_index)
            || !self.has_exit_space(slot, maneuver_index)
        {
            return false;
        }

        for &zone in &maneuver.zones {
            self.conflict_owners[zone] = slot;
        }
        self.active_maneuver[slot] = maneuver_index;
        self.maneuver_clearance_remaining[slot] = (maneuver.exit_distance
            + self.vehicle_type[slot].length_meters() / 2.0
            - self.pos_on_lane[slot])
            .max(0.0);
        self.wait_ticks[slot] = 0;
        match maneuver.control {
            IntersectionControlKind::Priority => Priority.on_enter(&maneuver.maneuver),
            IntersectionControlKind::Signal => Signal.on_enter(&maneuver.maneuver),
        }
        true
    }

    fn has_precedence(&self, slot: usize, maneuver_index: usize) -> bool {
        let maneuver = &self.maneuvers[maneuver_index];
        for &zone in &maneuver.zones {
            let pair = self.conflict_pairs[zone];
            let other_lane = if pair[0] == maneuver.lane {
                pair[1]
            } else if pair[1] == maneuver.lane {
                pair[0]
            } else {
                continue;
            };
            if other_lane >= self.lanes.len() {
                continue;
            }
            let other_maneuver = self.lane_maneuvers[other_lane]
                .iter()
                .copied()
                .find(|candidate| self.maneuvers[*candidate].zones.contains(&zone));
            let Some(other_maneuver) = other_maneuver else {
                continue;
            };
            let mut other_slot = self.leader_by_lane[other_lane];
            while other_slot != NO_AGENT {
                if other_slot != slot
                    && self.active[other_slot]
                    && self.lane_id[other_slot] as usize == other_lane
                    && self.competing_request_is_ready(other_slot, other_maneuver)
                    && self.requester_yields(slot, maneuver_index, other_slot, other_maneuver, zone)
                {
                    return false;
                }
                other_slot = self.follower_of_agent[other_slot];
            }
        }
        true
    }

    fn competing_request_is_ready(&self, slot: usize, maneuver_index: usize) -> bool {
        if self.state[slot] == AgentState::WaitingForConflict {
            return true;
        }
        let maneuver = &self.maneuvers[maneuver_index];
        let distance = (maneuver.entry_distance
            - self.vehicle_type[slot].length_meters() / 2.0
            - f64::from(traffic_constants::idm::MINIMUM_GAP_METERS)
            - self.pos_on_lane[slot])
            .max(0.0);
        let movement = (self.speed[slot] * traffic_constants::SIMULATION_STEP_SECONDS)
            .max(f64::from(traffic_constants::idm::MINIMUM_GAP_METERS));
        distance <= movement
    }

    fn requester_yields(
        &self,
        first_slot: usize,
        first_maneuver: usize,
        second_slot: usize,
        second_maneuver: usize,
        zone: usize,
    ) -> bool {
        let first = &self.maneuvers[first_maneuver];
        let second = &self.maneuvers[second_maneuver];
        let first_wait = self.wait_ticks[first_slot];
        let second_wait = self.wait_ticks[second_slot];
        let timeout = traffic_constants::INTERSECTION_WAIT_TIMEOUT_TICKS as u64;
        if first_wait >= timeout || second_wait >= timeout {
            if first_wait != second_wait {
                return first_wait < second_wait;
            }
            if first.maneuver.priority != second.maneuver.priority {
                return first.maneuver.priority < second.maneuver.priority;
            }
            return first_slot > second_slot;
        }
        if first.maneuver.priority != second.maneuver.priority {
            return first.maneuver.priority < second.maneuver.priority;
        }

        let center = self.conflict_points[zone];
        let first_right = is_to_the_right(first, second, center);
        let second_right = is_to_the_right(second, first, center);
        if first_right != second_right {
            return first_right;
        }

        let oncoming = first.incoming[0] * second.incoming[0]
            + first.incoming[1] * second.incoming[1]
            < -roads::LANE_TURN_MIN_SINE;
        if oncoming && first.left_turn != second.left_turn {
            return first.left_turn;
        }
        if first_wait != second_wait {
            return first_wait < second_wait;
        }
        first_slot > second_slot
    }

    fn has_exit_space(&self, slot: usize, maneuver_index: usize) -> bool {
        let maneuver = &self.maneuvers[maneuver_index];
        let route = &self.routes[slot];
        let step = self.route_step[slot] as usize;
        for &next_lane in route.iter().skip(step + 1) {
            let next_lane = next_lane as usize;
            let same_cluster = self.lane_maneuvers[next_lane]
                .iter()
                .any(|candidate| self.maneuvers[*candidate].cluster_id == maneuver.cluster_id);
            if same_cluster {
                continue;
            }
            let mut tail = self.tail_by_lane[next_lane];
            while tail != NO_AGENT
                && (!self.active[tail] || self.lane_id[tail] as usize != next_lane)
            {
                tail = self.leader_of_agent[tail];
            }
            if tail == NO_AGENT {
                return true;
            }
            let required_space = (self.vehicle_type[slot].length_meters()
                + self.vehicle_type[tail].length_meters())
                / 2.0
                + f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
            return self.pos_on_lane[tail] >= required_space;
        }
        true
    }

    fn advance_maneuver_clearance(&mut self, slot: usize, distance: f64) {
        let maneuver_index = self.active_maneuver[slot];
        if maneuver_index == NO_ZONE {
            return;
        }
        self.maneuver_clearance_remaining[slot] -= distance;
        if self.maneuver_clearance_remaining[slot] <= 0.0 {
            self.release_agent_maneuver(slot);
        }
    }

    fn release_agent_maneuver(&mut self, slot: usize) {
        let maneuver_index = self.active_maneuver[slot];
        if maneuver_index == NO_ZONE {
            return;
        }
        let maneuver = &self.maneuvers[maneuver_index];
        for &zone in &maneuver.zones {
            if self.conflict_owners[zone] == slot {
                self.conflict_owners[zone] = NO_AGENT;
            }
        }
        match maneuver.control {
            IntersectionControlKind::Priority => Priority.on_exit(&maneuver.maneuver),
            IntersectionControlKind::Signal => Signal.on_exit(&maneuver.maneuver),
        }
        self.active_maneuver[slot] = NO_ZONE;
        self.maneuver_clearance_remaining[slot] = 0.0;
        self.wait_ticks[slot] = 0;
    }

    fn remove_agent(&mut self, slot: usize, deposit: bool) -> Result<(), TrafficError> {
        if !self.active[slot] {
            return Ok(());
        }
        if deposit && !self.scheduled_trip[slot] {
            self.flow_level.deposit(self.vehicle_type[slot])?;
        }
        self.finish_city_trip(slot, Arrival::Lost);
        self.unlink_agent(slot);
        self.release_agent_maneuver(slot);
        self.active[slot] = false;
        self.lane_id[slot] = NO_LANE;
        self.target_lane[slot] = NO_LANE;
        self.destination_lane[slot] = NO_LANE;
        self.route_pending[slot] = false;
        self.routes[slot].clear();
        self.stuck_reroute_attempted[slot] = false;
        self.free_slots.push(slot);
        Ok(())
    }

    fn handle_stuck_agents(&mut self) -> Result<(), TrafficError> {
        for slot in 0..self.capacity {
            if !self.active[slot] {
                continue;
            }
            if self.stuck_time[slot] > f64::from(traffic_constants::STUCK_REMOVAL_SECONDS) {
                self.remove_agent(slot, false)?;
                self.debug_counters.stuck_removals += 1;
            } else if self.stuck_time[slot] > f64::from(traffic_constants::STUCK_REROUTE_SECONDS)
                && !self.stuck_reroute_attempted[slot]
            {
                self.stuck_reroute_attempted[slot] = true;
                self.debug_counters.stuck_reroutes += 1;
                self.reroute_requested[slot] = true;
                self.enqueue_route_search(slot);
            }
        }
        Ok(())
    }

    fn random_unit(&mut self) -> f64 {
        f64::from(self.next_random()) / (f64::from(u32::MAX) + 1.0)
    }

    fn next_random(&mut self) -> u32 {
        self.random_state = self
            .random_state
            .wrapping_mul(traffic_constants::RANDOM_MULTIPLIER as u32)
            .wrapping_add(traffic_constants::RANDOM_INCREMENT as u32);
        self.random_state
    }

    fn capture_frame(&mut self) {
        let next = 1 - self.current_frame;
        let tick = self.tick;
        let origin = self.origin;
        let lanes = &self.lanes;
        let lane_ids = &self.lane_id;
        let positions = &self.pos_on_lane;
        let vehicle_types = &self.vehicle_type;
        let vehicle_ids = &self.vehicle_ids;
        let active = &self.active;
        let output = &mut self.frames[next];
        output.entries.clear();
        output.tick = tick;
        for slot in 0..self.capacity {
            if !active[slot] {
                continue;
            }
            let lane = &lanes[lane_ids[slot] as usize];
            let (point, dx, dy, dz) = sample_lane(lane, positions[slot]);
            output.entries.push(FrameEntry {
                vehicle_id: vehicle_ids[slot],
                values: [
                    point.x - origin[0],
                    point.y - origin[1],
                    point.z - origin[2],
                    dx.atan2(dz),
                    -dy.atan2(dx.hypot(dz)),
                    vehicle_types[slot].type_index(),
                ],
            });
        }
        output
            .entries
            .sort_unstable_by_key(|entry| entry.vehicle_id);
        self.current_frame = next;
    }
}

fn find_straight_lanes(lanes: &[SimLane], next_lanes: &[Vec<u32>]) -> Vec<Option<u32>> {
    next_lanes
        .iter()
        .enumerate()
        .map(|(from, choices)| {
            let incoming = direction_at_distance(&lanes[from], lanes[from].length_meters);
            choices.iter().copied().find(|&to| {
                let outgoing = direction_at_distance(&lanes[to as usize], 0.0);
                incoming[0] * outgoing[0] + incoming[1] * outgoing[1]
                    >= 1.0 - traffic_constants::TURN_COSINE_TOLERANCE
            })
        })
        .collect()
}

fn is_merge(lanes: &[SimLane], from: usize, to: usize) -> bool {
    lanes[from].profile == "ramp" && lanes[to].profile == "highway"
}

fn find_merge_ends(
    lanes: &[SimLane],
    next_lanes: &[Vec<u32>],
    lateral_lanes: &[Vec<u32>],
) -> Vec<Option<MergeEnd>> {
    let can_merge = |from: usize| {
        lateral_lanes[from]
            .iter()
            .any(|&to| is_merge(lanes, from, to as usize))
    };
    let mut remaining = vec![None; lanes.len()];
    let mut predecessors = vec![Vec::new(); lanes.len()];
    let mut ends = VecDeque::new();
    for (from, next) in next_lanes.iter().enumerate() {
        if !can_merge(from) {
            continue;
        }
        match next.as_slice() {
            [] => {
                remaining[from] = Some(MergeEnd {
                    lane: from,
                    distance: lanes[from].length_meters,
                });
                ends.push_back(from);
            }
            [to] if can_merge(*to as usize) => predecessors[*to as usize].push(from),
            _ => {}
        }
    }
    while let Some(lane) = ends.pop_front() {
        for &from in &predecessors[lane] {
            remaining[from] = remaining[lane].map(|end| MergeEnd {
                lane: end.lane,
                distance: end.distance + lanes[from].length_meters,
            });
            ends.push_back(from);
        }
    }
    remaining
}

fn build_sim_lane(lane: GraphLane) -> SimLane {
    let mut distances = Vec::with_capacity(lane.points.len());
    distances.push(0.0);
    for pair in lane.points.windows(2) {
        let length = point_distance(pair[0], pair[1]);
        distances.push(distances.last().copied().unwrap_or_default() + length);
    }
    let mut turn_distances = Vec::new();
    for (index, points) in lane.points.windows(3).enumerate() {
        let first = points[0];
        let before = points[1];
        let after = points[2];
        let incoming = (before.x - first.x, before.z - first.z);
        let outgoing = (after.x - before.x, after.z - before.z);
        let incoming_length = incoming.0.hypot(incoming.1);
        let outgoing_length = outgoing.0.hypot(outgoing.1);
        if incoming_length <= f64::EPSILON || outgoing_length <= f64::EPSILON {
            continue;
        }
        let cosine = (incoming.0 * outgoing.0 + incoming.1 * outgoing.1)
            / (incoming_length * outgoing_length);
        if cosine.abs() <= traffic_constants::TURN_COSINE_TOLERANCE {
            turn_distances.push(distances[index + 1]);
        }
    }
    let length_meters = distances.last().copied().unwrap_or_default();
    SimLane {
        id: lane.id,
        profile: lane.profile,
        region: lane.region,
        segment_index: usize::MAX,
        congestion_speed_ratio: 1.0,
        priority: lane.priority,
        speed_limit_meters_per_second: lane.speed_kmh
            * traffic_constants::METERS_PER_SECOND_PER_KMH,
        drivable: matches!(lane.lane_type, RoadLaneType::Drive | RoadLaneType::Aux),
        closed: lane.closed,
        points: lane.points,
        distances,
        turn_distances,
        length_meters,
    }
}

fn direction_at_distance(lane: &SimLane, distance: f64) -> [f64; 2] {
    let index = lane
        .distances
        .partition_point(|point_distance| *point_distance < distance)
        .saturating_sub(1)
        .min(lane.points.len() - 2);
    let start = lane.points[index];
    let end = lane.points[index + 1];
    let dx = end.x - start.x;
    let dz = end.z - start.z;
    let length = dx.hypot(dz);
    if length <= f64::EPSILON {
        [0.0, 0.0]
    } else {
        [dx / length, dz / length]
    }
}

fn direction_after_distance(lane: &SimLane, distance: f64) -> [f64; 2] {
    let index = lane
        .distances
        .partition_point(|point_distance| *point_distance <= distance)
        .saturating_sub(1)
        .min(lane.points.len() - 2);
    let start = lane.points[index];
    let end = lane.points[index + 1];
    let dx = end.x - start.x;
    let dz = end.z - start.z;
    let length = dx.hypot(dz);
    if length <= f64::EPSILON {
        [0.0, 0.0]
    } else {
        [dx / length, dz / length]
    }
}

fn is_to_the_right(first: &SimManeuver, second: &SimManeuver, center: GraphPoint) -> bool {
    let right = [first.incoming[1], -first.incoming[0]];
    let first_offset = [first.approach[0] - center.x, first.approach[1] - center.z];
    let second_offset = [second.approach[0] - center.x, second.approach[1] - center.z];
    let relative = [
        second_offset[0] - first_offset[0],
        second_offset[1] - first_offset[1],
    ];
    relative[0] * right[0] + relative[1] * right[1] > f64::EPSILON
}

fn closest_distance_along_lane(lane: &SimLane, point: GraphPoint) -> f64 {
    let mut closest_distance = 0.0;
    let mut closest_squared_distance = f64::INFINITY;
    for (index, pair) in lane.points.windows(2).enumerate() {
        let dx = pair[1].x - pair[0].x;
        let dy = pair[1].y - pair[0].y;
        let dz = pair[1].z - pair[0].z;
        let length_squared = dx * dx + dy * dy + dz * dz;
        let fraction = if length_squared <= f64::EPSILON {
            0.0
        } else {
            (((point.x - pair[0].x) * dx + (point.y - pair[0].y) * dy + (point.z - pair[0].z) * dz)
                / length_squared)
                .clamp(0.0, 1.0)
        };
        let x = pair[0].x + fraction * dx;
        let y = pair[0].y + fraction * dy;
        let z = pair[0].z + fraction * dz;
        let squared_distance =
            (point.x - x).powi(2) + (point.y - y).powi(2) + (point.z - z).powi(2);
        if squared_distance < closest_squared_distance {
            closest_squared_distance = squared_distance;
            closest_distance = lane.distances[index]
                + fraction * (lane.distances[index + 1] - lane.distances[index]);
        }
    }
    closest_distance
}

fn point_distance(first: GraphPoint, second: GraphPoint) -> f64 {
    (second.x - first.x)
        .hypot(second.y - first.y)
        .hypot(second.z - first.z)
}

fn sample_lane(lane: &SimLane, position: f64) -> (GraphPoint, f64, f64, f64) {
    let mut index = lane
        .distances
        .partition_point(|distance| *distance < position);
    index = index.saturating_sub(1).min(lane.points.len() - 2);
    let start = lane.points[index];
    let end = lane.points[index + 1];
    let segment_length = lane.distances[index + 1] - lane.distances[index];
    let fraction = if segment_length > 0.0 {
        ((position - lane.distances[index]) / segment_length).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (
        GraphPoint {
            x: start.x + (end.x - start.x) * fraction,
            y: start.y + (end.y - start.y) * fraction,
            z: start.z + (end.z - start.z) * fraction,
        },
        end.x - start.x,
        end.y - start.y,
        end.z - start.z,
    )
}

fn interpolate_values(
    previous: [f64; traffic_constants::VEHICLE_FRAME_COMPONENTS as usize],
    current: [f64; traffic_constants::VEHICLE_FRAME_COMPONENTS as usize],
    alpha: f64,
) -> [f64; traffic_constants::VEHICLE_FRAME_COMPONENTS as usize] {
    let yaw_delta = (current[3] - previous[3] + std::f64::consts::PI)
        .rem_euclid(std::f64::consts::TAU)
        - std::f64::consts::PI;
    [
        previous[0] + (current[0] - previous[0]) * alpha,
        previous[1] + (current[1] - previous[1]) * alpha,
        previous[2] + (current[2] - previous[2]) * alpha,
        (previous[3] + yaw_delta * alpha).rem_euclid(std::f64::consts::TAU),
        previous[4] + (current[4] - previous[4]) * alpha,
        current[5],
    ]
}

#[wasm_bindgen]
pub struct WasmTrafficSimulation {
    simulation: TrafficSimulation,
}

#[wasm_bindgen]
impl WasmTrafficSimulation {
    #[wasm_bindgen(constructor)]
    pub fn new(graph_json: &str, seed: u32) -> Result<Self, JsValue> {
        Self::with_capacity(
            graph_json,
            seed,
            traffic_constants::DEFAULT_AGENT_CAPACITY as u32,
        )
    }

    #[wasm_bindgen(js_name = withCapacity)]
    pub fn with_capacity(graph_json: &str, seed: u32, capacity: u32) -> Result<Self, JsValue> {
        let graph: LaneGraph = serde_json::from_str(graph_json)
            .map_err(|error| JsValue::from_str(&format!("invalid lane graph: {error}")))?;
        let simulation = TrafficSimulation::new(graph, seed, capacity as usize)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Self { simulation })
    }

    #[wasm_bindgen(js_name = setTimeScale)]
    pub fn set_time_scale(&mut self, scale: u32) -> Result<(), JsValue> {
        self.simulation
            .set_time_scale(scale)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = setActiveRegions)]
    pub fn set_active_regions(&mut self, regions_json: &str) -> Result<(), JsValue> {
        let regions: Vec<[i32; 2]> = serde_json::from_str(regions_json)
            .map_err(|error| JsValue::from_str(&format!("invalid active regions: {error}")))?;
        self.simulation
            .set_active_regions(regions)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = spawnRandom)]
    pub fn spawn_random(&mut self, count: u32) -> u32 {
        self.simulation.spawn_random(count as usize) as u32
    }

    pub fn advance(
        &mut self,
        elapsed_seconds: f64,
        origin_x: f64,
        origin_y: f64,
        origin_z: f64,
    ) -> Result<u32, JsValue> {
        self.simulation
            .advance(elapsed_seconds, [origin_x, origin_y, origin_z])
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    pub fn frame(&self, interpolation: f64) -> Result<Vec<f64>, JsValue> {
        self.simulation
            .frame(interpolation)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = frameVehicleIds)]
    pub fn frame_vehicle_ids(&self) -> Vec<u64> {
        self.simulation.frame_vehicle_ids()
    }

    #[wasm_bindgen(js_name = gameTimeSeconds)]
    pub fn game_time_seconds(&self) -> f64 {
        self.simulation.game_time_seconds()
    }

    #[wasm_bindgen(js_name = activeCount)]
    pub fn active_count(&self) -> u32 {
        self.simulation.active_count() as u32
    }

    #[wasm_bindgen(js_name = exportTrafficState)]
    pub fn export_traffic_state(&self) -> Vec<u8> {
        self.simulation.export_traffic_state()
    }

    #[wasm_bindgen(js_name = exportState)]
    pub fn export_state(&self) -> Vec<u8> {
        self.simulation.export_traffic_state()
    }

    #[wasm_bindgen(js_name = importTrafficState)]
    pub fn import_traffic_state(&mut self, bytes: &[u8]) -> Result<String, JsValue> {
        let reason = self
            .simulation
            .import_traffic_state(bytes)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serde_json::to_string(&reason).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = importState)]
    pub fn import_state(&mut self, bytes: &[u8]) -> Result<String, JsValue> {
        self.import_traffic_state(bytes)
    }

    #[wasm_bindgen(js_name = flowBalance)]
    pub fn flow_balance(&self) -> String {
        serde_json::to_string(&self.simulation.flow_balance())
            .expect("flow balance is always serializable")
    }

    #[wasm_bindgen(js_name = congestionData)]
    pub fn congestion_data(&self) -> String {
        serde_json::to_string(&self.simulation.congestion_data())
            .expect("congestion data is always serializable")
    }

    #[wasm_bindgen(js_name = debugRoute)]
    pub fn debug_route(&self, vehicle_id: u64) -> String {
        serde_json::to_string(&self.simulation.debug_route(vehicle_id))
            .expect("debug route is always serializable")
    }

    #[wasm_bindgen(js_name = routeMetrics)]
    pub fn route_metrics(&self) -> String {
        serde_json::to_string(self.simulation.route_search_metrics())
            .expect("route metrics are always serializable")
    }

    #[wasm_bindgen(js_name = invalidateRouteCache)]
    pub fn invalidate_route_cache(&mut self, regions_json: &str) -> Result<u32, JsValue> {
        let regions: Vec<[i32; 2]> = serde_json::from_str(regions_json)
            .map_err(|error| JsValue::from_str(&format!("invalid route regions: {error}")))?;
        Ok(self.simulation.invalidate_route_cache(regions) as u32)
    }

    #[wasm_bindgen(js_name = setLaneClosed)]
    pub fn set_lane_closed(&mut self, lane_id: &str, closed: bool) -> bool {
        self.simulation.set_lane_closed(lane_id, closed)
    }

    #[wasm_bindgen(js_name = closeLane)]
    pub fn close_lane(&mut self, lane_id: &str) -> bool {
        self.simulation.close_lane(lane_id)
    }

    #[wasm_bindgen(js_name = openLane)]
    pub fn open_lane(&mut self, lane_id: &str) -> bool {
        self.simulation.open_lane(lane_id)
    }

    #[wasm_bindgen(js_name = removeAgentsOnLanes)]
    pub fn remove_agents_on_lanes(&mut self, lane_ids_json: &str) -> Result<u32, JsValue> {
        let lane_ids: Vec<String> = serde_json::from_str(lane_ids_json)
            .map_err(|error| JsValue::from_str(&format!("invalid removed lane IDs: {error}")))?;
        self.simulation
            .remove_agents_on_lanes(&lane_ids)
            .map(|removed| removed as u32)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = debugCounters)]
    pub fn debug_counters(&self) -> String {
        serde_json::to_string(&self.simulation.debug_counters())
            .expect("traffic debug counters are always serializable")
    }

    #[wasm_bindgen(js_name = tickStats)]
    pub fn tick_stats(&mut self) -> String {
        serde_json::to_string(&self.simulation.tick_stats())
            .expect("traffic tick stats are always serializable")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::road_catalog::RoadLaneType;
    use crate::roads::{
        build_lane_graph, ConflictZone, GraphConnection, GraphConnectionKind, PlacedRoad,
    };

    fn lane(id: &str, points: Vec<GraphPoint>, region: [i32; 2]) -> GraphLane {
        GraphLane {
            id: id.into(),
            road_id: id.into(),
            profile: "street".into(),
            lane_type: RoadLaneType::Drive,
            speed_kmh: 50.0,
            priority: 1,
            points,
            kink45: false,
            closed: false,
            region,
        }
    }

    fn point(x: f64, z: f64) -> GraphPoint {
        GraphPoint { x, y: 0.0, z }
    }

    fn connection(from: &str, to: &str, kind: GraphConnectionKind) -> GraphConnection {
        GraphConnection {
            from_lane: from.into(),
            to_lane: to.into(),
            kind,
        }
    }

    fn route_ids(
        simulation: &mut TrafficSimulation,
        start: &str,
        goal: &str,
        vehicle_type: VehicleType,
        bias: f64,
    ) -> Option<Vec<String>> {
        let start = simulation.lanes.iter().position(|lane| lane.id == start)?;
        let goal = simulation.lanes.iter().position(|lane| lane.id == goal)?;
        simulation
            .route_planner
            .find_route(start, goal, vehicle_type, bias)
            .map(|route| {
                route
                    .into_iter()
                    .map(|lane| simulation.lanes[lane as usize].id.clone())
                    .collect()
            })
    }

    #[test]
    fn time_cost_prefers_longer_faster_highway_to_city_street() {
        let mut city = lane("city", vec![point(10.0, 0.0), point(1310.0, 0.0)], [0, 0]);
        city.speed_kmh = 50.0;
        let mut highway = lane(
            "highway",
            vec![point(10.0, 5.0), point(1610.0, 5.0)],
            [0, 0],
        );
        highway.profile = "highway".into();
        highway.speed_kmh = 110.0;
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                    city,
                    highway,
                    lane("goal", vec![point(1610.0, 0.0), point(1620.0, 0.0)], [0, 0]),
                ],
                connections: vec![
                    connection("start", "city", GraphConnectionKind::Continue),
                    connection("start", "highway", GraphConnectionKind::Continue),
                    connection("city", "goal", GraphConnectionKind::Continue),
                    connection("highway", "goal", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();

        let sigma = f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA);
        let buckets = traffic_constants::ROUTE_DRIVER_BIAS_BUCKETS as usize;
        let mut highway_choices = 0;
        for bucket in 0..buckets {
            let bias = (bucket as f64 / (buckets - 1) as f64 * 2.0 - 1.0) * sigma;
            let route =
                route_ids(&mut simulation, "start", "goal", VehicleType::CarA, bias).unwrap();
            highway_choices += usize::from(route.contains(&"highway".to_owned()));
        }
        assert!(simulation.lanes[2].length_meters > simulation.lanes[1].length_meters);
        assert!(
            highway_choices * 2 > buckets,
            "only {highway_choices}/{buckets} drivers chose the highway"
        );

        simulation.lanes[2].congestion_speed_ratio = 0.1;
        simulation.invalidate_route_cache([[0, 0]]);
        let mut congested_city_choices = 0;
        for bucket in 0..buckets {
            let bias = (bucket as f64 / (buckets - 1) as f64 * 2.0 - 1.0) * sigma;
            let route =
                route_ids(&mut simulation, "start", "goal", VehicleType::CarA, bias).unwrap();
            congested_city_choices += usize::from(route.contains(&"city".to_owned()));
        }
        assert!(
            congested_city_choices * 2 > buckets,
            "only {congested_city_choices}/{buckets} drivers chose the city route under congestion"
        );
    }

    #[test]
    fn congestion_sampling_smooths_speed_and_density_at_the_configured_interval() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![lane(
                    "segment",
                    vec![point(0.0, 0.0), point(200.0, 0.0)],
                    [0, 0],
                )],
                ..LaneGraph::default()
            },
            7,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        let slot = (0..simulation.capacity)
            .find(|&slot| simulation.active[slot])
            .unwrap();
        simulation.speed[slot] = 0.0;

        simulation.sample_congestion(4.9);
        assert_eq!(simulation.congestion_data()[0].vehicle_count, 0);
        simulation.sample_congestion(0.1);

        let data = simulation.congestion_data();
        let data = &data[0];
        assert_eq!(data.vehicle_count, 1);
        assert!((data.speed_ratio - 0.75).abs() < 1e-9);
        assert!((data.density_vehicles_per_lane_km - 1.25).abs() < 1e-9);
    }

    #[test]
    fn congestion_reroutes_only_for_a_large_gain_and_does_not_flip_back() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                    lane("old", vec![point(10.0, 0.0), point(110.0, 0.0)], [0, 0]),
                    lane("detour", vec![point(10.0, 1.0), point(110.0, 1.0)], [0, 0]),
                    lane("goal", vec![point(110.0, 0.0), point(120.0, 0.0)], [0, 0]),
                ],
                connections: vec![
                    connection("start", "old", GraphConnectionKind::Continue),
                    connection("start", "detour", GraphConnectionKind::Continue),
                    connection("old", "goal", GraphConnectionKind::Continue),
                    connection("detour", "goal", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        let slot = (0..simulation.capacity)
            .find(|&slot| simulation.active[slot])
            .unwrap();
        let old_lane = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "old")
            .unwrap();
        let detour_lane = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "detour")
            .unwrap();
        let goal_lane = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "goal")
            .unwrap();
        simulation.route_requests.clear();
        simulation.route_pending[slot] = false;
        simulation.destination_lane[slot] = goal_lane as u32;
        simulation.routes[slot] = vec![0, old_lane as u32, goal_lane as u32];
        simulation.route_step[slot] = 0;
        simulation.driver_bias[slot] = 0.0;
        simulation.congestion_epoch = 1;

        let queue_congestion_route = |simulation: &mut TrafficSimulation| {
            simulation.route_pending[slot] = true;
            simulation.congestion_reroute_requested[slot] = true;
            let lookup_counted = !simulation.route_planner.request_tree_for_trip(
                simulation.lane_id[slot] as usize,
                simulation.destination_lane[slot] as usize,
                simulation.vehicle_type[slot],
                false,
            );
            simulation.route_requests.push_back(RouteRequest {
                queued_tick: simulation.tick,
                lookup_counted,
                work: RouteWork::Reroute {
                    slot,
                    vehicle_id: simulation.vehicle_ids[slot],
                    congestion_only: true,
                },
            });
        };

        simulation.lanes[old_lane].congestion_speed_ratio = 0.8;
        queue_congestion_route(&mut simulation);
        simulation.service_route_queue();
        assert_eq!(simulation.routes[slot][1], old_lane as u32);

        simulation.lanes[old_lane].congestion_speed_ratio = 0.1;
        simulation.invalidate_route_cache([[0, 0]]);
        queue_congestion_route(&mut simulation);
        simulation.service_route_queue();
        assert_eq!(simulation.routes[slot][1], detour_lane as u32);

        simulation.lanes[old_lane].congestion_speed_ratio = 1.0;
        simulation.invalidate_route_cache([[0, 0]]);
        queue_congestion_route(&mut simulation);
        simulation.service_route_queue();
        assert_eq!(simulation.routes[slot][1], detour_lane as u32);
    }

    #[test]
    fn congestion_reroute_keeps_moving_through_a_road_node() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("portal", vec![point(0.0, 0.0), point(100.0, 0.0)], [0, 0]),
                    lane(
                        "destination",
                        vec![point(100.0, 0.0), point(200.0, 0.0)],
                        [1, 0],
                    ),
                ],
                connections: vec![connection(
                    "portal",
                    "destination",
                    GraphConnectionKind::Continue,
                )],
                ..LaneGraph::default()
            },
            7,
            2,
        )
        .unwrap();
        simulation.route_planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[0],
        );
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        let slot = (0..simulation.capacity)
            .find(|&slot| simulation.active[slot])
            .unwrap();
        simulation.route_requests.clear();
        simulation.route_pending[slot] = false;
        simulation.routes[slot] = vec![0, 1];
        simulation.route_step[slot] = 0;
        simulation.destination_lane[slot] = 1;
        simulation.pos_on_lane[slot] = 99.0;
        simulation.speed[slot] = 5.0;
        simulation.congestion_epoch = 1;
        assert!(simulation
            .route_planner
            .find_route(0, 1, VehicleType::CarA, 0.0)
            .is_some());
        simulation
            .route_planner
            .advance_trees(f64::INFINITY, || 0.0);
        let taken = simulation
            .route_planner
            .tree_generation(0, 1, VehicleType::CarA)
            .unwrap();
        simulation.route_tree_generation[slot] = taken;

        // Same tree as the current route: a recheck could not change it.
        simulation.move_agent(slot, None, 0.1).unwrap();
        assert!(!simulation.reroute_requested[slot]);
        assert!(simulation.route_requests.is_empty());

        simulation.route_planner.refresh_all_trees();
        simulation
            .route_planner
            .advance_trees(f64::INFINITY, || 0.0);
        assert!(
            simulation
                .route_planner
                .tree_generation(0, 1, VehicleType::CarA)
                .unwrap()
                > taken
        );
        simulation.pos_on_lane[slot] = 99.0;
        simulation.speed[slot] = 5.0;

        simulation.move_agent(slot, None, 0.1).unwrap();

        assert_eq!(simulation.lane_id[slot], 0);
        assert!(simulation.pos_on_lane[slot] > 99.0);
        assert!(simulation.speed[slot] >= 5.0);
        assert!(simulation.reroute_requested[slot]);
        assert!(simulation.congestion_reroute_requested[slot]);
        assert_eq!(simulation.next_forward_lane(slot), Some((1, true)));
        for _ in 0..3 {
            simulation.move_agent(slot, None, 0.1).unwrap();
        }
        assert_eq!(simulation.lane_id[slot], 1);
        assert_eq!(simulation.route_step[slot], 1);
        assert!(simulation.speed[slot] >= 5.0);
        simulation.enqueue_route_search(slot);
        simulation.service_route_queue();
        assert!(!simulation.reroute_requested[slot]);
        assert_eq!(simulation.routes[slot].last(), Some(&1));
    }

    #[test]
    fn half_closed_highway_increases_detour_share_over_two_game_minutes() {
        let mut city = lane("city", vec![point(10.0, 0.0), point(1310.0, 0.0)], [0, 0]);
        city.speed_kmh = 50.0;
        let mut highway_open = lane(
            "highway-open",
            vec![point(10.0, 5.0), point(1610.0, 5.0)],
            [0, 0],
        );
        highway_open.profile = "highway".into();
        highway_open.speed_kmh = 110.0;
        let mut highway_closed = lane(
            "highway-closed",
            vec![point(10.0, 10.0), point(1610.0, 10.0)],
            [0, 0],
        );
        highway_closed.profile = "highway".into();
        highway_closed.speed_kmh = 110.0;
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                    city,
                    highway_open,
                    highway_closed,
                    lane("goal", vec![point(1610.0, 0.0), point(1620.0, 0.0)], [0, 0]),
                ],
                connections: vec![
                    connection("start", "city", GraphConnectionKind::Continue),
                    connection("start", "highway-open", GraphConnectionKind::Continue),
                    connection("start", "highway-closed", GraphConnectionKind::Continue),
                    connection("city", "goal", GraphConnectionKind::Continue),
                    connection("highway-open", "goal", GraphConnectionKind::Continue),
                    connection("highway-closed", "goal", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            4,
        )
        .unwrap();
        assert!(simulation.set_lane_closed("highway-closed", true));
        let highway_lane = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "highway-open")
            .unwrap();
        let goal_lane = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "goal")
            .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, highway_lane));
        let jam_slot = (0..simulation.capacity)
            .find(|&slot| simulation.active[slot])
            .unwrap();
        simulation.route_requests.clear();
        simulation.route_pending[jam_slot] = false;
        simulation.routes[jam_slot] = vec![highway_lane as u32, goal_lane as u32];
        simulation.destination_lane[jam_slot] = goal_lane as u32;
        simulation.speed[jam_slot] = 0.0;

        let sigma = f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA);
        let buckets = traffic_constants::ROUTE_DRIVER_BIAS_BUCKETS as usize;
        let detour_share = |simulation: &mut TrafficSimulation| {
            (0..buckets)
                .filter(|&bucket| {
                    let bias = (bucket as f64 / (buckets - 1) as f64 * 2.0 - 1.0) * sigma;
                    route_ids(simulation, "start", "goal", VehicleType::CarA, bias)
                        .is_some_and(|route| route.contains(&"city".to_owned()))
                })
                .count()
        };
        let initial_detour_share = detour_share(&mut simulation);
        let mut previous_detour_share = initial_detour_share;
        let ticks_per_sample = (traffic_constants::CONGESTION_SAMPLE_SECONDS as usize)
            * traffic_constants::SIMULATION_STEP_SECONDS.recip() as usize;
        let samples = 120 / traffic_constants::CONGESTION_SAMPLE_SECONDS as usize;
        for _ in 0..samples {
            for _ in 0..ticks_per_sample {
                simulation.tick().unwrap();
                simulation.speed[jam_slot] = 0.0;
            }
            let current_detour_share = detour_share(&mut simulation);
            assert!(
                current_detour_share >= previous_detour_share,
                "detour share fell from {previous_detour_share} to {current_detour_share}"
            );
            previous_detour_share = current_detour_share;
        }

        let start = f64::from(traffic_constants::GAME_DAY_SECONDS)
            * f64::from(traffic_constants::GAME_START_HOUR)
            / f64::from(traffic_constants::HOURS_PER_DAY);
        assert!((simulation.game_time_seconds() - start - 120.0).abs() < 1e-8);
        assert!(
            previous_detour_share > initial_detour_share,
            "detour share stayed at {previous_detour_share} from initial {initial_detour_share}"
        );
        assert!(previous_detour_share * 2 > buckets);
    }

    #[test]
    fn closed_intersection_lane_reroutes_without_stuck_vehicles_after_three_minutes() {
        let simulation_graph = LaneGraph {
            lanes: vec![
                lane("approach", vec![point(0.0, 0.0), point(100.0, 0.0)], [0, 0]),
                lane("closed", vec![point(100.0, 0.0), point(110.0, 0.0)], [0, 0]),
                lane(
                    "detour",
                    vec![point(100.0, 10.0), point(300.0, 10.0)],
                    [0, 0],
                ),
                lane("goal", vec![point(110.0, 0.0), point(310.0, 0.0)], [0, 0]),
            ],
            connections: vec![
                connection("approach", "closed", GraphConnectionKind::Continue),
                connection("approach", "detour", GraphConnectionKind::Continue),
                connection("closed", "goal", GraphConnectionKind::Continue),
                connection("detour", "goal", GraphConnectionKind::Continue),
            ],
            ..LaneGraph::default()
        };
        let mut simulation = TrafficSimulation::new(simulation_graph, 7, 1).unwrap();
        let approach = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "approach")
            .unwrap();
        let goal = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "goal")
            .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, approach));
        let slot = (0..simulation.capacity)
            .find(|&slot| simulation.active[slot])
            .unwrap();
        simulation.destination_lane[slot] = goal as u32;
        simulation.route_pending[slot] = false;
        simulation.route_requests.clear();
        simulation.enqueue_route_search(slot);
        simulation.tick = (f64::from(traffic_constants::ROUTE_TREE_WAIT_SECONDS)
            / traffic_constants::SIMULATION_STEP_SECONDS) as u64;
        let initial = simulation.route_planner.find_route(
            approach,
            goal,
            VehicleType::CarA,
            simulation.driver_bias[slot],
        );
        simulation.routes[slot].clear();
        simulation.routes[slot].extend(initial.unwrap_or_default());
        assert!(
            simulation.routes[slot]
                .iter()
                .any(|&lane| simulation.lanes[lane as usize].id == "closed"),
            "initial route: {:?}",
            simulation.routes[slot]
                .iter()
                .map(|&lane| simulation.lanes[lane as usize].id.as_str())
                .collect::<Vec<_>>()
        );

        assert!(simulation.close_lane("closed"));
        simulation.tick += (f64::from(traffic_constants::ROUTE_TREE_WAIT_SECONDS)
            / traffic_constants::SIMULATION_STEP_SECONDS) as u64;
        let detour = simulation.route_planner.find_route(
            approach,
            goal,
            VehicleType::CarA,
            simulation.driver_bias[slot],
        );
        simulation.routes[slot].clear();
        simulation.routes[slot].extend(detour.unwrap_or_default());
        assert!(simulation.routes[slot]
            .iter()
            .any(|&lane| simulation.lanes[lane as usize].id == "detour"));
        assert!(!simulation.routes[slot]
            .iter()
            .any(|&lane| simulation.lanes[lane as usize].id == "closed"));

        for _ in 0..(180.0 / traffic_constants::SIMULATION_STEP_SECONDS) as usize {
            simulation.tick().unwrap();
        }
        let counters = simulation.debug_counters();
        assert_eq!(counters.stuck_vehicles, 0);
        assert_eq!(counters.stuck_removals, 0);
        assert!(simulation.open_lane("closed"));
    }

    #[test]
    fn stuck_agents_reroute_once_after_sixty_seconds_and_are_counted_after_removal_threshold() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![lane(
                    "lane",
                    vec![point(0.0, 0.0), point(10_000.0, 0.0)],
                    [0, 0],
                )],
                ..LaneGraph::default()
            },
            7,
            1,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        let slot = (0..simulation.capacity)
            .find(|&slot| simulation.active[slot])
            .unwrap();

        simulation.stuck_time[slot] = 60.0;
        simulation.handle_stuck_agents().unwrap();
        assert_eq!(simulation.debug_counters().stuck_reroutes, 0);
        simulation.stuck_time[slot] = 60.1;
        simulation.handle_stuck_agents().unwrap();
        simulation.handle_stuck_agents().unwrap();
        assert_eq!(simulation.debug_counters().stuck_reroutes, 1);
        assert_eq!(simulation.active_count(), 1);

        simulation.stuck_time[slot] = 180.0;
        simulation.handle_stuck_agents().unwrap();
        assert_eq!(simulation.active_count(), 1);
        simulation.stuck_time[slot] = 180.1;
        simulation.handle_stuck_agents().unwrap();
        assert_eq!(simulation.active_count(), 0);
        assert_eq!(simulation.debug_counters().stuck_removals, 1);
    }

    #[test]
    fn removing_road_under_a_thousand_agents_counts_only_removed_lane_occupants() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane(
                        "removed",
                        vec![point(0.0, 0.0), point(10_000.0, 0.0)],
                        [0, 0],
                    ),
                    lane(
                        "kept",
                        vec![point(0.0, 10.0), point(10_000.0, 10.0)],
                        [0, 0],
                    ),
                ],
                ..LaneGraph::default()
            },
            7,
            1000,
        )
        .unwrap();
        for lane_index in [0, 1] {
            for _ in 0..500 {
                assert!(simulation.spawn_on_lane(VehicleType::CarA, lane_index));
            }
        }

        assert_eq!(
            simulation
                .remove_agents_on_lanes(&["removed".to_owned()])
                .unwrap(),
            500
        );
        assert_eq!(simulation.active_count(), 500);
        assert_eq!(simulation.debug_counters().removed_lane_agents, 500);
        assert_eq!(simulation.debug_counters().stuck_removals, 0);
        assert_eq!(simulation.flow_balance(), [0; 4]);
        simulation.tick().unwrap();
        assert_eq!(simulation.active_count(), 500);
    }

    #[test]
    fn equal_time_alternatives_distribute_routes_across_driver_biases() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                    lane(
                        "route-a",
                        vec![point(10.0, 0.0), point(1010.0, 0.0)],
                        [0, 0],
                    ),
                    lane(
                        "route-b",
                        vec![point(10.0, 5.0), point(1010.0, 5.0)],
                        [0, 0],
                    ),
                    lane("goal", vec![point(1010.0, 0.0), point(1020.0, 0.0)], [0, 0]),
                ],
                connections: vec![
                    connection("start", "route-a", GraphConnectionKind::Continue),
                    connection("start", "route-b", GraphConnectionKind::Continue),
                    connection("route-a", "goal", GraphConnectionKind::Continue),
                    connection("route-b", "goal", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();
        let buckets = traffic_constants::ROUTE_DRIVER_BIAS_BUCKETS as usize;
        let sigma = f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA);
        let mut routes = [0usize; 2];
        for bucket in 0..buckets {
            let bias = (bucket as f64 / (buckets - 1) as f64 * 2.0 - 1.0) * sigma;
            for _ in 0..30 {
                let route =
                    route_ids(&mut simulation, "start", "goal", VehicleType::CarA, bias).unwrap();
                let choice = usize::from(route.contains(&"route-b".to_owned()));
                routes[choice] += 1;
            }
        }
        let share = routes[0].max(routes[1]) as f64 / routes.iter().sum::<usize>() as f64;
        assert!(share <= 0.70, "route split was {routes:?}");
    }

    #[test]
    fn destination_tree_matches_a_star_and_resumes_after_budgeted_steps() {
        let start = lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]);
        let goal = lane("goal", vec![point(170.0, 0.0), point(180.0, 0.0)], [0, 0]);
        let mut lanes = vec![start, goal];
        let mut connections = Vec::new();
        // More branches than one clock stride, so the budget really interrupts the build.
        for index in 0..traffic_constants::ROUTE_TREE_CLOCK_STRIDE * 2 {
            let branch = format!("branch-{index}");
            lanes.push(lane(
                &branch,
                vec![
                    point(10.0, f64::from(index) * 2.0),
                    point(110.0, f64::from(index) * 2.0),
                ],
                [0, 0],
            ));
            connections.push(connection("start", &branch, GraphConnectionKind::Continue));
            connections.push(connection(&branch, "goal", GraphConnectionKind::Continue));
        }
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes,
                connections,
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();
        let start = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "start")
            .unwrap();
        let goal = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "goal")
            .unwrap();
        let bias = 0.0;
        let mut search_clock = 0.0;
        assert!(matches!(
            simulation.route_planner.route_with_budget(
                start,
                goal,
                VehicleType::CarA,
                bias,
                false,
                true,
                false,
                3.0,
                &mut || {
                    search_clock += 1.0;
                    search_clock
                },
            ),
            routing::TreeRouteLookup::Pending
        ));
        assert!(!simulation.route_planner.search_pending());
        assert!(matches!(
            simulation.route_planner.route_with_budget(
                start,
                goal,
                VehicleType::CarA,
                bias,
                false,
                true,
                true,
                f64::INFINITY,
                &mut || 0.0,
            ),
            routing::TreeRouteLookup::Ready(Some(_))
        ));
        assert_eq!(simulation.route_search_metrics().cache_misses, 1);
        assert_eq!(simulation.route_search_metrics().route_trees, 0);
        assert!(matches!(
            simulation.route_planner.route_from_tree(
                start,
                goal,
                VehicleType::CarA,
                bias,
                false,
                false,
                false,
            ),
            routing::TreeRouteLookup::Pending
        ));

        let mut clock = 0.0;
        simulation.route_planner.advance_trees(4.0, || {
            clock += 1.0;
            clock
        });
        assert!(matches!(
            simulation.route_planner.route_from_tree(
                start,
                goal,
                VehicleType::CarA,
                bias,
                false,
                false,
                true,
            ),
            routing::TreeRouteLookup::Pending
        ));
        let mut lookup = simulation.route_planner.route_from_tree(
            start,
            goal,
            VehicleType::CarA,
            bias,
            false,
            false,
            true,
        );
        while matches!(lookup, routing::TreeRouteLookup::Pending) {
            simulation
                .route_planner
                .advance_trees(f64::INFINITY, || 0.0);
            lookup = simulation.route_planner.route_from_tree(
                start,
                goal,
                VehicleType::CarA,
                bias,
                false,
                false,
                true,
            );
        }
        let tree_cost = simulation
            .route_planner
            .tree_cost(start, goal, VehicleType::CarA)
            .unwrap();
        let a_star_cost = simulation
            .route_planner
            .a_star_cost(start, goal, VehicleType::CarA, bias)
            .unwrap();
        assert!((tree_cost - a_star_cost).abs() < 1e-9);
        let tree_route = match simulation.route_planner.route_from_tree(
            start,
            goal,
            VehicleType::CarA,
            bias,
            false,
            false,
            true,
        ) {
            routing::TreeRouteLookup::Ready(Some(route)) => route,
            _ => panic!("completed destination tree did not provide a route"),
        };
        let tree_route: Vec<_> = tree_route
            .into_iter()
            .map(|lane| simulation.lanes[lane as usize].id.clone())
            .collect();
        assert_eq!(
            tree_route,
            route_ids(&mut simulation, "start", "goal", VehicleType::CarA, bias).unwrap()
        );
    }

    #[test]
    fn two_marker_accesses_in_one_cell_share_a_tree_and_keep_the_exact_destination() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: [
                    ("start", 130.0, 150.0),
                    ("entrance", 150.0, 170.0),
                    ("first", 170.0, 180.0),
                    ("second", 180.0, 191.0),
                ]
                .into_iter()
                .map(|(id, from, to)| lane(id, vec![point(from, 0.0), point(to, 0.0)], [0, 0]))
                .collect(),
                connections: [
                    ("start", "entrance"),
                    ("entrance", "first"),
                    ("first", "second"),
                ]
                .into_iter()
                .map(|(from, to)| connection(from, to, GraphConnectionKind::Continue))
                .collect(),
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();
        simulation.route_planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[0, 1, 2, 3],
        );
        for goal in ["first", "second"] {
            assert!(route_ids(&mut simulation, "start", goal, VehicleType::CarA, 0.0).is_some());
        }
        simulation
            .route_planner
            .advance_trees(f64::INFINITY, || 0.0);
        let builds = simulation.route_search_metrics().route_tree_builds;
        assert_eq!(builds, 1);
        assert_eq!(
            route_ids(&mut simulation, "start", "second", VehicleType::CarA, 0.0).unwrap(),
            ["start", "entrance", "first", "second"]
        );
        assert_eq!(simulation.route_search_metrics().cache_hits, 1);
        assert_eq!(simulation.route_search_metrics().route_tree_builds, builds);
    }

    #[test]
    fn prioritized_cell_builds_preempt_refreshes() {
        let branched = |profile: &str| {
            let mut lanes = vec![
                lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                lane("goal", vec![point(170.0, 0.0), point(180.0, 0.0)], [0, 0]),
                lane("goal-2", vec![point(330.0, 0.0), point(340.0, 0.0)], [0, 0]),
            ];
            let mut connections = vec![
                connection("goal", "goal-2", GraphConnectionKind::Continue),
                connection("start", "goal-2", GraphConnectionKind::Continue),
            ];
            for index in 0..traffic_constants::ROUTE_TREE_CLOCK_STRIDE * 2 {
                let branch = format!("branch-{index}");
                lanes.push(lane(
                    &branch,
                    vec![
                        point(10.0, f64::from(index) * 2.0),
                        point(110.0, f64::from(index) * 2.0),
                    ],
                    [0, 0],
                ));
                connections.push(connection("start", &branch, GraphConnectionKind::Continue));
                connections.push(connection(&branch, "goal", GraphConnectionKind::Continue));
            }
            for lane in &mut lanes {
                lane.profile = profile.into();
            }
            TrafficSimulation::new(
                LaneGraph {
                    lanes,
                    connections,
                    ..LaneGraph::default()
                },
                7,
                0,
            )
            .unwrap()
        };
        let index = |simulation: &TrafficSimulation, id: &str| {
            simulation
                .lanes
                .iter()
                .position(|lane| lane.id == id)
                .unwrap()
        };

        let mut highway = branched("highway");
        let sigma = f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA);
        for (vehicle, bias) in [
            (VehicleType::CarA, -sigma),
            (VehicleType::CarB, sigma),
            (VehicleType::Truck, 0.0),
        ] {
            assert!(route_ids(&mut highway, "start", "goal", vehicle, bias).is_some());
        }
        highway.route_planner.advance_trees(f64::INFINITY, || 0.0);
        assert_eq!(highway.route_planner.metrics().route_trees, 1);

        let mut street = branched("street");
        let (start, goal_2) = (index(&street, "start"), index(&street, "goal-2"));
        assert!(route_ids(&mut street, "start", "goal", VehicleType::CarA, 0.0).is_some());
        street.route_planner.advance_trees(f64::INFINITY, || 0.0);
        street.route_planner.refresh_all_trees();
        let mut clock = 0.0;
        street.route_planner.advance_trees(4.0, || {
            clock += 1.0;
            clock
        });
        assert!(street.route_planner.is_building(index(&street, "goal")));
        assert!(matches!(
            street.route_planner.route_from_tree(
                start,
                goal_2,
                VehicleType::CarA,
                0.0,
                false,
                false,
                false
            ),
            routing::TreeRouteLookup::Pending
        ));
        clock = 0.0;
        street.route_planner.advance_trees(2.0, || {
            clock += 1.0;
            clock
        });
        assert!(street.route_planner.is_building(goal_2));
        assert_eq!(street.route_planner.metrics().route_trees, 1);
        street.route_planner.advance_trees(f64::INFINITY, || 0.0);
        assert_eq!(street.route_planner.metrics().route_trees, 2);
        assert!(route_ids(&mut street, "start", "goal", VehicleType::Truck, 0.0).is_some());
        street.route_planner.advance_trees(f64::INFINITY, || 0.0);
        assert_eq!(street.route_planner.metrics().route_trees, 3);
    }

    #[test]
    fn one_way_dead_end_is_a_valid_destination_not_a_through_route() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                    lane(
                        "one-way-end",
                        vec![point(10.0, 0.0), point(20.0, 0.0)],
                        [0, 0],
                    ),
                    lane("through", vec![point(10.0, 5.0), point(20.0, 5.0)], [0, 0]),
                    lane("goal", vec![point(20.0, 5.0), point(30.0, 5.0)], [0, 0]),
                ],
                connections: vec![
                    connection("start", "one-way-end", GraphConnectionKind::Continue),
                    connection("start", "through", GraphConnectionKind::Continue),
                    connection("through", "goal", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();

        let destination_route = route_ids(
            &mut simulation,
            "start",
            "one-way-end",
            VehicleType::CarA,
            0.0,
        )
        .unwrap();
        assert_eq!(destination_route, ["start", "one-way-end"]);
        let through_route =
            route_ids(&mut simulation, "start", "goal", VehicleType::CarA, 0.0).unwrap();
        assert_eq!(through_route, ["start", "through", "goal"]);
        assert!(!through_route.contains(&"one-way-end".to_owned()));
    }

    #[test]
    fn road_route_crosses_regions_and_invalidates_affected_trees() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                    lane(
                        "portal-out",
                        vec![point(10.0, 0.0), point(640.0, 0.0)],
                        [0, 0],
                    ),
                    lane(
                        "portal-in",
                        vec![point(640.0, 0.0), point(650.0, 0.0)],
                        [1, 0],
                    ),
                    lane("goal", vec![point(650.0, 0.0), point(660.0, 0.0)], [1, 0]),
                ],
                connections: vec![
                    connection("start", "portal-out", GraphConnectionKind::Continue),
                    connection("portal-out", "portal-in", GraphConnectionKind::Continue),
                    connection("portal-in", "goal", GraphConnectionKind::Continue),
                ],
                portals: vec![crate::roads::LanePortal {
                    from_lane: "portal-out".into(),
                    to_lane: "portal-in".into(),
                    from_region: [0, 0],
                    to_region: [1, 0],
                    point: point(640.0, 0.0),
                }],
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();
        let goal = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "goal")
            .unwrap();
        simulation.route_planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[goal],
        );

        let expected = ["start", "portal-out", "portal-in", "goal"];
        assert_eq!(
            route_ids(&mut simulation, "start", "goal", VehicleType::CarA, 0.0,).unwrap(),
            expected
        );
        let misses = simulation.route_search_metrics().cache_misses;
        simulation
            .route_planner
            .advance_trees(f64::INFINITY, || 0.0);
        route_ids(&mut simulation, "start", "goal", VehicleType::CarA, 0.0).unwrap();
        assert!(simulation.route_search_metrics().cache_hits > 0);
        assert!(simulation.invalidate_route_cache([[0, 0]]) > 0);
        route_ids(&mut simulation, "start", "goal", VehicleType::CarA, 0.0).unwrap();
        assert!(simulation.route_search_metrics().cache_misses > misses);
    }

    #[test]
    fn road_edit_keeps_trees_on_unchanged_edges_in_the_same_region() {
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: [
                    ("a", 0.0, 0.0),
                    ("b", 10.0, 0.0),
                    ("c", 0.0, 200.0),
                    ("d", 10.0, 200.0),
                ]
                .into_iter()
                .map(|(id, x, z)| lane(id, vec![point(x, z), point(x + 10.0, z)], [0, 0]))
                .collect(),
                connections: vec![
                    connection("a", "b", GraphConnectionKind::Continue),
                    connection("c", "d", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();
        let goal_b = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "b")
            .unwrap();
        let goal_d = simulation
            .lanes
            .iter()
            .position(|lane| lane.id == "d")
            .unwrap();
        simulation.route_planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[goal_b, goal_d],
        );
        assert!(route_ids(&mut simulation, "a", "b", VehicleType::CarA, 0.0).is_some());
        assert!(route_ids(&mut simulation, "c", "d", VehicleType::CarA, 0.0).is_some());
        simulation
            .route_planner
            .advance_trees(f64::INFINITY, || 0.0);
        simulation.lanes[goal_b].closed = true;
        let mut planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[goal_b, goal_d],
        );
        planner.inherit_cache(&simulation.route_planner);
        simulation.route_planner = planner;
        assert_eq!(simulation.route_search_metrics().invalidations, 1);
        assert!(route_ids(&mut simulation, "a", "b", VehicleType::CarA, 0.0).is_none());
        assert_eq!(
            route_ids(&mut simulation, "c", "d", VehicleType::CarA, 0.0).unwrap(),
            ["c", "d"]
        );
        assert_eq!(simulation.route_search_metrics().cache_hits, 1);
    }

    #[test]
    fn road_route_ignores_dead_end_branches_with_and_without_a_cell_tree() {
        let mut graph = LaneGraph {
            lanes: vec![
                lane("start", vec![point(0.0, 0.0), point(10.0, 0.0)], [0, 0]),
                lane("exit", vec![point(10.0, 0.0), point(14.0, 0.0)], [0, 0]),
                lane("outside", vec![point(14.0, 0.0), point(24.0, 0.0)], [1, 0]),
                lane("entry", vec![point(24.0, 0.0), point(30.0, 0.0)], [0, 0]),
                lane("goal", vec![point(30.0, 0.0), point(40.0, 0.0)], [0, 0]),
                lane(
                    "detour",
                    vec![point(10.0, 0.0), point(20.0, 200.0), point(30.0, 0.0)],
                    [0, 0],
                ),
            ],
            connections: [
                ("start", "exit"),
                ("exit", "outside"),
                ("outside", "entry"),
                ("entry", "goal"),
                ("start", "detour"),
                ("detour", "goal"),
            ]
            .into_iter()
            .map(|(from, to)| connection(from, to, GraphConnectionKind::Continue))
            .collect(),
            ..LaneGraph::default()
        };
        for index in 1..=12 {
            let exit = format!("slow-exit-{index}");
            let outside = format!("dead-end-{index}");
            let z = 200.0 + f64::from(index);
            graph
                .lanes
                .push(lane(&exit, vec![point(10.0, 0.0), point(10.0, z)], [0, 0]));
            graph.lanes.push(lane(
                &outside,
                vec![point(10.0, z), point(10.0, z + 10.0)],
                [1, 0],
            ));
            graph
                .connections
                .push(connection("start", &exit, GraphConnectionKind::Continue));
            graph
                .connections
                .push(connection(&exit, &outside, GraphConnectionKind::Continue));
        }
        let mut simulation = TrafficSimulation::new(graph, 7, 0).unwrap();
        let expected = ["start", "exit", "outside", "entry", "goal"];
        assert_eq!(
            route_ids(&mut simulation, "start", "goal", VehicleType::CarA, 0.0).unwrap(),
            expected
        );
        assert_eq!(simulation.route_search_metrics().cache_misses, 1);
        simulation
            .route_planner
            .advance_trees(f64::INFINITY, || 0.0);
        let searches = simulation.route_search_metrics().searches;
        assert_eq!(
            route_ids(&mut simulation, "start", "goal", VehicleType::CarA, 0.0).unwrap(),
            expected
        );
        assert_eq!(simulation.route_search_metrics().searches, searches);
        assert_eq!(simulation.route_search_metrics().cache_hits, 1);
    }

    #[test]
    fn road_search_contracts_five_thousand_lanes_across_regions() {
        let segment_count = 5_000usize;
        let tile = f64::from(crate::constants::grid::METERS_PER_TILE);
        let mut lanes = Vec::with_capacity(segment_count);
        let mut connections = Vec::with_capacity(segment_count - 1);
        let mut portals = Vec::new();
        for index in 0..segment_count {
            let column = index % 1024;
            let row = index / 1024;
            let (start_x, end_x) = if row % 2 == 0 {
                (column as f64 * tile, (column + 1) as f64 * tile)
            } else {
                ((1024 - column) as f64 * tile, (1023 - column) as f64 * tile)
            };
            let z = row as f64 * tile;
            let region_x = (((start_x + end_x) * 0.5)
                / f64::from(crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE))
            .floor() as i32;
            let region_z = (z + tile * 0.5)
                .div_euclid(f64::from(
                    crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE,
                ))
                .floor() as i32;
            lanes.push(lane(
                &format!("segment-{index}"),
                vec![point(start_x, z), point(end_x, z)],
                [region_x, region_z],
            ));
            if index + 1 == segment_count {
                continue;
            }
            let from = format!("segment-{index}");
            let to = format!("segment-{}", index + 1);
            connections.push(connection(&from, &to, GraphConnectionKind::Continue));
            let next_column = (index + 1) % 1024;
            let next_row = (index + 1) / 1024;
            let (next_start_x, next_end_x) = if next_row % 2 == 0 {
                (next_column as f64 * tile, (next_column + 1) as f64 * tile)
            } else {
                (
                    (1024 - next_column) as f64 * tile,
                    (1023 - next_column) as f64 * tile,
                )
            };
            let next_z = next_row as f64 * tile;
            let next_region_x = (((next_start_x + next_end_x) * 0.5)
                / f64::from(crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE))
            .floor() as i32;
            let next_region_z = (next_z + tile * 0.5)
                .div_euclid(f64::from(
                    crate::constants::grid::METERS_PER_SIMULATION_REGION_EDGE,
                ))
                .floor() as i32;
            if [next_region_x, next_region_z] != [region_x, region_z] {
                portals.push(crate::roads::LanePortal {
                    from_lane: from,
                    to_lane: to,
                    from_region: [region_x, region_z],
                    to_region: [next_region_x, next_region_z],
                    point: point(end_x, z),
                });
            }
        }
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes,
                connections,
                portals,
                ..LaneGraph::default()
            },
            7,
            0,
        )
        .unwrap();

        let route = route_ids(
            &mut simulation,
            "segment-0",
            "segment-4999",
            VehicleType::CarA,
            0.0,
        )
        .unwrap();
        assert_eq!(route.len(), segment_count);
        assert_eq!(route.first().map(String::as_str), Some("segment-0"));
        assert_eq!(route.last().map(String::as_str), Some("segment-4999"));
        assert_eq!(simulation.route_search_metrics().nodes_expanded, 0);
        let cache_hits = simulation.route_search_metrics().cache_hits;
        route_ids(
            &mut simulation,
            "segment-0",
            "segment-4999",
            VehicleType::CarA,
            0.0,
        )
        .unwrap();
        assert!(simulation.route_search_metrics().cache_hits > cache_hits);
    }

    #[test]
    fn selected_vehicle_debug_route_returns_planned_lane_ids() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 11, 1).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        assert_eq!(simulation.frame_vehicle_ids(), vec![1]);
        assert_eq!(simulation.debug_route(1), Some(vec!["lane-0".into()]));
        assert_eq!(simulation.debug_route(999), None);
        let selected = simulation.debug_vehicle(1).unwrap();
        assert_eq!(selected.vehicle_type, "car_b");
        assert_eq!(selected.current_lane_id, "lane-0");
        assert_eq!(selected.current_goal.as_deref(), Some("lane-1"));
        assert!(simulation.debug_vehicle(999).is_none());
        assert_eq!(simulation.debug_counters().trips_per_minute, 1);
        simulation.tick().unwrap();
        assert_eq!(simulation.frame_vehicle_ids(), vec![1]);
        assert!(simulation
            .debug_route(1)
            .is_some_and(|route| route.len() >= 2));
        let window_ticks = (f64::from(traffic_constants::MINUTES_PER_HOUR)
            / traffic_constants::SIMULATION_STEP_SECONDS) as usize;
        for _ in 0..window_ticks {
            simulation.tick().unwrap();
        }
        assert_eq!(simulation.debug_counters().trips_per_minute, 0);
    }

    #[test]
    fn local_route_subgraph_contains_only_cell_and_border_neighbors() {
        assert!(routing::adjacent_destination_cells((3, 4), (3, 4)));
        assert!(routing::adjacent_destination_cells((3, 4), (4, 5)));
        assert!(!routing::adjacent_destination_cells((3, 4), (5, 4)));
    }

    #[test]
    fn route_request_expires_after_maximum_wait_with_partial_fallback() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 11, 1).unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        simulation.destination_lane[0] = 1;
        simulation.route_planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[0, 1],
        );
        simulation.route_requests.clear();
        simulation.route_pending.fill(false);
        let lookup_counted =
            !simulation
                .route_planner
                .request_tree_for_trip(0, 1, VehicleType::CarA, false);
        simulation.route_pending[0] = true;
        simulation.route_requests.push_back(RouteRequest {
            queued_tick: simulation.tick,
            lookup_counted,
            work: RouteWork::Reroute {
                slot: 0,
                vehicle_id: simulation.vehicle_ids[0],
                congestion_only: false,
            },
        });
        let mut calls = 0;
        simulation.service_routes(|| {
            calls += 1;
            if calls == 1 {
                0.0
            } else {
                f64::from(traffic_constants::ROUTE_BUDGET_MS)
            }
        });
        assert!(simulation.route_pending[0]);
        assert_eq!(simulation.route_requests.len(), 1);

        simulation.tick = (f64::from(traffic_constants::ROUTE_MAX_WAIT_SECONDS)
            / traffic_constants::SIMULATION_STEP_SECONDS) as u64
            + 1;
        simulation.service_route_queue();
        assert!(simulation.route_requests.is_empty());
        assert!(simulation.route_search_metrics().searches >= 1);
        assert_eq!(simulation.stop_reason[0], AgentStopReason::None);
    }

    #[test]
    fn cold_cell_routes_are_served_without_waiting_for_a_tree() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 11, 2).unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 1));
        let slots: Vec<_> = (0..simulation.capacity)
            .filter(|&slot| simulation.active[slot])
            .collect();
        let [waiting, ready] = slots[..] else {
            panic!("expected two vehicles");
        };
        simulation.destination_lane[waiting] = 1;
        simulation.destination_lane[ready] = 1;
        simulation.route_planner = RoutePlanner::new(
            &simulation.lanes,
            &simulation.next_lanes,
            &simulation.lateral_lanes,
            &simulation.lane_maneuvers,
            &simulation.maneuvers,
            &[0, 1],
        );
        simulation.route_requests.clear();
        simulation.route_pending.fill(false);
        simulation.enqueue_route_search(waiting);
        simulation.enqueue_route_search(ready);
        assert!(simulation.route_requests[0].lookup_counted);

        simulation.tick = (f64::from(traffic_constants::ROUTE_TREE_WAIT_SECONDS)
            / traffic_constants::SIMULATION_STEP_SECONDS) as u64;
        simulation.serve_route_requests(f64::from(traffic_constants::ROUTE_BUDGET_MS), &mut || 0.0);

        assert!(!simulation.route_pending[ready]);
        assert!(!simulation.route_pending[waiting]);
        assert!(simulation.route_requests.is_empty());
        assert_eq!(simulation.routes[waiting], [0, 1]);
        assert_eq!(simulation.route_search_metrics().route_trees, 0);
    }

    #[test]
    fn route_can_move_to_parallel_lane_before_the_planned_change() {
        let straight = |id, x, z| lane(id, vec![point(x, z), point(x + 30.0, z)], [0, 0]);
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    straight("a0", 0.0, 0.0),
                    straight("a1", 30.0, 0.0),
                    straight("b0", 0.0, 4.0),
                    straight("b1", 30.0, 4.0),
                    straight("exit", 60.0, 4.0),
                ],
                connections: vec![
                    connection("a0", "a1", GraphConnectionKind::Continue),
                    connection("a0", "b0", GraphConnectionKind::LaneChange),
                    connection("b0", "b1", GraphConnectionKind::Continue),
                    connection("a1", "b1", GraphConnectionKind::LaneChange),
                    connection("b1", "exit", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            1,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        simulation.route_pending[0] = false;
        simulation.routes[0] = vec![0, 1, 3, 4];
        simulation.tick().unwrap();
        assert_eq!(simulation.lane_id[0], 0);
        simulation.pos_on_lane[0] = 10.0;
        simulation.tick().unwrap();
        assert_eq!(simulation.lane_id[0], 2);
        assert_eq!(simulation.routes[0], [2, 3, 4]);
        assert_eq!(simulation.pending_reroutes().count(), 0);
    }

    #[test]
    fn fast_rear_neighbor_on_previous_tile_blocks_change_and_requests_reroute() {
        let straight = |id, x, z| lane(id, vec![point(x, z), point(x + 10.0, z)], [0, 0]);
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![
                    straight("a", 0.0, 0.0),
                    straight("straight", 10.0, 0.0),
                    straight("b", 0.0, 4.0),
                    straight("behind", -10.0, 4.0),
                ],
                connections: vec![
                    connection("a", "straight", GraphConnectionKind::Continue),
                    connection("a", "b", GraphConnectionKind::LaneChange),
                    connection("behind", "b", GraphConnectionKind::Continue),
                ],
                ..LaneGraph::default()
            },
            7,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 3));
        simulation.route_pending.fill(false);
        simulation.routes[0] = vec![0, 2];
        simulation.routes[1] = vec![3, 2];
        simulation.pos_on_lane[0] = 9.9;
        simulation.speed[0] = 2.0;
        simulation.pos_on_lane[1] = 9.9;
        simulation.speed[1] = 12.0;
        simulation.tick().unwrap();
        assert_eq!(simulation.lane_id[0], 1);
        assert_eq!(simulation.pending_reroutes().next(), Some((1, 1)));
    }

    fn on_ramp_graph(length_tiles: i32) -> LaneGraph {
        let road = |id: &str, x, z| PlacedRoad {
            id: id.into(),
            x,
            z,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: u16::MAX,
        };
        let roads = (-8..length_tiles + 12)
            .map(|z| road("core:highway/straight", 0, z))
            .chain((-1..=length_tiles).map(|z| road("core:ramp/straight", 1, z)))
            .collect::<Vec<_>>();
        build_lane_graph(&roads).unwrap()
    }

    #[test]
    fn tiled_ramp_waits_at_its_end_and_merges_when_highway_reopens() {
        let tile = f64::from(crate::constants::grid::METERS_PER_TILE);
        for length_tiles in [2, 4, 8] {
            let mut graph = on_ramp_graph(length_tiles);
            for lane in &mut graph.lanes {
                lane.closed |= lane.profile == "highway";
            }
            let mut simulation = TrafficSimulation::new(graph, 7, 1).unwrap();
            let (entry, remaining) = simulation
                .merge_ends
                .iter()
                .enumerate()
                .filter_map(|(lane, end)| end.map(|end| (lane, end.distance)))
                .max_by(|first, second| first.1.total_cmp(&second.1))
                .expect("real ramp must produce an acceleration lane");
            assert_eq!(remaining, f64::from(length_tiles) * tile);
            assert!(simulation.spawn_on_lane(VehicleType::CarA, entry));
            for _ in 0..300 {
                simulation.tick().unwrap();
            }
            assert_eq!(simulation.state[0], AgentState::WaitingForMerge);
            assert_eq!(simulation.merge_metrics().stops, 1);
            assert_eq!(simulation.merge_metrics().completed, 0);
            assert_eq!(simulation.active_count(), 1);
            for lane in &mut simulation.lanes {
                lane.closed &= lane.profile != "highway";
            }
            simulation.tick().unwrap();
            assert_eq!(
                simulation.lanes[simulation.lane_id[0] as usize].profile,
                "highway"
            );
            assert_eq!(simulation.merge_metrics().completed, 1);
            assert_eq!(simulation.merge_metrics().elapsed_ticks, 300);
        }
    }

    #[test]
    fn the_same_gap_is_rejected_near_the_end_of_the_acceleration_lane() {
        let straight = |id, z| lane(id, vec![point(0.0, z), point(100.0, z)], [0, 0]);
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![straight("ramp", 0.0), straight("highway", 4.0)],
                ..LaneGraph::default()
            },
            7,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 1));
        simulation.tick().unwrap();
        simulation.pos_on_lane[1] = 32.0;
        simulation.speed.fill(5.0);
        assert!(simulation.can_change_lane(0, 1, 20.0, Some(20.0)));
        assert!(!simulation.can_change_lane(0, 1, 20.0, Some(2.0)));
    }

    #[test]
    fn tiled_highway_ramp_drains_after_ten_simulated_minutes_under_load() {
        let mut simulation = TrafficSimulation::new(on_ramp_graph(4), 7, 64).unwrap();
        let entry = simulation
            .merge_ends
            .iter()
            .enumerate()
            .filter_map(|(lane, end)| end.map(|end| (lane, end.distance)))
            .max_by(|first, second| first.1.total_cmp(&second.1))
            .unwrap()
            .0;
        let mut highway_entry = simulation.lateral_lanes[entry][0] as usize;
        while let Some(previous) = simulation.previous_straight_lanes[highway_entry] {
            highway_entry = previous as usize;
        }
        let ticks_per_second = traffic_constants::SIMULATION_STEP_SECONDS.recip() as usize;
        let load_ticks = 10 * 60 * ticks_per_second;
        let drain_ticks = 30 * ticks_per_second;
        let mut admitted = 0;
        let mut highway_admitted = 0;
        let mut highway_route = vec![highway_entry as u32];
        while let Some(next) = simulation.straight_lanes[*highway_route.last().unwrap() as usize] {
            highway_route.push(next);
        }
        let mut ramp_route = vec![entry as u32];
        while let Some(next) = simulation.straight_lanes[*ramp_route.last().unwrap() as usize] {
            ramp_route.push(next);
        }
        ramp_route.push(simulation.lateral_lanes[*ramp_route.last().unwrap() as usize][0]);
        while let Some(next) = simulation.straight_lanes[*ramp_route.last().unwrap() as usize] {
            ramp_route.push(next);
        }
        for tick in 0..load_ticks {
            let highway_platoon_tick = tick % (24 * ticks_per_second);
            if highway_platoon_tick < 12 * ticks_per_second
                && highway_platoon_tick % (2 * ticks_per_second) == 0
            {
                if let Some(&slot) = simulation.free_slots.last() {
                    if simulation.spawn_on_lane(VehicleType::CarA, highway_entry) {
                        simulation.route_pending[slot] = false;
                        simulation.routes[slot].clone_from(&highway_route);
                        simulation.speed[slot] = simulation.desired_speed(slot);
                        highway_admitted += 1;
                    }
                }
            }
            if tick % (6 * ticks_per_second) == 0 {
                if let Some(&slot) = simulation.free_slots.last() {
                    if simulation.spawn_on_lane(VehicleType::CarA, entry) {
                        simulation.route_pending[slot] = false;
                        simulation.routes[slot].clone_from(&ramp_route);
                        admitted += 1;
                    }
                }
            }
            simulation.tick().unwrap();
            for slot in 0..simulation.capacity {
                assert!(
                    !simulation.active[slot] || simulation.stuck_time[slot] < 60.0,
                    "tick {tick}, lane {}, position {}, metrics {:?}",
                    simulation.lane_id[slot],
                    simulation.pos_on_lane[slot],
                    simulation.merge_metrics()
                );
            }
        }
        for _ in 0..drain_ticks {
            simulation.tick().unwrap();
        }
        assert!(admitted >= 90, "ramp only admitted {admitted} vehicles");
        assert!(
            highway_admitted >= 145,
            "highway only admitted {highway_admitted} vehicles"
        );
        assert_eq!(simulation.merge_metrics().completed, admitted as u64);
        assert_eq!(simulation.active_count(), 0);
    }

    fn loop_graph(length: f64) -> LaneGraph {
        let lanes = (0..2)
            .map(|index| {
                lane(
                    &format!("lane-{index}"),
                    vec![
                        point(index as f64 * length, 0.0),
                        point((index + 1) as f64 * length, 0.0),
                    ],
                    [0, 0],
                )
            })
            .collect::<Vec<_>>();
        LaneGraph {
            connections: vec![
                GraphConnection {
                    from_lane: "lane-0".into(),
                    to_lane: "lane-1".into(),
                    kind: GraphConnectionKind::Continue,
                },
                GraphConnection {
                    from_lane: "lane-1".into(),
                    to_lane: "lane-0".into(),
                    kind: GraphConnectionKind::Continue,
                },
            ],
            lanes,
            ..LaneGraph::default()
        }
    }

    #[test]
    fn clock_starts_at_seven_and_wraps_after_a_six_minute_day() {
        let mut sim = TrafficSimulation::new(LaneGraph::default(), 7, 0).unwrap();
        assert_eq!(sim.game_time_seconds(), 105.0);
        sim.advance(360.0, [0.0; 3]).unwrap();
        assert!((sim.game_time_seconds() - 105.0).abs() < 1e-8);
    }

    #[test]
    fn tick_stats_reset_maxima_after_read() {
        let mut simulation = TrafficSimulation::new(LaneGraph::default(), 7, 0).unwrap();
        simulation.tick_stats_count = 2;
        simulation.tick_ms_total = 20.0;
        simulation.tick_ms_max = 12.0;
        simulation.tick_phase_ms_total = [20.0, 14.0, 12.0, 10.0, 8.0, 6.0, 4.0];
        simulation.tick_phase_ms_max = [10.0, 7.0, 6.0, 5.0, 4.0, 3.0, 2.0];

        let first = simulation.tick_stats();
        assert_eq!(first.tick_ms_max, 12.0);
        assert_eq!(first.movement_ms_max, 4.0);

        let second = simulation.tick_stats();
        assert_eq!(second.tick_ms_max, 0.0);
        assert_eq!(second.movement_ms_max, 0.0);
        assert_eq!(second.ticks, 0);
    }

    #[test]
    fn fixed_step_and_time_scale_advance_game_clock() {
        let mut simulation = TrafficSimulation::new(LaneGraph::default(), 7, 0).unwrap();
        let start = simulation.game_time_seconds();
        simulation.set_time_scale(2).unwrap();
        assert_eq!(simulation.advance(0.25, [0.0; 3]).unwrap(), 5);
        assert!((simulation.game_time_seconds() - start - 0.5).abs() < 1e-10);
        assert_eq!(simulation.frame(1.0).unwrap()[0], 5.0);
    }

    #[test]
    fn oversized_time_delta_does_not_change_frames_origin_or_clock() {
        let mut sim = TrafficSimulation::new(loop_graph(1000.0), 7, 8).unwrap();
        sim.spawn_random(1);
        sim.advance(0.15, [0.0; 3]).unwrap();
        let hash = sim.state_hash();
        let frame = sim.interpolated_frame().unwrap();
        assert_eq!(
            sim.advance(f64::MAX, [100.0; 3]),
            Err(TrafficError::InvalidTimeDelta)
        );
        assert_eq!(sim.origin, [0.0; 3]);
        assert_eq!(sim.state_hash(), hash);
        assert_eq!(sim.interpolated_frame().unwrap(), frame);
    }

    #[test]
    fn pause_freezes_vehicles_and_clock_without_accumulating_elapsed_time() {
        let mut sim = TrafficSimulation::new(loop_graph(1000.0), 7, 8).unwrap();
        assert_eq!(sim.spawn_random(1), 1);
        sim.advance(1.0, [0.0; 3]).unwrap();
        sim.set_time_scale(0).unwrap();
        let frame = sim.interpolated_frame().unwrap();
        let time = sim.game_time_seconds();
        let hash = sim.state_hash();
        assert_eq!(sim.advance(180.0, [0.0; 3]).unwrap(), 0);
        assert_eq!(sim.game_time_seconds(), time);
        assert_eq!(sim.interpolated_frame().unwrap(), frame);
        assert_eq!(sim.state_hash(), hash);
        sim.set_time_scale(2).unwrap();
        assert_eq!(sim.advance(0.1, [0.0; 3]).unwrap(), 2);
        assert!((sim.game_time_seconds() - time - 0.2).abs() < 1e-10);
    }

    #[test]
    fn controls_are_validated_and_inherited_with_the_network_clock() {
        let mut sim = TrafficSimulation::new(LaneGraph::default(), 7, 0).unwrap();
        for scale in [3, u32::MAX] {
            assert_eq!(
                sim.set_time_scale(scale),
                Err(TrafficError::InvalidTimeScale)
            );
        }
        for intensity in [-1.0, 5.1, f64::INFINITY, f64::NAN] {
            assert_eq!(
                sim.set_trip_intensity(intensity),
                Err(TrafficError::InvalidTripIntensity)
            );
        }
        sim.set_time_scale(2).unwrap();
        sim.set_trip_intensity(2.5).unwrap();
        sim.advance(1.0, [0.0; 3]).unwrap();
        sim.set_time_scale(0).unwrap();
        let mut rebuilt = TrafficSimulation::new(LaneGraph::default(), 7, 0).unwrap();
        rebuilt.inherit_transit_clock(&sim);
        assert_eq!(rebuilt.time_scale, 0);
        assert_eq!(rebuilt.trip_intensity, 2.5);
        assert_eq!(rebuilt.game_time_seconds(), sim.game_time_seconds());
    }

    #[test]
    fn sharp_turns_reduce_desired_speed_but_diagonals_do_not() {
        let sharp = lane(
            "sharp",
            vec![point(0.0, 0.0), point(30.0, 0.0), point(30.0, 1000.0)],
            [0, 0],
        );
        let diagonal = lane(
            "diagonal",
            vec![point(0.0, 0.0), point(30.0, 30.0), point(60.0, 60.0)],
            [0, 0],
        );
        let mut sharp_simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![sharp],
                ..LaneGraph::default()
            },
            1,
            1,
        )
        .unwrap();
        assert_eq!(sharp_simulation.spawn_random(1), 1);
        let desired = sharp_simulation.desired_speed(0);
        let corner_speed =
            f64::from(roads::TURN_CORNER_SPEED_KMH) * traffic_constants::METERS_PER_SECOND_PER_KMH;
        assert!(desired < 50.0 * traffic_constants::METERS_PER_SECOND_PER_KMH);
        assert!(desired >= corner_speed);

        let diagonal_simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![diagonal],
                ..LaneGraph::default()
            },
            1,
            1,
        )
        .unwrap();
        assert!(diagonal_simulation.lanes[0].turn_distances.is_empty());
    }

    #[test]
    fn active_region_boundary_preserves_flow_balance() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 11, 8).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        let kind = simulation.vehicle_type[0];
        simulation.set_active_regions([]).unwrap();
        assert_eq!(simulation.active_count(), 0);
        assert_eq!(simulation.flow_balance()[kind.index()], 1);

        simulation.set_active_regions([[0, 0]]).unwrap();
        assert_eq!(simulation.active_count(), 1);
        assert_eq!(simulation.flow_balance()[kind.index()], 0);
    }

    #[test]
    fn meso_transition_preserves_vehicle_id_route_and_destination() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 23, 8).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        let vehicle_id = simulation.vehicle_ids[0];
        let destination = simulation.destination_lane[0];
        let route = simulation.routes[0].clone();

        simulation.set_active_regions([]).unwrap();
        assert_eq!(simulation.active_count(), 0);
        assert_eq!(simulation.debug_counters().transitions_micro_to_meso, 1);
        assert_eq!(simulation.debug_counters().meso_agents, 1);

        simulation.set_active_regions([[0, 0]]).unwrap();
        assert_eq!(simulation.active_count(), 1);
        assert_eq!(simulation.vehicle_ids[0], vehicle_id);
        assert_eq!(simulation.destination_lane[0], destination);
        assert_eq!(simulation.routes[0], route);
        assert_eq!(simulation.debug_counters().transitions_meso_to_micro, 1);
    }

    #[test]
    fn traffic_state_roundtrip_preserves_micro_state_and_rejects_network_change() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 29, 8).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        let vehicle_id = simulation.vehicle_ids[0];
        let destination = simulation.destination_lane[0];
        let saved = simulation.export_traffic_state();

        let mut restored = TrafficSimulation::new(loop_graph(1000.0), 29, 8).unwrap();
        assert_eq!(
            restored.import_traffic_state(&saved).unwrap(),
            TrafficRestoreReason::Restored
        );
        assert_eq!(restored.active_count(), 1);
        assert_eq!(restored.vehicle_ids[0], vehicle_id);
        assert_eq!(restored.destination_lane[0], destination);

        let mut changed = TrafficSimulation::new(loop_graph(1200.0), 29, 8).unwrap();
        assert_eq!(
            changed.import_traffic_state(&saved).unwrap(),
            TrafficRestoreReason::NetworkMismatch
        );
    }

    #[test]
    fn saved_meso_vehicle_resumes_after_a_nonzero_route_step() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 29, 8).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        let lane = simulation.lane_id[0];
        let vehicle_id = simulation.vehicle_ids[0];
        simulation.routes[0] = vec![lane, 1 - lane, lane];
        simulation.route_step[0] = 2;
        simulation.scheduled_trip[0] = true;
        simulation.set_active_regions([]).unwrap();

        let mut restored = TrafficSimulation::new(loop_graph(1000.0), 29, 8).unwrap();
        restored.set_active_regions([]).unwrap();
        assert_eq!(
            restored
                .import_traffic_state(&simulation.export_traffic_state())
                .unwrap(),
            TrafficRestoreReason::Restored
        );
        restored.set_active_regions([[0, 0]]).unwrap();
        assert_eq!(restored.active_count(), 1);
        assert_eq!(restored.vehicle_ids[0], vehicle_id);
        restored.tick().unwrap();
    }

    #[test]
    fn render_frames_interpolate_between_double_buffers() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 3, 8).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        let before = simulation.frame(1.0).unwrap();
        simulation.tick().unwrap();
        let current = simulation.frame(1.0).unwrap();
        let previous = simulation.frame(0.0).unwrap();
        assert_eq!(previous[0], 1.0);
        assert_eq!(previous[2], before[2]);
        assert!(current[2] > previous[2]);
        assert_eq!(
            current.len(),
            2 + traffic_constants::VEHICLE_FRAME_COMPONENTS as usize
        );
    }

    #[test]
    fn render_frames_include_pitch_for_sloped_lanes() {
        let step = f64::from(crate::constants::terrain::HEIGHT_STEP_METERS);
        let tile = f64::from(crate::constants::grid::METERS_PER_TILE);
        let simulation_lane = lane(
            "slope",
            vec![
                GraphPoint {
                    x: 0.0,
                    y: 0.0,
                    z: 0.0,
                },
                GraphPoint {
                    x: 0.0,
                    y: step,
                    z: tile,
                },
                GraphPoint {
                    x: 0.0,
                    y: step,
                    z: tile * 2.0,
                },
            ],
            [0, 0],
        );
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![simulation_lane],
                ..LaneGraph::default()
            },
            7,
            1,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        simulation.capture_frame();

        let frame = simulation.frame(1.0).unwrap();
        let expected_pitch = -(step / tile).atan();
        assert!((frame[6] - expected_pitch).abs() < 1e-12);
        assert_eq!(frame[7], VehicleType::CarA.type_index());

        simulation.pos_on_lane[0] = simulation.lanes[0].distances[1] + 1.0;
        simulation.capture_frame();
        let interpolated = simulation.frame(0.5).unwrap();
        assert!((interpolated[6] - expected_pitch / 2.0).abs() < 1e-12);
    }

    #[test]
    fn origin_changes_rebase_frames_even_without_a_simulation_tick() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 3, 8).unwrap();
        assert_eq!(simulation.spawn_random(1), 1);
        assert_eq!(simulation.advance(0.0, [10.0, 0.0, 20.0]).unwrap(), 0);
        let frame = simulation.frame(1.0).unwrap();
        assert_eq!(frame[2], -10.0);
        assert_eq!(frame[4], -20.0);
    }

    #[test]
    fn following_vehicle_keeps_a_nonnegative_gap() {
        let mut simulation = TrafficSimulation::new(loop_graph(10_000.0), 5, 4).unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        for _ in 0..500 {
            simulation.tick().unwrap();
        }
        let front = if simulation.pos_on_lane[0] > simulation.pos_on_lane[1] {
            0
        } else {
            1
        };
        let rear = 1 - front;
        let gap = simulation.pos_on_lane[front]
            - simulation.pos_on_lane[rear]
            - simulation.vehicle_type[front].length_meters();
        assert!(gap >= 0.0);
    }

    #[test]
    fn seeded_ten_thousand_tick_runs_have_identical_state_hashes() {
        let mut first = TrafficSimulation::new(loop_graph(10_000.0), 42, 32).unwrap();
        let mut second = TrafficSimulation::new(loop_graph(10_000.0), 42, 32).unwrap();
        assert_eq!(first.spawn_random(16), 16);
        assert_eq!(second.spawn_random(16), 16);
        for _ in 0..10_000 {
            first.tick().unwrap();
            second.tick().unwrap();
        }
        assert_eq!(first.state_hash(), second.state_hash());
    }

    #[test]
    fn conflict_reservation_has_a_single_owner() {
        let first = lane("first", vec![point(0.0, 10.0), point(1000.0, 10.0)], [0, 0]);
        let second = lane(
            "second",
            vec![point(10.0, 0.0), point(10.0, 1000.0)],
            [0, 0],
        );
        let conflict = crate::roads::ConflictZone {
            cluster_id: "crossing".into(),
            first_lane: "first".into(),
            second_lane: "second".into(),
            point: point(10.0, 10.0),
        };
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![first, second],
                conflicts: vec![conflict],
                ..LaneGraph::default()
            },
            1,
            4,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarB, 1));
        for _ in 0..1000 {
            if simulation.conflict_owners[0] != NO_AGENT {
                break;
            }
            simulation.tick().unwrap();
        }
        assert_eq!(simulation.conflict_owners[0], 1);
        assert_eq!(simulation.state[0], AgentState::WaitingForConflict);
        assert_eq!(simulation.debug_counters().stop_reasons.conflict_zone, 1);
    }

    #[test]
    fn debug_counters_report_guaranteed_intersection_wait() {
        let mut simulation = TrafficSimulation::new(loop_graph(1000.0), 3, 8).unwrap();
        assert_eq!(simulation.spawn_on_lane(VehicleType::CarA, 0), true);
        simulation.stop_reason[0] = AgentStopReason::IntersectionWait;
        simulation.state[0] = AgentState::WaitingForConflict;
        simulation.speed[0] = 0.0;

        let counters = simulation.debug_counters();
        assert_eq!(counters.stop_reasons.intersection_wait, 1);
        assert_eq!(counters.stop_reasons.queue, 0);
    }

    #[test]
    fn maneuver_reserves_all_conflict_zones_atomically() {
        let first = lane("first", vec![point(0.0, 0.0), point(100.0, 0.0)], [0, 0]);
        let second = lane(
            "second",
            vec![point(10.0, -10.0), point(10.0, 10.0)],
            [0, 0],
        );
        let third = lane("third", vec![point(20.0, -10.0), point(20.0, 10.0)], [0, 0]);
        let conflicts = [("second", point(10.0, 0.0)), ("third", point(20.0, 0.0))]
            .into_iter()
            .map(|(lane_id, point)| ConflictZone {
                cluster_id: "cluster".into(),
                first_lane: "first".into(),
                second_lane: lane_id.into(),
                point,
            })
            .collect();
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![first, second, third],
                conflicts,
                ..LaneGraph::default()
            },
            1,
            1,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert_eq!(simulation.maneuvers[0].zones, vec![0, 1]);

        simulation.conflict_owners[1] = 7;
        assert!(!simulation.try_reserve_maneuver(0, 0));
        assert_eq!(simulation.conflict_owners, vec![NO_AGENT, 7]);

        simulation.conflict_owners[1] = NO_AGENT;
        assert!(simulation.try_reserve_maneuver(0, 0));
        assert_eq!(simulation.conflict_owners, vec![0, 0]);
        let clearance = simulation.maneuver_clearance_remaining[0];
        simulation.advance_maneuver_clearance(0, clearance + f64::EPSILON);
        assert_eq!(simulation.conflict_owners, vec![NO_AGENT; 2]);
    }

    #[test]
    fn main_road_priority_precedes_conflicting_minor_road() {
        let mut minor = lane("minor", vec![point(0.0, 10.0), point(100.0, 10.0)], [0, 0]);
        minor.priority = 1;
        let mut main = lane("main", vec![point(10.0, 0.0), point(10.0, 100.0)], [0, 0]);
        main.priority = 5;
        let conflict = ConflictZone {
            cluster_id: "crossing".into(),
            first_lane: "minor".into(),
            second_lane: "main".into(),
            point: point(10.0, 10.0),
        };
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![minor, main],
                conflicts: vec![conflict],
                ..LaneGraph::default()
            },
            1,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 1));
        simulation.pos_on_lane = vec![7.0, 7.0];
        simulation.state.fill(AgentState::WaitingForConflict);
        simulation.leader_by_lane = vec![0, 1];

        assert!(!simulation.has_precedence(0, 0));
        assert!(simulation.has_precedence(1, 1));
    }

    #[test]
    fn left_turn_yields_to_oncoming_straight_traffic() {
        let left = lane(
            "left",
            vec![point(0.0, 0.0), point(10.0, 0.0), point(10.0, 20.0)],
            [0, 0],
        );
        let straight = lane(
            "straight",
            vec![point(20.0, 0.0), point(10.0, 0.0), point(0.0, 0.0)],
            [0, 0],
        );
        let conflict = ConflictZone {
            cluster_id: "crossing".into(),
            first_lane: "left".into(),
            second_lane: "straight".into(),
            point: point(10.0, 0.0),
        };
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![left, straight],
                conflicts: vec![conflict],
                ..LaneGraph::default()
            },
            1,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 1));
        simulation.pos_on_lane = vec![8.0, 8.0];
        simulation.state.fill(AgentState::WaitingForConflict);
        simulation.leader_by_lane = vec![0, 1];
        assert!(simulation.maneuvers[0].left_turn);
        assert!(!simulation.maneuvers[1].left_turn);

        assert!(!simulation.has_precedence(0, 0));
        assert!(simulation.has_precedence(1, 1));
    }

    #[test]
    fn blocked_cluster_exit_prevents_entry() {
        let incoming = lane(
            "incoming",
            vec![point(0.0, 10.0), point(100.0, 10.0)],
            [0, 0],
        );
        let crossing = lane(
            "crossing",
            vec![point(10.0, 0.0), point(10.0, 100.0)],
            [0, 0],
        );
        let exit = lane("exit", vec![point(100.0, 10.0), point(200.0, 10.0)], [0, 0]);
        let conflict = ConflictZone {
            cluster_id: "cluster".into(),
            first_lane: "incoming".into(),
            second_lane: "crossing".into(),
            point: point(10.0, 10.0),
        };
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes: vec![incoming, crossing, exit],
                connections: vec![GraphConnection {
                    from_lane: "incoming".into(),
                    to_lane: "exit".into(),
                    kind: GraphConnectionKind::Continue,
                }],
                conflicts: vec![conflict],
                ..LaneGraph::default()
            },
            1,
            2,
        )
        .unwrap();
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 0));
        assert!(simulation.spawn_on_lane(VehicleType::CarA, 2));
        simulation.routes[0] = vec![0, 2];
        simulation.tail_by_lane[2] = 1;
        assert!(!simulation.has_exit_space(0, 0));

        simulation.pos_on_lane[1] = 20.0;
        assert!(simulation.has_exit_space(0, 0));
    }

    #[test]
    fn four_way_left_turn_deadlock_breaks_within_reservation_timeout() {
        let lanes = vec![
            lane(
                "west",
                vec![point(-10.0, 0.0), point(0.0, 0.0), point(0.0, 10.0)],
                [0, 0],
            ),
            lane(
                "east",
                vec![point(10.0, 0.0), point(0.0, 0.0), point(0.0, -10.0)],
                [0, 0],
            ),
            lane(
                "south",
                vec![point(0.0, -10.0), point(0.0, 0.0), point(-10.0, 0.0)],
                [0, 0],
            ),
            lane(
                "north",
                vec![point(0.0, 10.0), point(0.0, 0.0), point(10.0, 0.0)],
                [0, 0],
            ),
        ];
        let mut conflicts = Vec::new();
        for first in 0..lanes.len() {
            for second in first + 1..lanes.len() {
                conflicts.push(ConflictZone {
                    cluster_id: "four-way".into(),
                    first_lane: lanes[first].id.clone(),
                    second_lane: lanes[second].id.clone(),
                    point: point(0.0, 0.0),
                });
            }
        }
        let mut simulation = TrafficSimulation::new(
            LaneGraph {
                lanes,
                conflicts,
                ..LaneGraph::default()
            },
            1,
            4,
        )
        .unwrap();
        for lane_index in 0..4 {
            assert!(simulation.spawn_on_lane(VehicleType::CarA, lane_index));
            let maneuver = simulation.lane_maneuvers[lane_index][0];
            simulation.pos_on_lane[lane_index] = simulation.maneuvers[maneuver].entry_distance
                - simulation.vehicle_type[lane_index].length_meters() / 2.0
                - f64::from(traffic_constants::idm::MINIMUM_GAP_METERS);
            simulation.state[lane_index] = AgentState::WaitingForConflict;
        }

        assert!(simulation
            .maneuvers
            .iter()
            .all(|maneuver| maneuver.left_turn));
        let mut resolved_tick = None;
        for tick in 0..=traffic_constants::INTERSECTION_WAIT_TIMEOUT_TICKS as u64 {
            simulation.tick().unwrap();
            if simulation
                .conflict_owners
                .iter()
                .any(|owner| *owner != NO_AGENT)
            {
                resolved_tick = Some(tick + 1);
                break;
            }
        }
        assert!(
            resolved_tick.is_some(),
            "waits={:?}, positions={:?}, states={:?}, owners={:?}",
            simulation.wait_ticks,
            simulation.pos_on_lane,
            simulation.state,
            simulation.conflict_owners
        );
        let resolved_tick = resolved_tick.unwrap();
        assert!(resolved_tick <= traffic_constants::INTERSECTION_WAIT_TIMEOUT_TICKS as u64 + 1);

        for _ in 0..1000 {
            simulation.tick().unwrap();
        }
        assert_eq!(simulation.active_count(), 0);
        assert!(simulation
            .conflict_owners
            .iter()
            .all(|owner| *owner == NO_AGENT));
    }
}
