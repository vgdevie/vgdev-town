use std::cmp::Ordering;
use std::collections::{BTreeMap, BinaryHeap};

use super::{IntersectionControlKind, SimLane, SimManeuver, VehicleType};
use crate::constants::traffic as traffic_constants;
use crate::roads::LanePortal;
use serde::Serialize;

#[derive(Clone, Debug)]
struct CachedLocalRoute {
    lanes: Vec<u32>,
    cost_after_start: f64,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct LocalRouteKey {
    from: u32,
    to: u32,
    vehicle_type: u8,
    bias_bucket: i16,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub(crate) struct RouteSearchMetrics {
    pub searches: u64,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub invalidations: u64,
}

#[derive(Clone, Copy)]
struct OpenLane {
    estimate: f64,
    cost: f64,
    lane: usize,
}

impl PartialEq for OpenLane {
    fn eq(&self, other: &Self) -> bool {
        self.estimate.to_bits() == other.estimate.to_bits()
            && self.cost.to_bits() == other.cost.to_bits()
            && self.lane == other.lane
    }
}

impl Eq for OpenLane {}

impl PartialOrd for OpenLane {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for OpenLane {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .estimate
            .total_cmp(&self.estimate)
            .then_with(|| other.cost.total_cmp(&self.cost))
            .then_with(|| other.lane.cmp(&self.lane))
    }
}

/// Region-level portal routing with cached A* paths inside each region.
pub(super) struct RoutePlanner {
    lane_regions: Vec<[i32; 2]>,
    segment_hashes: Vec<u64>,
    portal_sources: BTreeMap<[i32; 2], Vec<usize>>,
    portal_targets: Vec<Vec<u32>>,
    cache: BTreeMap<LocalRouteKey, Option<CachedLocalRoute>>,
    metrics: RouteSearchMetrics,
}

impl RoutePlanner {
    pub(super) fn new(
        lanes: &[SimLane],
        lane_ids: Vec<String>,
        segment_ids: &BTreeMap<String, String>,
        portals: &[LanePortal],
        next_lanes: &[Vec<u32>],
    ) -> Self {
        let lane_regions = lanes.iter().map(|lane| lane.region).collect::<Vec<_>>();
        let segment_hashes = lane_ids
            .iter()
            .map(|lane_id| {
                hash_identifier(
                    segment_ids
                        .get(lane_id)
                        .map_or(lane_id.as_str(), String::as_str),
                )
            })
            .collect();

        let lane_indices = lane_ids
            .iter()
            .enumerate()
            .map(|(index, id)| (id.as_str(), index))
            .collect::<BTreeMap<_, _>>();
        let mut portal_sources = BTreeMap::<[i32; 2], Vec<usize>>::new();
        let mut portal_targets = vec![Vec::new(); lanes.len()];
        for portal in portals {
            let (Some(&from), Some(&to)) = (
                lane_indices.get(portal.from_lane.as_str()),
                lane_indices.get(portal.to_lane.as_str()),
            ) else {
                continue;
            };
            if lane_regions[from] != portal.from_region || lane_regions[to] != portal.to_region {
                continue;
            }
            portal_sources
                .entry(portal.from_region)
                .or_default()
                .push(from);
            portal_targets[from].push(to as u32);
        }

        // Graphs synthesized by tests and older serialized worlds may omit the
        // portal index. Continue edges across region ownership still define the
        // same directed portal without changing the public graph contract.
        for (from, targets) in next_lanes.iter().enumerate() {
            for &to in targets {
                let to = to as usize;
                if lane_regions[from] == lane_regions[to] {
                    continue;
                }
                portal_sources
                    .entry(lane_regions[from])
                    .or_default()
                    .push(from);
                portal_targets[from].push(to as u32);
            }
        }
        for sources in portal_sources.values_mut() {
            sources.sort_unstable();
            sources.dedup();
        }
        for targets in &mut portal_targets {
            targets.sort_unstable();
            targets.dedup();
        }

        Self {
            lane_regions,
            segment_hashes,
            portal_sources,
            portal_targets,
            cache: BTreeMap::new(),
            metrics: RouteSearchMetrics::default(),
        }
    }

    pub(super) fn find_route(
        &mut self,
        lanes: &[SimLane],
        next_lanes: &[Vec<u32>],
        lateral_lanes: &[Vec<u32>],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        start: usize,
        goal: usize,
        vehicle_type: VehicleType,
        driver_bias: f64,
    ) -> Option<Vec<u32>> {
        if start >= lanes.len()
            || goal >= lanes.len()
            || lanes[start].closed
            || lanes[goal].closed
            || !lanes[start].drivable
            || !lanes[goal].drivable
            || !driver_bias.is_finite()
        {
            return None;
        }
        self.metrics.searches += 1;
        let bias_bucket = bias_bucket(driver_bias);
        let mut best_cost = vec![f64::INFINITY; lanes.len()];
        let mut best_path = vec![Vec::<u32>::new(); lanes.len()];
        let mut open = BinaryHeap::new();
        best_cost[start] = lane_cost(
            &lanes[start],
            vehicle_type,
            driver_bias,
            self.segment_hashes[start],
        );
        if !best_cost[start].is_finite() {
            return None;
        }
        best_path[start].push(start as u32);
        open.push(OpenLane {
            estimate: best_cost[start],
            cost: best_cost[start],
            lane: start,
        });
        let mut best_goal: Option<(f64, Vec<u32>)> = None;

        while let Some(current) = open.pop() {
            if current.cost > best_cost[current.lane] + f64::EPSILON {
                continue;
            }
            if best_goal
                .as_ref()
                .is_some_and(|(cost, _)| current.cost >= *cost)
            {
                break;
            }
            let region = self.lane_regions[current.lane];
            let prefix = best_path[current.lane].clone();
            let path_to_goal = self.local_route(
                lanes,
                next_lanes,
                lateral_lanes,
                lane_maneuvers,
                maneuvers,
                current.lane,
                goal,
                region,
                vehicle_type,
                driver_bias,
                bias_bucket,
            );
            if let Some(local) = path_to_goal {
                let total = current.cost + local.cost_after_start;
                if best_goal.as_ref().is_none_or(|(cost, _)| total < *cost) {
                    let mut path = prefix.clone();
                    path.extend(local.lanes.into_iter().skip(1));
                    best_goal = Some((total, path));
                }
            }

            let Some(exits) = self.portal_sources.get(&region).cloned() else {
                continue;
            };
            for exit in exits {
                let Some(local) = self.local_route(
                    lanes,
                    next_lanes,
                    lateral_lanes,
                    lane_maneuvers,
                    maneuvers,
                    current.lane,
                    exit,
                    region,
                    vehicle_type,
                    driver_bias,
                    bias_bucket,
                ) else {
                    continue;
                };
                let mut through_path = prefix.clone();
                through_path.extend(local.lanes.into_iter().skip(1));
                for &target in &self.portal_targets[exit] {
                    let target = target as usize;
                    if lanes[target].closed || !lanes[target].drivable {
                        continue;
                    }
                    let transfer_cost = biased_cost(
                        connection_cost(
                            &lanes[exit],
                            &lanes[target],
                            lane_maneuvers[exit].as_slice(),
                            maneuvers,
                        ),
                        driver_bias,
                        self.segment_hashes[exit],
                    ) + lane_cost(
                        &lanes[target],
                        vehicle_type,
                        driver_bias,
                        self.segment_hashes[target],
                    );
                    let cost = current.cost + local.cost_after_start + transfer_cost;
                    if cost + f64::EPSILON >= best_cost[target] {
                        continue;
                    }
                    best_cost[target] = cost;
                    best_path[target] = through_path.clone();
                    best_path[target].push(target as u32);
                    open.push(OpenLane {
                        estimate: cost,
                        cost,
                        lane: target,
                    });
                }
            }
        }
        best_goal.map(|(_, path)| path)
    }

    pub(super) fn path_cost(
        &self,
        lanes: &[SimLane],
        next_lanes: &[Vec<u32>],
        lateral_lanes: &[Vec<u32>],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        path: &[u32],
        vehicle_type: VehicleType,
        driver_bias: f64,
    ) -> f64 {
        let Some(&first) = path.first() else {
            return f64::INFINITY;
        };
        let first = first as usize;
        if first >= lanes.len() || lanes[first].closed || !lanes[first].drivable {
            return f64::INFINITY;
        }
        let mut total = lane_cost(
            &lanes[first],
            vehicle_type,
            driver_bias,
            self.segment_hashes[first],
        );
        for pair in path.windows(2) {
            let from = pair[0] as usize;
            let to = pair[1] as usize;
            if to >= lanes.len() || lanes[to].closed || !lanes[to].drivable {
                return f64::INFINITY;
            }
            let is_lane_change = lateral_lanes[from].contains(&(to as u32));
            let is_portal = self.lane_regions[from] != self.lane_regions[to]
                && self.portal_targets[from].contains(&(to as u32));
            let is_forward = next_lanes[from].contains(&(to as u32)) || is_portal;
            if !is_lane_change && !is_forward {
                return f64::INFINITY;
            }
            let transition_cost = if is_lane_change {
                f64::from(traffic_constants::ROUTE_LANE_CHANGE_PENALTY_SECONDS)
            } else {
                connection_cost(&lanes[from], &lanes[to], &lane_maneuvers[from], maneuvers)
            };
            total += biased_cost(transition_cost, driver_bias, self.segment_hashes[from])
                + lane_cost(
                    &lanes[to],
                    vehicle_type,
                    driver_bias,
                    self.segment_hashes[to],
                );
        }
        total
    }

    pub(super) fn invalidate_regions(&mut self, regions: &[[i32; 2]]) -> usize {
        let before = self.cache.len();
        self.cache.retain(|key, _| {
            let from_region = self.lane_regions[key.from as usize];
            let to_region = self.lane_regions[key.to as usize];
            !regions.contains(&from_region) && !regions.contains(&to_region)
        });
        let removed = before - self.cache.len();
        self.metrics.invalidations += removed as u64;
        removed
    }

    pub(crate) fn metrics(&self) -> &RouteSearchMetrics {
        &self.metrics
    }

    pub(super) fn is_portal_source(&self, lane: usize) -> bool {
        self.portal_targets
            .get(lane)
            .is_some_and(|targets| !targets.is_empty())
    }

    pub(super) fn record_trivial_search(&mut self) {
        self.metrics.searches += 1;
    }

    fn local_route(
        &mut self,
        lanes: &[SimLane],
        next_lanes: &[Vec<u32>],
        lateral_lanes: &[Vec<u32>],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        start: usize,
        goal: usize,
        region: [i32; 2],
        vehicle_type: VehicleType,
        driver_bias: f64,
        bias_bucket: i16,
    ) -> Option<CachedLocalRoute> {
        if self.lane_regions[start] != region || self.lane_regions[goal] != region {
            return None;
        }
        if start == goal {
            return Some(CachedLocalRoute {
                lanes: vec![start as u32],
                cost_after_start: 0.0,
            });
        }
        let key = LocalRouteKey {
            from: start as u32,
            to: goal as u32,
            vehicle_type: vehicle_type as u8,
            bias_bucket,
        };
        if let Some(cached) = self.cache.get(&key) {
            self.metrics.cache_hits += 1;
            return cached.clone();
        }
        self.metrics.cache_misses += 1;

        let mut costs = vec![f64::INFINITY; lanes.len()];
        let mut previous = vec![usize::MAX; lanes.len()];
        let mut open = BinaryHeap::new();
        costs[start] = 0.0;
        open.push(OpenLane {
            estimate: heuristic(&lanes[start], &lanes[goal]),
            cost: 0.0,
            lane: start,
        });
        while let Some(current) = open.pop() {
            if current.cost > costs[current.lane] + f64::EPSILON {
                continue;
            }
            if current.lane == goal {
                let mut path = vec![goal as u32];
                let mut cursor = goal;
                while cursor != start {
                    cursor = previous[cursor];
                    if cursor == usize::MAX {
                        break;
                    }
                    path.push(cursor as u32);
                }
                path.reverse();
                let result =
                    (path.first().copied() == Some(start as u32)).then_some(CachedLocalRoute {
                        lanes: path,
                        cost_after_start: current.cost,
                    });
                self.insert_cache(key, result.clone());
                return result;
            }
            let from = current.lane;
            for &to in &next_lanes[from] {
                self.relax_local(
                    lanes,
                    lane_maneuvers,
                    maneuvers,
                    goal,
                    region,
                    vehicle_type,
                    driver_bias,
                    to as usize,
                    current,
                    false,
                    &mut costs,
                    &mut previous,
                    &mut open,
                );
            }
            for &to in &lateral_lanes[from] {
                self.relax_local(
                    lanes,
                    lane_maneuvers,
                    maneuvers,
                    goal,
                    region,
                    vehicle_type,
                    driver_bias,
                    to as usize,
                    current,
                    true,
                    &mut costs,
                    &mut previous,
                    &mut open,
                );
            }
        }
        self.insert_cache(key, None);
        None
    }

    #[allow(clippy::too_many_arguments)]
    fn relax_local(
        &self,
        lanes: &[SimLane],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        goal: usize,
        region: [i32; 2],
        vehicle_type: VehicleType,
        driver_bias: f64,
        to: usize,
        current: OpenLane,
        lane_change: bool,
        costs: &mut [f64],
        previous: &mut [usize],
        open: &mut BinaryHeap<OpenLane>,
    ) {
        if to >= lanes.len() || lanes[to].closed || !lanes[to].drivable {
            return;
        }
        if self.lane_regions[to] != region {
            return;
        }
        let penalty = if lane_change {
            f64::from(traffic_constants::ROUTE_LANE_CHANGE_PENALTY_SECONDS)
        } else {
            connection_cost(
                &lanes[current.lane],
                &lanes[to],
                &lane_maneuvers[current.lane],
                maneuvers,
            )
        };
        let penalty = biased_cost(penalty, driver_bias, self.segment_hashes[current.lane]);
        let next_cost = current.cost
            + penalty
            + lane_cost(
                &lanes[to],
                vehicle_type,
                driver_bias,
                self.segment_hashes[to],
            );
        if next_cost + f64::EPSILON >= costs[to] {
            return;
        }
        costs[to] = next_cost;
        previous[to] = current.lane;
        open.push(OpenLane {
            estimate: next_cost + heuristic(&lanes[to], &lanes[goal]),
            cost: next_cost,
            lane: to,
        });
    }

    fn insert_cache(&mut self, key: LocalRouteKey, route: Option<CachedLocalRoute>) {
        if self.cache.len() >= traffic_constants::ROUTE_CACHE_ENTRIES as usize {
            if let Some(first) = self.cache.keys().next().copied() {
                self.cache.remove(&first);
            }
        }
        self.cache.insert(key, route);
    }
}

fn bias_bucket(bias: f64) -> i16 {
    let buckets = traffic_constants::ROUTE_DRIVER_BIAS_BUCKETS.max(2);
    let value = bias.clamp(
        -f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA),
        f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA),
    );
    (((value / f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA) + 1.0)
        * 0.5
        * f64::from(buckets - 1))
    .round()) as i16
}

fn lane_cost(lane: &SimLane, vehicle_type: VehicleType, bias: f64, segment_hash: u64) -> f64 {
    let congestion_weight = f64::from(traffic_constants::CONGESTION_WEIGHT);
    let measured_speed = lane.speed_limit_meters_per_second * lane.congestion_speed_ratio;
    let effective_speed = lane.speed_limit_meters_per_second
        + (measured_speed - lane.speed_limit_meters_per_second) * congestion_weight;
    let mut effective_speed = effective_speed.min(vehicle_type.max_speed_meters_per_second());
    if effective_speed <= f64::EPSILON {
        return f64::INFINITY;
    }
    let truck_slow_road = vehicle_type == VehicleType::Truck
        && (lane.profile == "dirt" || lane.profile.starts_with("street"));
    if truck_slow_road {
        effective_speed *= f64::from(traffic_constants::TRUCK_SLOW_ROAD_SPEED_MULTIPLIER);
    }
    let mut seconds = lane.length_meters / effective_speed;
    if truck_slow_road {
        seconds += f64::from(traffic_constants::ROUTE_TRUCK_SLOW_ROAD_PENALTY_SECONDS);
    }
    biased_cost(seconds, bias, segment_hash)
}

fn biased_cost(seconds: f64, bias: f64, segment_hash: u64) -> f64 {
    let sigma = f64::from(traffic_constants::ROUTE_DRIVER_BIAS_SIGMA);
    let signed_noise = (segment_hash as f64 / u64::MAX as f64) * 2.0 - 1.0;
    seconds * (1.0 + bias.clamp(-sigma, sigma) * signed_noise)
}

fn connection_cost(
    from: &SimLane,
    to: &SimLane,
    maneuvers: &[usize],
    all_maneuvers: &[SimManeuver],
) -> f64 {
    let incoming = super::direction_at_distance(from, from.length_meters);
    let outgoing = super::direction_at_distance(to, 0.0);
    let dot = incoming[0] * outgoing[0] + incoming[1] * outgoing[1];
    let cross = incoming[0] * outgoing[1] - incoming[1] * outgoing[0];
    let mut cost = 0.0;
    if dot < -1.0 + traffic_constants::TURN_COSINE_TOLERANCE {
        cost += f64::from(traffic_constants::ROUTE_U_TURN_PENALTY_SECONDS);
    } else if cross >= crate::constants::roads::LANE_TURN_MIN_SINE {
        cost += f64::from(traffic_constants::ROUTE_LEFT_TURN_PENALTY_SECONDS);
    }
    if from.profile == "ramp" && to.profile == "highway" {
        cost += f64::from(traffic_constants::ROUTE_MERGE_PENALTY_SECONDS);
    }
    if !maneuvers.is_empty() {
        let signal = maneuvers
            .iter()
            .any(|&index| all_maneuvers[index].control == IntersectionControlKind::Signal);
        cost += f64::from(if signal {
            traffic_constants::ROUTE_SIGNAL_PENALTY_SECONDS
        } else {
            traffic_constants::ROUTE_INTERSECTION_PENALTY_SECONDS
        });
    }
    cost
}

fn heuristic(from: &SimLane, goal: &SimLane) -> f64 {
    let Some(from_end) = from.points.last() else {
        return 0.0;
    };
    let Some(goal_start) = goal.points.first() else {
        return 0.0;
    };
    let distance = (from_end.x - goal_start.x)
        .hypot(from_end.y - goal_start.y)
        .hypot(from_end.z - goal_start.z);
    distance
        / (f64::from(traffic_constants::ROUTE_MAX_SEARCH_SPEED_KMH)
            * traffic_constants::METERS_PER_SECOND_PER_KMH)
}

fn hash_identifier(identifier: &str) -> u64 {
    identifier.bytes().fold(0xcbf29ce484222325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3)
    })
}
