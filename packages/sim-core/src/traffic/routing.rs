use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::Serialize;

use super::{
    diagnostic_now_ms, GraphPoint, IntersectionControlKind, SimLane, SimManeuver, VehicleType,
};
use crate::constants::traffic as config;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct RouteSearchMetrics {
    pub searches: u64,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub invalidations: u64,
    pub search_ms: f64,
    pub search_ms_max: f64,
    pub nodes_expanded: u64,
}

#[derive(Clone, Copy)]
struct OpenEdge {
    id: usize,
    cost: f64,
    estimate: f64,
}

impl PartialEq for OpenEdge {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for OpenEdge {}

impl PartialOrd for OpenEdge {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for OpenEdge {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .estimate
            .total_cmp(&self.estimate)
            .then_with(|| other.cost.total_cmp(&self.cost))
            .then_with(|| other.id.cmp(&self.id))
    }
}

const UNASSIGNED: usize = usize::MAX;
const VARIANTS: usize = 3;
type Pair = (usize, usize, bool);

#[derive(Clone, Copy, Debug, Default)]
struct Weights {
    passenger: f64,
    truck: f64,
}

impl Weights {
    fn for_vehicle(self, vehicle: VehicleType) -> f64 {
        if vehicle == VehicleType::Truck {
            self.truck
        } else {
            self.passenger
        }
    }

    fn significant_change(self, old: Self) -> bool {
        [(self.passenger, old.passenger), (self.truck, old.truck)]
            .into_iter()
            .any(|(new, old)| (new - old).abs() > old * config::ROUTE_WEIGHT_EPS)
    }
}

struct RoadEdge {
    key: String,
    signature: u64,
    noise: f64,
    sections: Vec<usize>,
    end: GraphPoint,
    length: f64,
    internal_penalty: f64,
    free_flow_cost: f64,
    // The actual lane connections are retained in `RoadGraph::incoming`.
    turns: Vec<(usize, f64)>,
    weights: Weights,
    last_invalidated_weights: Weights,
}

struct Landmark {
    from: Vec<f64>,
    to: Vec<f64>,
}

struct RoadGraph {
    edges: Vec<RoadEdge>,
    sections: Vec<Vec<usize>>,
    lane_edge: Vec<usize>,
    incoming: Vec<Vec<(usize, bool)>>,
    regions: Vec<[i32; 2]>,
    dependencies: Vec<usize>,
    seconds_per_meter: f64,
    landmarks: Vec<Landmark>,
}

impl RoadGraph {
    fn new(
        lanes: &[SimLane],
        next: &[Vec<u32>],
        lateral: &[Vec<u32>],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        stops: &[usize],
    ) -> Self {
        let available = |lane: usize| lanes[lane].drivable && !lanes[lane].closed;
        let can_change = |from: usize, to: usize| {
            lane_maneuvers[from].is_empty() && lane_maneuvers[to].is_empty()
        };
        let mut lane_section = vec![UNASSIGNED; lanes.len()];
        let mut sections = Vec::<Vec<usize>>::new();
        // Only reciprocal lane changes collapse to one section; a one-way ramp
        // stays a directed turn between different road edges.
        for first in 0..lanes.len() {
            if !available(first) || lane_section[first] != UNASSIGNED {
                continue;
            }
            let section = sections.len();
            let mut members = vec![first];
            lane_section[first] = section;
            let mut cursor = 0;
            while let Some(&lane) = members.get(cursor) {
                for &to in &lateral[lane] {
                    let to = to as usize;
                    if available(to)
                        && lane_section[to] == UNASSIGNED
                        && can_change(lane, to)
                        && lateral[to].contains(&(lane as u32))
                        && !super::is_merge(lanes, lane, to)
                        && !super::is_merge(lanes, to, lane)
                    {
                        lane_section[to] = section;
                        members.push(to);
                    }
                }
                cursor += 1;
            }
            members.sort_unstable_by(|&a, &b| lanes[a].id.cmp(&lanes[b].id));
            sections.push(members);
        }

        let mut successors = vec![BTreeMap::<usize, f64>::new(); sections.len()];
        let mut predecessors = vec![BTreeSet::new(); sections.len()];
        let mut incoming = vec![Vec::new(); lanes.len()];
        let mut boundary = vec![false; sections.len()];
        for &lane in stops {
            if available(lane) {
                boundary[lane_section[lane]] = true;
            }
        }
        for from in 0..lanes.len() {
            if !available(from) {
                continue;
            }
            let source = lane_section[from];
            boundary[source] |= !lane_maneuvers[from].is_empty();
            for (links, changing) in [(&next[from], false), (&lateral[from], true)] {
                for &to in links {
                    let to = to as usize;
                    if !available(to) || (changing && !can_change(from, to)) {
                        continue;
                    }
                    incoming[to].push((from, changing));
                    let target = lane_section[to];
                    if source == target && changing {
                        continue;
                    }
                    let penalty = if changing {
                        boundary[source] = true;
                        boundary[target] = true;
                        config::ROUTE_LANE_CHANGE_PENALTY_SECONDS
                    } else {
                        connection_cost(&lanes[from], &lanes[to], &lane_maneuvers[from], maneuvers)
                    };
                    successors[source]
                        .entry(target)
                        .and_modify(|cost| *cost = cost.min(penalty))
                        .or_insert(penalty);
                    predecessors[target].insert(source);
                }
            }
        }
        let continuation: Vec<_> = successors
            .iter()
            .enumerate()
            .map(|(from, turns)| {
                let (&to, _) = turns.first_key_value()?;
                (from != to
                    && turns.len() == 1
                    && predecessors[to].len() == 1
                    && !boundary[from]
                    && !boundary[to])
                    .then_some(to)
            })
            .collect();
        let mut has_previous = vec![false; sections.len()];
        for &section in continuation.iter().flatten() {
            has_previous[section] = true;
        }
        let mut section_edge = vec![UNASSIGNED; sections.len()];
        let mut edges = Vec::new();
        for head in (0..sections.len())
            .filter(|&section| !has_previous[section])
            .chain(0..sections.len())
        {
            if section_edge[head] != UNASSIGNED {
                continue;
            }
            let mut chain = vec![head];
            let mut last = head;
            let mut internal_penalty = 0.0;
            section_edge[head] = edges.len();
            while let Some(to) = continuation[last] {
                if section_edge[to] != UNASSIGNED {
                    break;
                }
                internal_penalty += successors[last][&to];
                section_edge[to] = edges.len();
                chain.push(to);
                last = to;
            }
            let length = chain
                .iter()
                .map(|&section| {
                    sections[section]
                        .iter()
                        .map(|&lane| lanes[lane].length_meters)
                        .fold(f64::INFINITY, f64::min)
                })
                .sum();
            let free_flow_cost = internal_penalty
                + chain
                    .iter()
                    .map(|&section| {
                        lane_cost_at_ratio(
                            shortest_lane(lanes, &sections[section]),
                            VehicleType::CarA,
                            1.0,
                        )
                    })
                    .sum::<f64>();
            let mut signature = DefaultHasher::new();
            for &section in &chain {
                for &lane in &sections[section] {
                    lanes[lane].id.hash(&mut signature);
                    lanes[lane].profile.hash(&mut signature);
                    lanes[lane]
                        .speed_limit_meters_per_second
                        .to_bits()
                        .hash(&mut signature);
                    for point in &lanes[lane].points {
                        (point.x.to_bits(), point.y.to_bits(), point.z.to_bits())
                            .hash(&mut signature);
                    }
                    for links in [&next[lane], &lateral[lane]] {
                        for &to in links {
                            if available(to as usize) {
                                lanes[to as usize].id.hash(&mut signature);
                            }
                        }
                    }
                }
            }
            internal_penalty.to_bits().hash(&mut signature);
            for (&to, penalty) in &successors[last] {
                lanes[sections[to][0]].id.hash(&mut signature);
                penalty.to_bits().hash(&mut signature);
            }
            edges.push(RoadEdge {
                key: lanes[sections[head][0]].id.clone(),
                signature: signature.finish(),
                noise: route_noise(&lanes[sections[head][0]].id),
                sections: chain,
                end: *lanes[sections[last][0]]
                    .points
                    .last()
                    .expect("validated lane points"),
                length,
                internal_penalty,
                free_flow_cost,
                turns: Vec::new(),
                weights: Weights::default(),
                last_invalidated_weights: Weights::default(),
            });
        }
        for edge in &mut edges {
            let last = *edge.sections.last().expect("nonempty road edge");
            edge.turns.extend(
                successors[last]
                    .iter()
                    .map(|(&to, &cost)| (section_edge[to], cost)),
            );
        }
        let max_speed =
            f64::from(config::ROUTE_MAX_SEARCH_SPEED_KMH) * config::METERS_PER_SECOND_PER_KMH;
        let mut meters_ratio: f64 = 1.0;
        for edge in &edges {
            for &(to, _) in &edge.turns {
                let separation = distance(edge.end, edges[to].end);
                if separation > 0.0 {
                    meters_ratio = meters_ratio.min(edges[to].length / separation);
                }
            }
        }
        let mut graph = Self {
            dependencies: vec![UNASSIGNED; lanes.len()],
            edges,
            sections,
            lane_edge: lane_section
                .iter()
                .map(|&section| {
                    if section == UNASSIGNED {
                        UNASSIGNED
                    } else {
                        section_edge[section]
                    }
                })
                .collect(),
            incoming,
            regions: lanes.iter().map(|lane| lane.region).collect(),
            seconds_per_meter: meters_ratio / max_speed * (1.0 - config::ROUTE_DRIVER_BIAS_SIGMA),
            landmarks: Vec::new(),
        };
        for edge in &graph.edges {
            for (position, &section) in edge.sections.iter().enumerate() {
                for &lane in &graph.sections[section] {
                    graph.dependencies[lane] = position;
                }
            }
        }
        graph.update_weights(lanes);
        graph.landmarks = graph.landmark_distances();
        for edge in &mut graph.edges {
            edge.last_invalidated_weights = edge.weights;
        }
        graph
    }

    fn update_weights(&mut self, lanes: &[SimLane]) {
        for edge in &mut self.edges {
            let mut weights = Weights {
                passenger: edge.internal_penalty,
                truck: edge.internal_penalty,
            };
            for &section in &edge.sections {
                let members = &self.sections[section];
                let ratio = members
                    .iter()
                    .map(|&lane| lanes[lane].congestion_speed_ratio)
                    .sum::<f64>()
                    / members.len() as f64;
                let representative = shortest_lane(lanes, members);
                weights.passenger += lane_cost_at_ratio(representative, VehicleType::CarA, ratio);
                weights.truck += lane_cost_at_ratio(representative, VehicleType::Truck, ratio);
            }
            edge.weights = weights;
        }
    }

    fn landmark_distances(&self) -> Vec<Landmark> {
        let count = self.edges.len();
        if count < config::ROUTE_LANDMARKS as usize {
            return Vec::new();
        }
        let mut forward = vec![Vec::new(); count];
        let mut reverse = vec![Vec::new(); count];
        for (from, edge) in self.edges.iter().enumerate() {
            for &(to, turn) in &edge.turns {
                let target = &self.edges[to];
                // Free flow and the most favorable bias bound every live weight below.
                let cost = turn
                    + target.free_flow_cost
                        * (1.0 - (target.noise * config::ROUTE_DRIVER_BIAS_SIGMA / 2.0).abs());
                forward[from].push((to, cost));
                reverse[to].push((from, cost));
            }
        }
        let mut selected = BTreeSet::new();
        let mut landmarks = Vec::new();
        for (x, z) in [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
            .into_iter()
            .take(config::ROUTE_LANDMARKS as usize)
        {
            let Some((id, _)) = self
                .edges
                .iter()
                .enumerate()
                .filter(|(id, _)| {
                    !forward[*id].is_empty() && !reverse[*id].is_empty() && !selected.contains(id)
                })
                .max_by(|(_, a), (_, b)| {
                    (a.end.x * x + a.end.z * z).total_cmp(&(b.end.x * x + b.end.z * z))
                })
            else {
                continue;
            };
            selected.insert(id);
            landmarks.push(Landmark {
                from: shortest_distances(&forward, id),
                to: shortest_distances(&reverse, id),
            });
        }
        landmarks
    }

    fn lower_bound(&self, current: usize, goal: usize) -> f64 {
        let direct =
            distance(self.edges[current].end, self.edges[goal].end) * self.seconds_per_meter;
        self.landmarks.iter().fold(direct, |lower, landmark| {
            // Directed triangle inequalities; incomparable infinities carry no bound.
            lower
                .max(landmark.from[goal] - landmark.from[current])
                .max(landmark.to[current] - landmark.to[goal])
        })
    }

    fn pair(&self, start: usize, goal: usize) -> Option<Pair> {
        let from = *self.lane_edge.get(start)?;
        let to = *self.lane_edge.get(goal)?;
        (from != UNASSIGNED && to != UNASSIGNED).then(|| {
            (
                from,
                to,
                from == to && self.dependencies[start] > self.dependencies[goal],
            )
        })
    }
}

#[derive(Default)]
struct CachedPair {
    variants: [Option<Option<Vec<usize>>>; VARIANTS],
    last_used: u64,
}

pub(super) struct RoutePlanner {
    graph: RoadGraph,
    cache: BTreeMap<Pair, CachedPair>,
    lru: BTreeSet<(u64, Pair)>,
    lookup: u64,
    costs: Vec<f64>,
    previous: Vec<usize>,
    touched: Vec<usize>,
    open: BinaryHeap<OpenEdge>,
    lane_previous: Vec<usize>,
    lane_open: Vec<(usize, usize)>,
    metrics: RouteSearchMetrics,
}

impl RoutePlanner {
    pub(super) fn new(
        lanes: &[SimLane],
        next: &[Vec<u32>],
        lateral: &[Vec<u32>],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        stops: &[usize],
    ) -> Self {
        let graph = RoadGraph::new(lanes, next, lateral, lane_maneuvers, maneuvers, stops);
        let count = graph.edges.len();
        Self {
            graph,
            cache: BTreeMap::new(),
            lru: BTreeSet::new(),
            lookup: 0,
            costs: vec![f64::INFINITY; count],
            previous: vec![UNASSIGNED; count],
            touched: Vec::with_capacity(count),
            open: BinaryHeap::with_capacity(count),
            lane_previous: vec![UNASSIGNED; lanes.len() * 2],
            lane_open: Vec::with_capacity(lanes.len()),
            metrics: RouteSearchMetrics::default(),
        }
    }

    pub(super) fn inherit_cache(&mut self, previous: &Self) {
        self.cache.clear();
        self.lru.clear();
        let indices: BTreeMap<_, _> = self
            .graph
            .edges
            .iter()
            .enumerate()
            .map(|(id, edge)| (edge.key.as_str(), id))
            .collect();
        let remap: Vec<_> = previous
            .graph
            .edges
            .iter()
            .map(|edge| {
                let &new = indices.get(edge.key.as_str())?;
                (self.graph.edges[new].signature == edge.signature
                    && !self.graph.edges[new]
                        .weights
                        .significant_change(edge.weights))
                .then_some(new)
            })
            .collect();
        self.metrics = previous.metrics.clone();
        self.lookup = previous.lookup;
        for (&(from, to, wrap), entry) in &previous.cache {
            let (Some(from), Some(to)) = (remap[from], remap[to]) else {
                continue;
            };
            let pair = (from, to, wrap);
            let variants = entry.variants.each_ref().map(|variant| {
                let path = variant.as_ref()?.as_ref()?;
                path.iter()
                    .map(|&edge| remap[edge])
                    .collect::<Option<Vec<_>>>()
                    .map(Some)
            });
            if variants.iter().any(Option::is_some) {
                self.lru.insert((entry.last_used, pair));
                self.cache.insert(
                    pair,
                    CachedPair {
                        variants,
                        last_used: entry.last_used,
                    },
                );
            }
        }
        self.metrics.invalidations += (previous.cache.len() - self.cache.len()) as u64;
    }

    pub(super) fn find_route(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
    ) -> Option<Vec<u32>> {
        self.find_route_with_wrap(start, goal, vehicle, bias, false)
    }

    pub(super) fn find_route_with_wrap(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
    ) -> Option<Vec<u32>> {
        let (from, to, behind) = self.graph.pair(start, goal)?;
        let pair = (from, to, behind || (from == to && wrap));
        let variant = if vehicle == VehicleType::Truck {
            0
        } else if bias < 0.0 {
            1
        } else {
            2
        };
        let pending = self
            .cache
            .get(&pair)
            .is_none_or(|entry| entry.variants[variant].is_none());
        self.metrics.cache_hits += u64::from(!pending);
        self.metrics.cache_misses += u64::from(pending);
        if pending {
            let bias = match variant {
                1 => -config::ROUTE_DRIVER_BIAS_SIGMA / 2.0,
                2 => config::ROUTE_DRIVER_BIAS_SIGMA / 2.0,
                _ => 0.0,
            };
            let route = if from == to && !pair.2 {
                Some(vec![from])
            } else {
                let vehicle = if variant == 0 {
                    VehicleType::Truck
                } else {
                    VehicleType::CarA
                };
                let started = diagnostic_now_ms();
                let route = self.search(pair, vehicle, bias);
                let elapsed = diagnostic_now_ms() - started;
                self.metrics.searches += 1;
                self.metrics.search_ms += elapsed;
                self.metrics.search_ms_max = self.metrics.search_ms_max.max(elapsed);
                route
            };
            if !self.cache.contains_key(&pair)
                && self.cache.len() >= config::ROUTE_CACHE_PAIRS as usize
            {
                if let Some((_, evicted)) = self.lru.pop_first() {
                    self.cache.remove(&evicted);
                }
            }
            self.cache.entry(pair).or_default().variants[variant] = Some(route);
        }
        let entry = self.cache.get_mut(&pair).expect("cached road pair");
        self.lru.remove(&(entry.last_used, pair));
        self.lookup += 1;
        entry.last_used = self.lookup;
        self.lru.insert((entry.last_used, pair));
        let edges = entry.variants[variant].as_ref()?.as_ref()?;
        project_lanes(
            &self.graph,
            &mut self.lane_previous,
            &mut self.lane_open,
            edges,
            start,
            goal,
        )
    }

    fn search(
        &mut self,
        (start, goal, wrap): Pair,
        vehicle: VehicleType,
        bias: f64,
    ) -> Option<Vec<usize>> {
        for edge in self.touched.drain(..) {
            self.costs[edge] = f64::INFINITY;
        }
        self.open.clear();
        if !wrap {
            self.costs[start] = 0.0;
            self.previous[start] = UNASSIGNED;
            self.touched.push(start);
        }
        self.open.push(OpenEdge {
            id: start,
            cost: 0.0,
            estimate: 0.0,
        });
        while let Some(current) = self.open.pop() {
            if current.cost > self.costs[current.id] {
                continue;
            }
            if current.id == goal && (!wrap || current.cost > 0.0) {
                let mut path = vec![goal];
                let mut cursor = self.previous[goal];
                while cursor != start {
                    path.push(cursor);
                    cursor = self.previous[cursor];
                }
                path.push(start);
                path.reverse();
                return Some(path);
            }
            self.metrics.nodes_expanded += 1;
            for &(id, penalty) in &self.graph.edges[current.id].turns {
                let edge = &self.graph.edges[id];
                let cost = current.cost
                    + penalty
                    + edge.weights.for_vehicle(vehicle) * (1.0 + bias * edge.noise);
                if cost >= self.costs[id] {
                    continue;
                }
                let estimate = cost + self.graph.lower_bound(id, goal);
                if estimate.is_infinite() {
                    continue;
                }
                if self.costs[id].is_infinite() {
                    self.touched.push(id);
                }
                self.costs[id] = cost;
                self.previous[id] = current.id;
                self.open.push(OpenEdge { id, cost, estimate });
            }
        }
        None
    }

    pub(super) fn path_cost(
        &self,
        lanes: &[SimLane],
        next: &[Vec<u32>],
        lateral: &[Vec<u32>],
        lane_maneuvers: &[Vec<usize>],
        maneuvers: &[SimManeuver],
        path: &[u32],
        vehicle: VehicleType,
        _bias: f64,
    ) -> f64 {
        let Some(&first) = path.first() else {
            return f64::INFINITY;
        };
        let mut total = lane_cost(&lanes[first as usize], vehicle);
        for pair in path.windows(2) {
            let from = pair[0] as usize;
            let to = pair[1] as usize;
            if lateral[from].contains(&pair[1]) {
                total += config::ROUTE_LANE_CHANGE_PENALTY_SECONDS;
            } else if next[from].contains(&pair[1]) {
                total +=
                    connection_cost(&lanes[from], &lanes[to], &lane_maneuvers[from], maneuvers)
                        + lane_cost(&lanes[to], vehicle);
            } else {
                return f64::INFINITY;
            }
        }
        total
    }

    fn invalidate_edges(&mut self, changed: &BTreeSet<usize>) -> usize {
        if changed.is_empty() {
            return 0;
        }
        let before = self.cache.len();
        self.cache.retain(|pair, entry| {
            let valid = !changed.contains(&pair.0)
                && !changed.contains(&pair.1)
                && entry
                    .variants
                    .iter()
                    .flatten()
                    .flatten()
                    .all(|path| path.iter().all(|edge| !changed.contains(edge)));
            if !valid {
                self.lru.remove(&(entry.last_used, *pair));
            }
            valid
        });
        let removed = before - self.cache.len();
        self.metrics.invalidations += removed as u64;
        removed
    }

    pub(super) fn update_weights(&mut self, lanes: &[SimLane]) -> bool {
        self.graph.update_weights(lanes);
        let mut changed = BTreeSet::new();
        for (id, edge) in self.graph.edges.iter_mut().enumerate() {
            if edge
                .weights
                .significant_change(edge.last_invalidated_weights)
            {
                edge.last_invalidated_weights = edge.weights;
                changed.insert(id);
            }
        }
        self.invalidate_edges(&changed);
        !changed.is_empty()
    }

    pub(super) fn invalidate_regions(&mut self, lanes: &[SimLane], regions: &[[i32; 2]]) -> usize {
        self.graph.update_weights(lanes);
        let edges = self
            .graph
            .regions
            .iter()
            .zip(&self.graph.lane_edge)
            .filter_map(|(region, &edge)| regions.contains(region).then_some(edge))
            .collect();
        self.invalidate_edges(&edges)
    }

    pub(super) fn crosses_node(&self, from: usize, to: usize) -> bool {
        self.graph.lane_edge[from] != self.graph.lane_edge[to]
            || self.graph.dependencies[from] > self.graph.dependencies[to]
    }

    pub(super) fn ends_at_node(&self, lane: usize) -> bool {
        self.graph
            .edges
            .get(self.graph.lane_edge[lane])
            .is_some_and(|edge| self.graph.dependencies[lane] + 1 == edge.sections.len())
    }

    pub(crate) fn metrics(&self) -> &RouteSearchMetrics {
        &self.metrics
    }

    pub(crate) fn reset_interval_metrics(&mut self) -> RouteSearchMetrics {
        let previous = std::mem::take(&mut self.metrics);
        self.metrics.invalidations = previous.invalidations;
        previous
    }
}

// Walk backwards on the selected road edges only. This supplies feasible
// approach lanes to the existing gap-checked lane-change and turn logic.
fn project_lanes(
    graph: &RoadGraph,
    previous: &mut [usize],
    open: &mut Vec<(usize, usize)>,
    edges: &[usize],
    start: usize,
    goal: usize,
) -> Option<Vec<u32>> {
    let last = edges.len() - 1;
    let wraps = last > 0 && edges[0] == edges[last];
    let count = graph.lane_edge.len();
    let id = |lane, step| {
        if wraps && step == last {
            count + lane
        } else {
            lane
        }
    };
    let stop = id(goal, last);
    previous[stop] = stop;
    open.push((goal, last));
    let mut cursor = 0;
    let mut result = None;
    while let Some(&(lane, step)) = open.get(cursor) {
        cursor += 1;
        if lane == start && step == 0 {
            let mut path = vec![start as u32];
            let mut next = start;
            while next != stop {
                next = previous[next];
                path.push((next % count) as u32);
            }
            result = Some(path);
            break;
        }
        for &(from, changing) in &graph.incoming[lane] {
            let edge = graph.lane_edge[from];
            let internal = edge == edges[step]
                && (changing || graph.dependencies[from] < graph.dependencies[lane]);
            let before = if internal {
                step
            } else if step > 0 && edge == edges[step - 1] {
                step - 1
            } else {
                continue;
            };
            let candidate = id(from, before);
            if previous[candidate] == UNASSIGNED {
                previous[candidate] = id(lane, step);
                open.push((from, before));
            }
        }
    }
    for (lane, step) in open.drain(..) {
        previous[id(lane, step)] = UNASSIGNED;
    }
    result
}

fn distance(a: GraphPoint, b: GraphPoint) -> f64 {
    (a.x - b.x).hypot(a.y - b.y).hypot(a.z - b.z)
}

fn shortest_distances(adjacency: &[Vec<(usize, f64)>], source: usize) -> Vec<f64> {
    let mut costs = vec![f64::INFINITY; adjacency.len()];
    let mut heap = BinaryHeap::new();
    costs[source] = 0.0;
    heap.push(OpenEdge {
        id: source,
        cost: 0.0,
        estimate: 0.0,
    });
    while let Some(current) = heap.pop() {
        if current.cost > costs[current.id] {
            continue;
        }
        for &(id, weight) in &adjacency[current.id] {
            let cost = current.cost + weight;
            if cost < costs[id] {
                costs[id] = cost;
                heap.push(OpenEdge {
                    id,
                    cost,
                    estimate: cost,
                });
            }
        }
    }
    costs
}

fn shortest_lane<'a>(lanes: &'a [SimLane], members: &[usize]) -> &'a SimLane {
    members
        .iter()
        .map(|&id| &lanes[id])
        .min_by(|a, b| a.length_meters.total_cmp(&b.length_meters))
        .expect("nonempty road section")
}

fn lane_cost(lane: &SimLane, vehicle: VehicleType) -> f64 {
    lane_cost_at_ratio(lane, vehicle, lane.congestion_speed_ratio)
}

fn lane_cost_at_ratio(lane: &SimLane, vehicle: VehicleType, ratio: f64) -> f64 {
    if lane.closed || !lane.drivable {
        return f64::INFINITY;
    }
    let limit = lane.speed_limit_meters_per_second;
    let mut speed = (limit * (1.0 + (ratio - 1.0) * config::CONGESTION_WEIGHT))
        .min(vehicle.max_speed_meters_per_second());
    let truck_slow = vehicle == VehicleType::Truck
        && (lane.profile == "dirt" || lane.profile.starts_with("street"));
    if truck_slow {
        speed *= config::TRUCK_SLOW_ROAD_SPEED_MULTIPLIER;
    }
    if speed <= f64::EPSILON {
        return f64::INFINITY;
    }
    lane.length_meters / speed
        + if truck_slow {
            f64::from(config::ROUTE_TRUCK_SLOW_ROAD_PENALTY_SECONDS)
        } else {
            0.0
        }
}

fn route_noise(key: &str) -> f64 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    (hasher.finish() as f64 / u64::MAX as f64) * 2.0 - 1.0
}

fn connection_cost(from: &SimLane, to: &SimLane, maneuvers: &[usize], all: &[SimManeuver]) -> f64 {
    let incoming = super::direction_at_distance(from, from.length_meters);
    let outgoing = super::direction_at_distance(to, 0.0);
    let dot = incoming[0] * outgoing[0] + incoming[1] * outgoing[1];
    let cross = incoming[0] * outgoing[1] - incoming[1] * outgoing[0];
    let mut cost = 0.0;
    if dot < -1.0 + config::TURN_COSINE_TOLERANCE {
        cost += f64::from(config::ROUTE_U_TURN_PENALTY_SECONDS);
    } else if cross >= crate::constants::roads::LANE_TURN_MIN_SINE {
        cost += config::ROUTE_LEFT_TURN_PENALTY_SECONDS;
    }
    if from.profile == "ramp" && to.profile == "highway" {
        cost += f64::from(config::ROUTE_MERGE_PENALTY_SECONDS);
    }
    if !maneuvers.is_empty() {
        cost += f64::from(
            if maneuvers
                .iter()
                .any(|&index| all[index].control == IntersectionControlKind::Signal)
            {
                config::ROUTE_SIGNAL_PENALTY_SECONDS
            } else {
                config::ROUTE_INTERSECTION_PENALTY_SECONDS
            },
        );
    }
    cost
}
