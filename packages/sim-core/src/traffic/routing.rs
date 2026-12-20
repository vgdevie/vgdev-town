#[cfg(test)]
use std::cmp::Ordering;
#[cfg(test)]
use std::collections::BinaryHeap;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::Serialize;

#[cfg(test)]
use super::GraphPoint;
use super::{diagnostic_now_ms, IntersectionControlKind, SimLane, SimManeuver, VehicleType};
use crate::constants::traffic as config;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct RouteSearchMetrics {
    pub searches: u64,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub invalidations: u64,
    pub route_trees: usize,
    pub route_tree_builds: u64,
    pub route_tree_ms: f64,
    pub search_ms: f64,
    pub search_ms_max: f64,
    pub nodes_expanded: u64,
}

#[cfg(test)]
#[derive(Clone, Copy)]
struct OpenEdge {
    id: usize,
    cost: f64,
    estimate: f64,
}

#[cfg(test)]
impl PartialEq for OpenEdge {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

#[cfg(test)]
impl Eq for OpenEdge {}

#[cfg(test)]
impl PartialOrd for OpenEdge {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[cfg(test)]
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
    #[cfg(test)]
    end: GraphPoint,
    #[cfg(test)]
    length: f64,
    internal_penalty: f64,
    #[cfg(test)]
    free_flow_cost: f64,
    // The actual lane connections are retained in `RoadGraph::incoming`.
    turns: Vec<(usize, f64)>,
    weights: Weights,
    last_invalidated_weights: Weights,
}

#[cfg(test)]
struct Landmark {
    from: Vec<f64>,
    to: Vec<f64>,
}

struct RoadGraph {
    edges: Vec<RoadEdge>,
    sections: Vec<Vec<usize>>,
    lane_edge: Vec<usize>,
    incoming: Vec<Vec<(usize, bool)>>,
    predecessors: Vec<Vec<(usize, f64)>>,
    regions: Vec<[i32; 2]>,
    dependencies: Vec<usize>,
    #[cfg(test)]
    seconds_per_meter: f64,
    #[cfg(test)]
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
            #[cfg(test)]
            let length = chain
                .iter()
                .map(|&section| {
                    sections[section]
                        .iter()
                        .map(|&lane| lanes[lane].length_meters)
                        .fold(f64::INFINITY, f64::min)
                })
                .sum();
            #[cfg(test)]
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
                #[cfg(test)]
                end: *lanes[sections[last][0]]
                    .points
                    .last()
                    .expect("validated lane points"),
                #[cfg(test)]
                length,
                internal_penalty,
                #[cfg(test)]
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
        let mut predecessors = vec![Vec::new(); edges.len()];
        for (from, edge) in edges.iter().enumerate() {
            for &(to, penalty) in &edge.turns {
                predecessors[to].push((from, penalty));
            }
        }
        #[cfg(test)]
        let max_speed =
            f64::from(config::ROUTE_MAX_SEARCH_SPEED_KMH) * config::METERS_PER_SECOND_PER_KMH;
        #[cfg(test)]
        let mut meters_ratio: f64 = 1.0;
        #[cfg(test)]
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
            predecessors,
            regions: lanes.iter().map(|lane| lane.region).collect(),
            #[cfg(test)]
            seconds_per_meter: meters_ratio / max_speed * (1.0 - config::ROUTE_DRIVER_BIAS_SIGMA),
            #[cfg(test)]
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
        #[cfg(test)]
        {
            graph.landmarks = graph.landmark_distances();
        }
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

    #[cfg(test)]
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

    #[cfg(test)]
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

type TreeKey = (usize, usize);

#[derive(Default)]
struct IndexedMinHeap {
    items: Vec<usize>,
    positions: Vec<usize>,
}

impl IndexedMinHeap {
    fn new(count: usize) -> Self {
        Self {
            items: Vec::with_capacity(count),
            positions: vec![UNASSIGNED; count],
        }
    }

    fn clear(&mut self) {
        for id in self.items.drain(..) {
            self.positions[id] = UNASSIGNED;
        }
    }

    fn push_or_decrease(&mut self, id: usize, costs: &[f64]) {
        let position = self.positions[id];
        if position == UNASSIGNED {
            let position = self.items.len();
            self.items.push(id);
            self.positions[id] = position;
            self.sift_up(position, costs);
        } else {
            self.sift_up(position, costs);
        }
    }

    fn pop(&mut self, costs: &[f64]) -> Option<usize> {
        let root = *self.items.first()?;
        self.positions[root] = UNASSIGNED;
        let last = self.items.pop().expect("heap root exists");
        if !self.items.is_empty() {
            self.items[0] = last;
            self.positions[last] = 0;
            self.sift_down(0, costs);
        }
        Some(root)
    }

    fn less(&self, first: usize, second: usize, costs: &[f64]) -> bool {
        costs[self.items[first]]
            .total_cmp(&costs[self.items[second]])
            .then_with(|| self.items[first].cmp(&self.items[second]))
            .is_lt()
    }

    fn swap(&mut self, first: usize, second: usize) {
        self.items.swap(first, second);
        self.positions[self.items[first]] = first;
        self.positions[self.items[second]] = second;
    }

    fn sift_up(&mut self, mut position: usize, costs: &[f64]) {
        while position > 0 {
            let parent = (position - 1) / 2;
            if !self.less(position, parent, costs) {
                break;
            }
            self.swap(position, parent);
            position = parent;
        }
    }

    fn sift_down(&mut self, mut position: usize, costs: &[f64]) {
        loop {
            let left = position * 2 + 1;
            if left >= self.items.len() {
                break;
            }
            let right = left + 1;
            let child = if right < self.items.len() && self.less(right, left, costs) {
                right
            } else {
                left
            };
            if !self.less(child, position, costs) {
                break;
            }
            self.swap(position, child);
            position = child;
        }
    }
}

struct TreeBuffer {
    costs: Vec<f64>,
    next: Vec<usize>,
    open: IndexedMinHeap,
    weights_version: u64,
    elapsed_ms: f64,
}

impl TreeBuffer {
    fn new(count: usize) -> Self {
        Self {
            costs: vec![f64::INFINITY; count],
            next: vec![UNASSIGNED; count],
            open: IndexedMinHeap::new(count),
            weights_version: 0,
            elapsed_ms: 0.0,
        }
    }

    fn begin(&mut self, goal: usize, weights_version: u64) {
        self.costs.fill(f64::INFINITY);
        self.next.fill(UNASSIGNED);
        self.open.clear();
        self.costs[goal] = 0.0;
        self.open.push_or_decrease(goal, &self.costs);
        self.weights_version = weights_version;
        self.elapsed_ms = 0.0;
    }
}

struct RouteTree {
    buffers: [TreeBuffer; 2],
    active: usize,
    ready: bool,
    building: Option<usize>,
    last_used: u64,
}

impl RouteTree {
    fn new(edge_count: usize, last_used: u64) -> Self {
        Self {
            buffers: [TreeBuffer::new(edge_count), TreeBuffer::new(edge_count)],
            active: 0,
            ready: false,
            building: None,
            last_used,
        }
    }
}

pub(super) enum TreeRouteLookup {
    Pending,
    Ready(Option<Vec<u32>>),
}

fn route_variant(vehicle: VehicleType, bias: f64) -> usize {
    if vehicle == VehicleType::Truck {
        0
    } else if bias < 0.0 {
        1
    } else {
        2
    }
}

fn variant_parameters(variant: usize) -> (VehicleType, f64) {
    match variant {
        0 => (VehicleType::Truck, 0.0),
        1 => (VehicleType::CarA, -config::ROUTE_DRIVER_BIAS_SIGMA / 2.0),
        2 => (VehicleType::CarA, config::ROUTE_DRIVER_BIAS_SIGMA / 2.0),
        _ => unreachable!("invalid route tree variant"),
    }
}

fn route_edges(
    tree: &TreeBuffer,
    graph: &RoadGraph,
    start: usize,
    goal: usize,
    variant: usize,
    wrap: bool,
) -> Option<Vec<usize>> {
    let mut path = Vec::new();
    let mut cursor;
    if start == goal {
        if !wrap {
            return Some(vec![goal]);
        }
        let (vehicle, bias) = variant_parameters(variant);
        let mut first = None;
        for &(next, turn_penalty) in &graph.edges[start].turns {
            if !tree.costs[next].is_finite() {
                continue;
            }
            let edge = &graph.edges[next];
            let cost = turn_penalty
                + edge.weights.for_vehicle(vehicle) * (1.0 + bias * edge.noise)
                + tree.costs[next];
            if first.is_none_or(|(best_cost, best_next)| {
                cost < best_cost || (cost == best_cost && next < best_next)
            }) {
                first = Some((cost, next));
            }
        }
        cursor = first?.1;
        path.push(start);
        path.push(cursor);
    } else {
        cursor = start;
        path.push(start);
    }
    let mut traversed = 0;
    while cursor != goal {
        let next = *tree.next.get(cursor)?;
        if next == UNASSIGNED {
            return None;
        }
        cursor = next;
        path.push(cursor);
        traversed += 1;
        if traversed > graph.edges.len() {
            return None;
        }
    }
    Some(path)
}

pub(super) struct RoutePlanner {
    graph: RoadGraph,
    pub(super) build_ms: f64,
    trees: BTreeMap<TreeKey, RouteTree>,
    lru: BTreeSet<(u64, TreeKey)>,
    build_queue: VecDeque<TreeKey>,
    queued: BTreeSet<TreeKey>,
    lookup: u64,
    weights_version: u64,
    refresh_cursor: usize,
    refresh_keys: Vec<TreeKey>,
    cancel_builds: Vec<TreeKey>,
    #[cfg(test)]
    costs: Vec<f64>,
    #[cfg(test)]
    previous: Vec<usize>,
    #[cfg(test)]
    touched: Vec<usize>,
    #[cfg(test)]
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
        let started = diagnostic_now_ms();
        let graph = RoadGraph::new(lanes, next, lateral, lane_maneuvers, maneuvers, stops);
        #[cfg(test)]
        let count = graph.edges.len();
        Self {
            graph,
            build_ms: diagnostic_now_ms() - started,
            trees: BTreeMap::new(),
            lru: BTreeSet::new(),
            build_queue: VecDeque::new(),
            queued: BTreeSet::new(),
            lookup: 0,
            weights_version: 0,
            refresh_cursor: 0,
            refresh_keys: Vec::with_capacity(config::ROUTE_TREES as usize),
            cancel_builds: Vec::with_capacity(config::ROUTE_TREES as usize),
            #[cfg(test)]
            costs: vec![f64::INFINITY; count],
            #[cfg(test)]
            previous: vec![UNASSIGNED; count],
            #[cfg(test)]
            touched: Vec::with_capacity(count),
            #[cfg(test)]
            open: BinaryHeap::with_capacity(count),
            lane_previous: vec![UNASSIGNED; lanes.len() * 2],
            lane_open: Vec::with_capacity(lanes.len()),
            metrics: RouteSearchMetrics::default(),
        }
    }

    pub(super) fn inherit_cache(&mut self, previous: &Self) {
        self.trees.clear();
        self.lru.clear();
        self.build_queue.clear();
        self.queued.clear();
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
        let mut invalidated = 0;
        for (&(goal, variant), old) in &previous.trees {
            if !old.ready {
                continue;
            }
            let Some(new_goal) = remap[goal] else {
                invalidated += 1;
                continue;
            };
            let old_buffer = &old.buffers[old.active];
            let valid = old_buffer
                .next
                .iter()
                .enumerate()
                .filter(|(edge, _)| old_buffer.costs[*edge].is_finite() && remap[*edge].is_some())
                .all(|(_, &next)| next == UNASSIGNED || remap[next].is_some());
            if !valid {
                invalidated += 1;
                continue;
            }
            let key = (new_goal, variant);
            self.make_room_for_tree();
            let mut tree = RouteTree::new(self.graph.edges.len(), old.last_used);
            tree.ready = true;
            for (old_edge, &new_edge) in remap.iter().enumerate() {
                let Some(new_edge) = new_edge else {
                    continue;
                };
                tree.buffers[0].costs[new_edge] = old_buffer.costs[old_edge];
                tree.buffers[0].next[new_edge] = if old_buffer.next[old_edge] == UNASSIGNED {
                    UNASSIGNED
                } else {
                    remap[old_buffer.next[old_edge]].expect("validated route tree edge")
                };
            }
            self.lru.insert((tree.last_used, key));
            self.trees.insert(key, tree);
        }
        self.metrics.invalidations += invalidated;
        self.metrics.route_trees = self.trees.len();
    }

    pub(super) fn queue_warm_destinations(&mut self, destinations: &[(usize, u64)]) {
        let mut ordered = destinations.to_vec();
        ordered.sort_unstable_by(|(lane_a, capacity_a), (lane_b, capacity_b)| {
            capacity_b.cmp(capacity_a).then_with(|| lane_a.cmp(lane_b))
        });
        for (lane, _) in ordered {
            let Some(&goal) = self.graph.lane_edge.get(lane) else {
                continue;
            };
            if goal == UNASSIGNED {
                continue;
            }
            for variant in 0..VARIANTS {
                let key = (goal, variant);
                if self.trees.get(&key).is_some_and(|tree| tree.ready) || self.queued.contains(&key)
                {
                    continue;
                }
                if self.queued.len() >= config::ROUTE_TREES as usize {
                    return;
                }
                self.queued.insert(key);
                self.build_queue.push_back(key);
            }
        }
    }

    pub(super) fn advance_trees(&mut self, deadline: f64, mut now_ms: impl FnMut() -> f64) {
        while now_ms() < deadline {
            let Some(key) = self.build_queue.pop_front() else {
                break;
            };
            self.queued.remove(&key);
            if !self.trees.contains_key(&key) && !self.insert_tree(key) {
                continue;
            }
            if self.trees[&key].building.is_none() {
                if self.trees[&key].ready {
                    continue;
                }
                self.begin_tree_buffer(key);
            }
            let (goal, variant) = key;
            let slot = self.trees[&key].building.expect("tree build was started");
            let buffer = &mut self.trees.get_mut(&key).expect("tree exists").buffers[slot];
            if buffer.weights_version != self.weights_version {
                buffer.begin(goal, self.weights_version);
            }
            let started = now_ms();
            let complete = loop {
                if now_ms() >= deadline {
                    break false;
                }
                let Some(current) = buffer.open.pop(&buffer.costs) else {
                    break true;
                };
                let current_cost = buffer.costs[current];
                for &(predecessor, penalty) in &self.graph.predecessors[current] {
                    let edge = &self.graph.edges[current];
                    let (vehicle, bias) = variant_parameters(variant);
                    let cost = current_cost
                        + penalty
                        + edge.weights.for_vehicle(vehicle) * (1.0 + bias * edge.noise);
                    let previous = buffer.costs[predecessor];
                    if cost < previous || (cost == previous && current < buffer.next[predecessor]) {
                        buffer.costs[predecessor] = cost;
                        buffer.next[predecessor] = current;
                        buffer.open.push_or_decrease(predecessor, &buffer.costs);
                    }
                }
                self.metrics.nodes_expanded += 1;
            };
            let elapsed = (now_ms() - started).max(0.0);
            buffer.elapsed_ms += elapsed;
            self.metrics.route_tree_ms += elapsed;
            self.metrics.search_ms += elapsed;
            self.metrics.search_ms_max = self.metrics.search_ms_max.max(buffer.elapsed_ms);
            if complete {
                let tree = self.trees.get_mut(&key).expect("tree exists");
                tree.active = slot;
                tree.ready = true;
                tree.building = None;
                self.metrics.searches += 1;
                self.metrics.route_tree_builds += 1;
            } else {
                self.queue_tree(key, true);
                break;
            }
        }
    }

    pub(super) fn route_from_tree(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
        record_metrics: bool,
        already_waiting: bool,
    ) -> TreeRouteLookup {
        let Some((from, to, behind)) = self.graph.pair(start, goal) else {
            return TreeRouteLookup::Ready(None);
        };
        let wrap = from == to && (behind || wrap);
        let variant = route_variant(vehicle, bias);
        if from == to && !wrap {
            if record_metrics && !already_waiting {
                self.metrics.cache_hits += 1;
            }
            return TreeRouteLookup::Ready(project_lanes(
                &self.graph,
                &mut self.lane_previous,
                &mut self.lane_open,
                &[from],
                start,
                goal,
            ));
        }
        let key = (to, variant);
        if !self.trees.get(&key).is_some_and(|tree| tree.ready) {
            if record_metrics && !already_waiting {
                self.metrics.cache_misses += 1;
            }
            self.begin_tree(key, true);
            return TreeRouteLookup::Pending;
        }
        if record_metrics && !already_waiting {
            self.metrics.cache_hits += 1;
        }
        self.touch_tree(key);
        let tree = &self.trees[&key];
        let edges = route_edges(
            &tree.buffers[tree.active],
            &self.graph,
            from,
            to,
            variant,
            wrap,
        );
        TreeRouteLookup::Ready(edges.and_then(|edges| {
            project_lanes(
                &self.graph,
                &mut self.lane_previous,
                &mut self.lane_open,
                &edges,
                start,
                goal,
            )
        }))
    }

    pub(super) fn request_tree_for_trip(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
    ) -> bool {
        let Some((from, to, behind)) = self.graph.pair(start, goal) else {
            return true;
        };
        if from == to && !(behind || wrap) {
            return true;
        }
        let key = (to, route_variant(vehicle, bias));
        if self.trees.get(&key).is_some_and(|tree| tree.ready) {
            return true;
        }
        self.metrics.cache_misses += 1;
        self.begin_tree(key, true);
        false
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
        match self.route_from_tree(start, goal, vehicle, bias, wrap, true, false) {
            TreeRouteLookup::Ready(route) => route,
            TreeRouteLookup::Pending => {
                let (_, goal_edge, _) = self.graph.pair(start, goal)?;
                let key = (goal_edge, route_variant(vehicle, bias));
                self.build_tree_to_completion(key);
                match self.route_from_tree(start, goal, vehicle, bias, wrap, false, true) {
                    TreeRouteLookup::Ready(route) => route,
                    TreeRouteLookup::Pending => None,
                }
            }
        }
    }

    fn build_tree_to_completion(&mut self, key: TreeKey) {
        self.begin_tree(key, true);
        let mut queued = std::mem::take(&mut self.build_queue);
        let mut pending = std::mem::take(&mut self.queued);
        self.build_queue.push_back(key);
        self.queued.insert(key);
        loop {
            if !self.trees.get(&key).is_some_and(|tree| tree.ready) {
                self.advance_trees(f64::INFINITY, || 0.0);
            } else {
                break;
            }
        }
        queued.retain(|queued_key| *queued_key != key);
        pending.remove(&key);
        self.build_queue = queued;
        self.queued = pending;
    }

    fn begin_tree(&mut self, key: TreeKey, priority: bool) -> bool {
        if !self.trees.contains_key(&key) && !self.insert_tree(key) {
            return false;
        }
        let should_start = {
            let tree = self.trees.get(&key).expect("tree was inserted");
            tree.building.is_none() && !tree.ready
        };
        if should_start {
            self.begin_tree_buffer(key);
        }
        if self.trees[&key].building.is_some() {
            self.queue_tree(key, priority);
        }
        true
    }

    fn insert_tree(&mut self, key: TreeKey) -> bool {
        if !self.make_room_for_tree() {
            return false;
        }
        let tree = RouteTree::new(self.graph.edges.len(), self.lookup);
        self.lru.insert((tree.last_used, key));
        self.trees.insert(key, tree);
        self.metrics.route_trees = self.trees.len();
        true
    }

    fn begin_tree_buffer(&mut self, key: TreeKey) {
        let tree = self.trees.get_mut(&key).expect("tree was inserted");
        let slot = if tree.ready { 1 - tree.active } else { 0 };
        tree.buffers[slot].begin(key.0, self.weights_version);
        tree.building = Some(slot);
    }

    fn refresh_tree(&mut self, key: TreeKey) {
        let should_start = self
            .trees
            .get(&key)
            .is_some_and(|tree| tree.building.is_none());
        if should_start {
            self.begin_tree_buffer(key);
        }
        if self.trees.contains_key(&key) {
            self.queue_tree(key, false);
        }
    }

    fn queue_tree(&mut self, key: TreeKey, priority: bool) {
        if self.queued.insert(key) {
            if priority {
                self.build_queue.push_front(key);
            } else {
                self.build_queue.push_back(key);
            }
        } else if priority {
            self.build_queue.retain(|queued| *queued != key);
            self.build_queue.push_front(key);
        }
    }

    fn touch_tree(&mut self, key: TreeKey) {
        let tree = self.trees.get_mut(&key).expect("cached tree");
        self.lru.remove(&(tree.last_used, key));
        self.lookup = self.lookup.wrapping_add(1);
        tree.last_used = self.lookup;
        self.lru.insert((tree.last_used, key));
    }

    fn make_room_for_tree(&mut self) -> bool {
        if self.trees.len() < config::ROUTE_TREES as usize {
            return true;
        }
        let Some((_, evicted)) = self.lru.pop_first() else {
            return false;
        };
        self.trees.remove(&evicted);
        self.queued.remove(&evicted);
        self.build_queue.retain(|queued| *queued != evicted);
        self.metrics.route_trees = self.trees.len();
        true
    }

    #[cfg(test)]
    pub(super) fn a_star_cost(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
    ) -> Option<f64> {
        let (from, to, wrap) = self.graph.pair(start, goal)?;
        let path = self.search((from, to, wrap), vehicle, bias)?;
        let _ = path;
        Some(self.costs[to])
    }

    #[cfg(test)]
    pub(super) fn tree_cost(
        &self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
    ) -> Option<f64> {
        let (from, to, _) = self.graph.pair(start, goal)?;
        let tree = self.trees.get(&(to, route_variant(vehicle, bias)))?;
        tree.ready.then_some(tree.buffers[tree.active].costs[from])
    }

    #[cfg(test)]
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
        self.refresh_keys.clear();
        self.cancel_builds.clear();
        for (&key, tree) in &self.trees {
            let active_affected =
                tree.ready && tree_buffer_touches(&tree.buffers[tree.active], changed);
            let building_affected = tree
                .building
                .is_some_and(|slot| tree_buffer_touches(&tree.buffers[slot], changed));
            if active_affected {
                self.refresh_keys.push(key);
            } else if building_affected {
                self.cancel_builds.push(key);
            }
        }
        for index in 0..self.cancel_builds.len() {
            let key = self.cancel_builds[index];
            self.queued.remove(&key);
            self.build_queue.retain(|queued| *queued != key);
            self.trees.get_mut(&key).expect("tree exists").building = None;
        }
        let removed = self.refresh_keys.len();
        for key in self.refresh_keys.drain(..) {
            if let Some(tree) = self.trees.remove(&key) {
                self.lru.remove(&(tree.last_used, key));
                self.queued.remove(&key);
                self.build_queue.retain(|queued| *queued != key);
            }
        }
        self.metrics.route_trees = self.trees.len();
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
        if !changed.is_empty() {
            self.weights_version = self.weights_version.wrapping_add(1);
            self.refresh_keys.clear();
            let count = self.trees.len();
            if count > 0 {
                let limit = (config::ROUTE_TREE_REFRESH_PER_SAMPLE as usize).min(count);
                let start = self.refresh_cursor % count;
                self.refresh_keys
                    .extend(self.trees.keys().skip(start).take(limit).copied());
                if self.refresh_keys.len() < limit {
                    self.refresh_keys.extend(
                        self.trees
                            .keys()
                            .take(limit - self.refresh_keys.len())
                            .copied(),
                    );
                }
                self.refresh_cursor = (start + limit) % count;
                for index in 0..self.refresh_keys.len() {
                    let key = self.refresh_keys[index];
                    self.refresh_tree(key);
                }
            }
        }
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
        let mut previous = std::mem::take(&mut self.metrics);
        previous.route_trees = self.trees.len();
        self.metrics.invalidations = previous.invalidations;
        self.metrics.route_trees = self.trees.len();
        previous
    }
}

fn tree_buffer_touches(tree: &TreeBuffer, changed: &BTreeSet<usize>) -> bool {
    tree.next.iter().enumerate().any(|(edge, &next)| {
        tree.costs[edge].is_finite()
            && (changed.contains(&edge) || (next != UNASSIGNED && changed.contains(&next)))
    })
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

#[cfg(test)]
fn distance(a: GraphPoint, b: GraphPoint) -> f64 {
    (a.x - b.x).hypot(a.y - b.y).hypot(a.z - b.z)
}

#[cfg(test)]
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
