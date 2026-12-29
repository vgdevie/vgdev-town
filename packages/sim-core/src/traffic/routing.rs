use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::Serialize;

use super::cell_times::CellTimes;
use super::GraphPoint;
use super::{diagnostic_now_ms, IntersectionControlKind, SimLane, SimManeuver, VehicleType};
use crate::constants::traffic as config;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct RouteSearchMetrics {
    pub searches: u64,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub invalidations: u64,
    pub route_local_ms: f64,
    pub route_partial: u64,
    pub route_trees: usize,
    pub route_tree_bytes: usize,
    pub route_tree_builds: u64,
    pub route_tree_ms: f64,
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
type Pair = (usize, usize, bool);
type Cell = (i32, i32);

pub(super) fn adjacent_destination_cells(left: Cell, right: Cell) -> bool {
    (left.0 - right.0).abs() <= 1 && (left.1 - right.1).abs() <= 1
}

fn destination_cell(point: GraphPoint) -> Cell {
    let span = f64::from(config::ROUTE_DEST_CELL_TILES * crate::constants::grid::METERS_PER_TILE);
    (
        (point.x / span).floor() as i32,
        (point.z / span).floor() as i32,
    )
}

fn destination_roots(
    edges: &[RoadEdge],
    predecessors: &[Vec<(usize, f64)>],
) -> BTreeMap<Cell, usize> {
    // Prefer the largest mutually reachable group inside each cell so that
    // the destination suffix seldom has to fall back to a global search.
    let rank = |i: usize| {
        (
            predecessors[i].is_empty() || edges[i].turns.is_empty(),
            edges[i].length,
            i,
        )
    };
    let mut visit = vec![false; edges.len()];
    let mut finished = Vec::with_capacity(edges.len());
    let mut stack = Vec::new();
    for (id, edge) in edges.iter().enumerate() {
        if !edge.inside_cell || visit[id] {
            continue;
        }
        stack.push((id, false));
        while let Some((current, expanded)) = stack.pop() {
            if expanded {
                finished.push(current);
            } else if !std::mem::replace(&mut visit[current], true) {
                stack.push((current, true));
                stack.extend(edges[current].turns.iter().filter_map(|&(next, _)| {
                    (edges[next].inside_cell && edges[next].cell == edge.cell && !visit[next])
                        .then_some((next, false))
                }));
            }
        }
    }
    let mut roots = BTreeMap::<Cell, (usize, usize)>::new();
    for id in finished.into_iter().rev() {
        if !visit[id] {
            continue;
        }
        let cell = edges[id].cell;
        let mut representative = id;
        let mut size = 0;
        stack.push((id, false));
        visit[id] = false;
        while let Some((current, _)) = stack.pop() {
            size += 1;
            if rank(current) < rank(representative) {
                representative = current;
            }
            for &(previous, _) in &predecessors[current] {
                if visit[previous] && edges[previous].cell == cell {
                    visit[previous] = false;
                    stack.push((previous, false));
                }
            }
        }
        if roots.get(&cell).is_none_or(|&(best, root)| {
            size > best || (size == best && rank(representative) < rank(root))
        }) {
            roots.insert(cell, (size, representative));
        }
    }
    for (id, edge) in edges.iter().enumerate() {
        roots.entry(edge.cell).or_insert((0, id));
    }
    roots
        .into_iter()
        .map(|(cell, (_, root))| (cell, root))
        .collect()
}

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
    cell: Cell,
    inside_cell: bool,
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
    predecessors: Vec<Vec<(usize, f64)>>,
    regions: Vec<[i32; 2]>,
    dependencies: Vec<usize>,
    truck_penalty: bool,
    cell_roots: BTreeMap<Cell, usize>,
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
            let end = *lanes[sections[last][0]]
                .points
                .last()
                .expect("validated lane points");
            let cell = destination_cell(end);
            let inside_cell = chain
                .iter()
                .flat_map(|&section| &sections[section])
                .flat_map(|&lane| &lanes[lane].points)
                .all(|&point| destination_cell(point) == cell);
            edges.push(RoadEdge {
                key: lanes[sections[head][0]].id.clone(),
                signature: signature.finish(),
                noise: route_noise(&lanes[sections[head][0]].id),
                sections: chain,
                end,
                cell,
                inside_cell,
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
        let mut predecessors = vec![Vec::new(); edges.len()];
        for (from, edge) in edges.iter().enumerate() {
            for &(to, penalty) in &edge.turns {
                predecessors[to].push((from, penalty));
            }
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
        let truck_penalty = sections
            .iter()
            .flatten()
            .any(|&lane| truck_slow_road(&lanes[lane]));
        let cell_roots = destination_roots(&edges, &predecessors);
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
            truck_penalty,
            cell_roots,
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
                        * (1.0 - (target.noise * config::ROUTE_DRIVER_BIAS_SIGMA).abs());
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

    /// Goal edge of the tree that serves `edge`: the root of its destination cell,
    /// or the edge itself when it leaves the cell, because the cell suffix cannot
    /// end there. Building access lanes do not split edges, so such goals are common.
    fn cell_root(&self, edge: usize) -> usize {
        if self.edges[edge].inside_cell {
            self.cell_roots[&self.edges[edge].cell]
        } else {
            edge
        }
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

const NO_TURN: u8 = u8::MAX;
const PASSENGER_TREE: usize = 0;
const TRUCK_TREE: usize = 1;

/// Turn indices into `RoadEdge::turns` towards the goal; costs live only in the builder.
#[derive(Clone, Copy)]
struct TreeStep {
    best: u8,
    alt: u8,
}

const NO_STEP: TreeStep = TreeStep {
    best: NO_TURN,
    alt: NO_TURN,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BuildKind {
    Waiting,
    Warm,
    Refresh,
}

impl BuildKind {
    fn rank(self) -> u8 {
        match self {
            Self::Waiting => 2,
            Self::Warm => 1,
            Self::Refresh => 0,
        }
    }
}

struct TreeBuilder {
    key: Option<TreeKey>,
    kind: BuildKind,
    costs: Vec<f64>,
    open: IndexedMinHeap,
    steps: Vec<TreeStep>,
    finalize_cursor: Option<usize>,
    elapsed_ms: f64,
}

impl TreeBuilder {
    fn required_bytes(count: usize) -> usize {
        count.saturating_mul(
            std::mem::size_of::<f64>()
                + 2 * std::mem::size_of::<usize>()
                + std::mem::size_of::<TreeStep>(),
        )
    }

    fn new(count: usize) -> Self {
        Self {
            key: None,
            kind: BuildKind::Refresh,
            costs: vec![f64::INFINITY; count],
            open: IndexedMinHeap::new(count),
            steps: vec![NO_STEP; count],
            finalize_cursor: None,
            elapsed_ms: 0.0,
        }
    }

    fn begin(&mut self, key: TreeKey, kind: BuildKind) {
        self.costs.fill(f64::INFINITY);
        self.open.clear();
        self.costs[key.0] = 0.0;
        self.open.push_or_decrease(key.0, &self.costs);
        self.key = Some(key);
        self.kind = kind;
        self.finalize_cursor = None;
        self.elapsed_ms = 0.0;
    }

    fn bytes(&self) -> usize {
        self.costs.len() * std::mem::size_of::<f64>()
            + (self.open.positions.len() + self.open.items.capacity())
                * std::mem::size_of::<usize>()
            + self.steps.len() * std::mem::size_of::<TreeStep>()
    }
}

struct RouteTree {
    steps: Vec<TreeStep>,
    last_used: u64,
    /// Install serial; a route taken from an older install may improve.
    generation: u64,
}

pub(super) enum TreeRouteLookup {
    Pending,
    Ready(Option<Vec<u32>>),
}

impl TreeRouteLookup {
    fn ready(self) -> Option<Vec<u32>> {
        match self {
            Self::Ready(route) => route,
            Self::Pending => unreachable!("search without a deadline finishes"),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
struct SearchRequest {
    pair: Pair,
    vehicle: VehicleType,
    bias: f64,
    cell: Option<Cell>,
}

fn tree_vehicle(variant: usize) -> VehicleType {
    if variant == TRUCK_TREE {
        VehicleType::Truck
    } else {
        VehicleType::CarA
    }
}

type Candidate = (f64, usize, usize);

// The best continuation and, when it is almost as fast, one alternative.
// Every stored turn strictly lowers the cost to the goal, so walks terminate.
fn tree_step(
    graph: &RoadGraph,
    costs: &[f64],
    edge: usize,
    goal: usize,
    vehicle: VehicleType,
) -> TreeStep {
    let own = costs[edge];
    if !own.is_finite() {
        return NO_STEP;
    }
    let mut best: Option<Candidate> = None;
    let mut second: Option<Candidate> = None;
    let better = |a: Candidate, b: Option<Candidate>| {
        b.is_none_or(|b| a.0 < b.0 || (a.0 == b.0 && a.1 < b.1))
    };
    for (index, &(next, penalty)) in graph.edges[edge]
        .turns
        .iter()
        .enumerate()
        .take(NO_TURN as usize)
    {
        let remaining = costs[next];
        if !remaining.is_finite() || (edge != goal && remaining >= own) {
            continue;
        }
        let candidate = (
            penalty + graph.edges[next].weights.for_vehicle(vehicle) + remaining,
            next,
            index,
        );
        if better(candidate, best) {
            second = best;
            best = Some(candidate);
        } else if better(candidate, second) {
            second = Some(candidate);
        }
    }
    let Some((best_total, _, best_index)) = best else {
        return NO_STEP;
    };
    let alt = second
        .filter(|&(total, next, index)| {
            let local =
                graph.edges[edge].turns[index].1 + graph.edges[next].weights.for_vehicle(vehicle);
            total - best_total <= local * config::ROUTE_DRIVER_BIAS_SIGMA / 2.0
        })
        .map_or(NO_TURN, |(_, _, index)| index as u8);
    TreeStep {
        best: best_index as u8,
        alt,
    }
}

// Drivers split deterministically between near-equal continuations: the bias
// sign scales the per-edge noise exactly like the perceived edge weights.
fn tree_next(graph: &RoadGraph, steps: &[TreeStep], edge: usize, bias: f64) -> Option<usize> {
    let step = steps[edge];
    if step.best == NO_TURN {
        return None;
    }
    let turns = &graph.edges[edge].turns;
    let best = turns[step.best as usize].0;
    if step.alt != NO_TURN {
        let alt = turns[step.alt as usize].0;
        if bias * (graph.edges[alt].noise - graph.edges[best].noise) < 0.0 {
            return Some(alt);
        }
    }
    Some(best)
}

fn route_edges(
    steps: &[TreeStep],
    graph: &RoadGraph,
    start: usize,
    goal: usize,
    bias: f64,
    wrap: bool,
) -> Option<Vec<usize>> {
    let mut path = vec![start];
    let mut cursor = start;
    if start == goal {
        if !wrap {
            return Some(path);
        }
        // The goal edge stores its best loop back to itself.
        cursor = tree_next(graph, steps, goal, bias)?;
        path.push(cursor);
    }
    let mut traversed = 0;
    while cursor != goal {
        cursor = tree_next(graph, steps, cursor, bias)?;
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
    waiting_queue: VecDeque<TreeKey>,
    warm_queue: VecDeque<TreeKey>,
    refresh_queue: VecDeque<TreeKey>,
    queued: BTreeMap<TreeKey, BuildKind>,
    builder: TreeBuilder,
    lookup: u64,
    generation: u64,
    refresh_cursor: usize,
    refresh_keys: Vec<TreeKey>,
    costs: Vec<f64>,
    estimates: Vec<f64>,
    previous: Vec<usize>,
    touched: Vec<usize>,
    open: IndexedMinHeap,
    search_request: Option<SearchRequest>,
    search_elapsed: f64,
    lane_previous: Vec<usize>,
    lane_open: Vec<(usize, usize)>,
    metrics: RouteSearchMetrics,
    pub(super) cell_times: CellTimes,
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
        let count = graph.edges.len();
        let mut planner = Self {
            graph,
            build_ms: diagnostic_now_ms() - started,
            trees: BTreeMap::new(),
            lru: BTreeSet::new(),
            waiting_queue: VecDeque::new(),
            warm_queue: VecDeque::new(),
            refresh_queue: VecDeque::new(),
            queued: BTreeMap::new(),
            builder: TreeBuilder::new(
                if TreeBuilder::required_bytes(count) < config::ROUTE_TREE_BUDGET_BYTES as usize {
                    count
                } else {
                    0
                },
            ),
            lookup: 0,
            generation: 0,
            refresh_cursor: 0,
            refresh_keys: Vec::with_capacity(config::ROUTE_TREE_REFRESH_PER_SAMPLE as usize),
            costs: vec![f64::INFINITY; count],
            estimates: vec![f64::INFINITY; count],
            previous: vec![UNASSIGNED; count],
            touched: Vec::with_capacity(count),
            open: IndexedMinHeap::new(count),
            search_request: None,
            search_elapsed: 0.0,
            lane_previous: vec![UNASSIGNED; lanes.len() * 2],
            lane_open: Vec::with_capacity(lanes.len()),
            metrics: RouteSearchMetrics::default(),
            cell_times: CellTimes::default(),
        };
        planner.update_tree_metrics();
        planner
    }

    fn variant(&self, vehicle: VehicleType) -> usize {
        if vehicle == VehicleType::Truck && self.graph.truck_penalty {
            TRUCK_TREE
        } else {
            PASSENGER_TREE
        }
    }

    fn update_tree_metrics(&mut self) {
        self.metrics.route_trees = self.trees.len();
        self.metrics.route_tree_bytes = self.trees.len() * self.tree_bytes() + self.builder.bytes();
    }

    fn tree_bytes(&self) -> usize {
        self.graph.edges.len() * std::mem::size_of::<TreeStep>()
            + std::mem::size_of::<(TreeKey, RouteTree)>()
            + std::mem::size_of::<(u64, TreeKey)>()
    }

    fn tree_limit(&self) -> usize {
        if self.builder.steps.is_empty() {
            return 0;
        }
        ((config::ROUTE_TREE_BUDGET_BYTES as usize).saturating_sub(self.builder.bytes())
            / self.tree_bytes())
        .min(config::ROUTE_TREES as usize)
    }

    pub(super) fn inherit_cache(&mut self, previous: &Self) {
        self.trees.clear();
        self.lru.clear();
        self.waiting_queue.clear();
        self.warm_queue.clear();
        self.refresh_queue.clear();
        self.queued.clear();
        self.builder.key = None;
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
        self.generation = previous.generation;
        let mut invalidated = 0;
        for (&(goal, variant), old) in &previous.trees {
            let new_goal = remap[goal].filter(|&edge| {
                self.graph.cell_root(edge) == edge
                    && (variant == PASSENGER_TREE || self.graph.truck_penalty)
            });
            let (Some(new_goal), Some(steps)) = (
                new_goal,
                new_goal.and_then(|_| self.remap_steps(previous, &remap, &old.steps)),
            ) else {
                invalidated += 1;
                continue;
            };
            let key = (new_goal, variant);
            if self.tree_limit() == 0 {
                break;
            }
            if self.trees.len() >= self.tree_limit() {
                self.evict_tree();
            }
            self.lru.insert((old.last_used, key));
            self.trees.insert(
                key,
                RouteTree {
                    steps,
                    last_used: old.last_used,
                    generation: old.generation,
                },
            );
        }
        self.metrics.invalidations += invalidated;
        let graph = &self.graph;
        let trees = &self.trees;
        self.cell_times.inherit(&previous.cell_times, |goal| {
            remap[goal].filter(|&new| {
                graph.cell_root(new) == new && trees.contains_key(&(new, PASSENGER_TREE))
            })
        });
        self.update_tree_metrics();
    }

    /// Lanes the stored cell times start from, one per home cell. New cells get their
    /// times with a background refresh of the trees that already stand.
    pub(super) fn set_cell_origins(&mut self, origins: Vec<(Cell, usize)>) {
        if !self.cell_times.set_origins(origins) {
            return;
        }
        let keys: Vec<_> = self
            .trees
            .keys()
            .copied()
            .filter(|&(_, variant)| variant == PASSENGER_TREE)
            .collect();
        for key in keys {
            self.request_build(key, BuildKind::Refresh);
        }
    }

    /// Stored passenger time from a home cell to the destination cell of `goal`.
    pub(super) fn cell_seconds(&self, home: Cell, goal: usize) -> Option<f64> {
        let &edge = self.graph.lane_edge.get(goal)?;
        if edge == UNASSIGNED {
            return None;
        }
        self.cell_times.seconds(self.graph.cell_root(edge), home)
    }

    /// Reads the times of the home cells from the finished build.
    fn record_cell_times(&mut self, goal: usize) {
        if self.cell_times.origins().is_empty() {
            return;
        }
        let graph = &self.graph;
        let costs = &self.builder.costs;
        self.cell_times.record(goal, |lane| {
            let &edge = graph.lane_edge.get(lane)?;
            if edge == UNASSIGNED {
                return None;
            }
            let weight = graph.edges[edge]
                .weights
                .for_vehicle(tree_vehicle(PASSENGER_TREE));
            let rest = if edge == goal { 0.0 } else { costs[edge] };
            rest.is_finite().then_some(weight + rest)
        });
    }

    fn remap_steps(
        &self,
        previous: &Self,
        remap: &[Option<usize>],
        old_steps: &[TreeStep],
    ) -> Option<Vec<TreeStep>> {
        let mut steps = vec![NO_STEP; self.graph.edges.len()];
        for (old_edge, step) in old_steps.iter().enumerate() {
            if step.best == NO_TURN {
                continue;
            }
            let Some(new_edge) = remap[old_edge] else {
                continue;
            };
            let map_turn = |turn: u8| {
                let old_next = previous.graph.edges[old_edge].turns[turn as usize].0;
                let new_next = remap[old_next]?;
                self.graph.edges[new_edge]
                    .turns
                    .iter()
                    .position(|&(to, _)| to == new_next)
                    .map(|index| index as u8)
            };
            steps[new_edge] = TreeStep {
                best: map_turn(step.best)?,
                alt: if step.alt == NO_TURN {
                    NO_TURN
                } else {
                    map_turn(step.alt).unwrap_or(NO_TURN)
                },
            };
        }
        Some(steps)
    }

    pub(super) fn queue_warm_destinations(&mut self, destinations: &[(usize, u64)]) {
        let mut capacities = BTreeMap::new();
        for &(lane, capacity) in destinations {
            if let Some(&edge) = self
                .graph
                .lane_edge
                .get(lane)
                .filter(|&&edge| edge != UNASSIGNED)
            {
                *capacities.entry(self.graph.cell_root(edge)).or_insert(0) += capacity;
            }
        }
        let mut ordered: Vec<_> = capacities.into_iter().collect();
        ordered.sort_unstable_by(|(lane_a, capacity_a), (lane_b, capacity_b)| {
            capacity_b.cmp(capacity_a).then_with(|| lane_a.cmp(lane_b))
        });
        for (root, _) in ordered.into_iter().take(self.tree_limit()) {
            self.request_build((root, PASSENGER_TREE), BuildKind::Warm);
        }
    }

    fn queue_mut(&mut self, kind: BuildKind) -> &mut VecDeque<TreeKey> {
        match kind {
            BuildKind::Waiting => &mut self.waiting_queue,
            BuildKind::Warm => &mut self.warm_queue,
            BuildKind::Refresh => &mut self.refresh_queue,
        }
    }

    fn request_build(&mut self, key: TreeKey, kind: BuildKind) {
        if self.tree_limit() == 0 || (kind != BuildKind::Refresh && self.trees.contains_key(&key)) {
            return;
        }
        if self.builder.key == Some(key) {
            if kind.rank() > self.builder.kind.rank() {
                self.builder.kind = kind;
            }
            return;
        }
        if let Some(&existing) = self.queued.get(&key) {
            if existing.rank() >= kind.rank() {
                return;
            }
            self.queue_mut(existing).retain(|queued| *queued != key);
        }
        self.queued.insert(key, kind);
        self.queue_mut(kind).push_back(key);
    }

    fn requeue_builder(&mut self) {
        if let Some(key) = self.builder.key.take() {
            let kind = self.builder.kind;
            if self.queued.insert(key, kind).is_none() {
                self.queue_mut(kind).push_front(key);
            }
        }
    }

    fn next_build(&mut self, waiting_only: bool) -> Option<(TreeKey, BuildKind)> {
        loop {
            let (key, kind) = if let Some(key) = self.waiting_queue.pop_front() {
                (key, BuildKind::Waiting)
            } else if waiting_only {
                return None;
            } else if let Some(key) = self.warm_queue.pop_front() {
                (key, BuildKind::Warm)
            } else {
                (self.refresh_queue.pop_front()?, BuildKind::Refresh)
            };
            self.queued.remove(&key);
            // Refreshes need a live tree; waiting and warm builds only a missing one.
            if (kind == BuildKind::Refresh) == self.trees.contains_key(&key) {
                return Some((key, kind));
            }
        }
    }

    pub(super) fn advance_trees(&mut self, deadline: f64, now_ms: impl FnMut() -> f64) {
        self.advance(deadline, now_ms, false);
    }

    /// Builds only requested trees; warm-up and refreshes wait until after
    /// route requests have had their share of the deadline.
    pub(super) fn advance_waiting_trees(&mut self, deadline: f64, now_ms: impl FnMut() -> f64) {
        self.advance(deadline, now_ms, true);
    }

    fn advance(&mut self, deadline: f64, mut now_ms: impl FnMut() -> f64, waiting_only: bool) {
        while now_ms() < deadline {
            // Warm-up and refreshes yield to cells used by current trips.
            if self.builder.key.is_some() && self.builder.kind != BuildKind::Waiting {
                if !self.waiting_queue.is_empty() {
                    self.requeue_builder();
                } else if waiting_only {
                    break;
                }
            }
            if self.builder.key.is_none() {
                let Some((key, kind)) = self.next_build(waiting_only) else {
                    break;
                };
                self.builder.begin(key, kind);
            }
            let started = now_ms();
            let complete = self.step_builder(deadline, &mut now_ms);
            let elapsed = (now_ms() - started).max(0.0);
            self.builder.elapsed_ms += elapsed;
            self.metrics.route_tree_ms += elapsed;
            self.metrics.search_ms += elapsed;
            self.metrics.search_ms_max = self.metrics.search_ms_max.max(self.builder.elapsed_ms);
            if !complete {
                break;
            }
            self.install_built_tree();
        }
    }

    fn step_builder(&mut self, deadline: f64, now_ms: &mut impl FnMut() -> f64) -> bool {
        let (goal, variant) = self.builder.key.expect("tree build was started");
        let vehicle = tree_vehicle(variant);
        let stride = config::ROUTE_TREE_CLOCK_STRIDE.max(1) as usize;
        let builder = &mut self.builder;
        let graph = &self.graph;
        if builder.finalize_cursor.is_none() {
            let mut expanded = 0;
            loop {
                if expanded % stride == 0 && now_ms() >= deadline {
                    return false;
                }
                let Some(current) = builder.open.pop(&builder.costs) else {
                    builder.finalize_cursor = Some(0);
                    break;
                };
                let through =
                    builder.costs[current] + graph.edges[current].weights.for_vehicle(vehicle);
                for &(predecessor, penalty) in &graph.predecessors[current] {
                    let cost = through + penalty;
                    if cost < builder.costs[predecessor] {
                        builder.costs[predecessor] = cost;
                        builder.open.push_or_decrease(predecessor, &builder.costs);
                    }
                }
                expanded += 1;
                self.metrics.nodes_expanded += 1;
            }
        }
        let mut cursor = builder.finalize_cursor.expect("search finished");
        while cursor < graph.edges.len() {
            if cursor % stride == 0 && now_ms() >= deadline {
                builder.finalize_cursor = Some(cursor);
                return false;
            }
            builder.steps[cursor] = tree_step(graph, &builder.costs, cursor, goal, vehicle);
            cursor += 1;
        }
        builder.finalize_cursor = Some(cursor);
        true
    }

    fn install_built_tree(&mut self) {
        let key = self.builder.key.take().expect("completed tree build");
        if key.1 == PASSENGER_TREE {
            self.record_cell_times(key.0);
        }
        self.metrics.searches += 1;
        self.metrics.route_tree_builds += 1;
        self.generation += 1;
        let generation = self.generation;
        if let Some(tree) = self.trees.get_mut(&key) {
            std::mem::swap(&mut tree.steps, &mut self.builder.steps);
            tree.generation = generation;
        } else {
            let mut steps = if self.trees.len() >= self.tree_limit() {
                self.evict_tree()
            } else {
                vec![NO_STEP; self.graph.edges.len()]
            };
            std::mem::swap(&mut steps, &mut self.builder.steps);
            self.lookup = self.lookup.wrapping_add(1);
            self.lru.insert((self.lookup, key));
            self.trees.insert(
                key,
                RouteTree {
                    steps,
                    last_used: self.lookup,
                    generation,
                },
            );
        }
        self.update_tree_metrics();
    }

    /// Install serial of the tree that serves `start → goal`; `None` when the
    /// trip needs no tree or the tree is not built yet.
    pub(super) fn tree_generation(
        &self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
    ) -> Option<u64> {
        let (_, to, _) = self.graph.pair(start, goal)?;
        self.trees
            .get(&(self.graph.cell_root(to), self.variant(vehicle)))
            .map(|tree| tree.generation)
    }

    #[cfg(test)]
    pub(super) fn route_from_tree(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
        record_metrics: bool,
        already_counted: bool,
    ) -> TreeRouteLookup {
        self.lookup_tree_route(
            start,
            goal,
            vehicle,
            bias,
            wrap,
            record_metrics,
            already_counted,
            f64::INFINITY,
            &mut || 0.0,
        )
    }

    fn lookup_tree_route(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
        record_metrics: bool,
        already_counted: bool,
        deadline: f64,
        now_ms: &mut impl FnMut() -> f64,
    ) -> TreeRouteLookup {
        let Some((from, to, behind)) = self.graph.pair(start, goal) else {
            return TreeRouteLookup::Ready(None);
        };
        let wrap = from == to && (behind || wrap);
        let count = record_metrics && !already_counted;
        if from == to && !wrap {
            if count {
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
        let root = self.graph.cell_root(to);
        let key = (root, self.variant(vehicle));
        if !self.trees.contains_key(&key) {
            if count {
                self.metrics.cache_misses += 1;
            }
            self.request_build(key, BuildKind::Waiting);
            return TreeRouteLookup::Pending;
        }
        if count {
            self.metrics.cache_hits += 1;
        }
        self.touch_tree(key);
        let cell = self.graph.edges[to].cell;
        // A tree of its own ends exactly on a goal that leaves its cell.
        let exact = !self.graph.edges[to].inside_cell;
        let edges = if exact {
            route_edges(&self.trees[&key].steps, &self.graph, from, root, bias, wrap)
        } else if wrap {
            None
        } else if self.graph.edges[from].cell == cell {
            Some(vec![from])
        } else {
            route_edges(
                &self.trees[&key].steps,
                &self.graph,
                from,
                root,
                bias,
                false,
            )
        };
        let edges = edges.and_then(|mut edges| {
            if let Some(exact) = edges.iter().position(|&edge| edge == to) {
                edges.truncate(exact + 1);
                return Some(edges);
            }
            let entrance = edges
                .iter()
                .position(|&edge| self.graph.edges[edge].cell == cell)?;
            let anchor = edges.len() - 1;
            for index in [entrance, anchor] {
                let search = SearchRequest {
                    pair: (edges[index], to, false),
                    vehicle,
                    bias,
                    cell: Some(cell),
                };
                let local_started = now_ms();
                if let Some(suffix) = self.search_until(search, deadline, now_ms)? {
                    let elapsed = (now_ms() - local_started).max(0.0);
                    self.metrics.route_local_ms += elapsed;
                    self.metrics.search_ms += elapsed;
                    self.metrics.search_ms_max = self.metrics.search_ms_max.max(elapsed);
                    let (prefix_end, suffix_start) = edges[..=index]
                        .iter()
                        .enumerate()
                        .find_map(|(prefix_end, edge)| {
                            suffix
                                .iter()
                                .position(|other| other == edge)
                                .map(|suffix_start| (prefix_end, suffix_start))
                        })
                        .expect("local suffix starts on the tree path");
                    edges.truncate(prefix_end + 1);
                    edges.extend(suffix.into_iter().skip(suffix_start + 1));
                    return Some(edges);
                }
                self.metrics.route_local_ms += (now_ms() - local_started).max(0.0);
                if entrance == anchor {
                    break;
                }
            }
            None
        });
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
        wrap: bool,
    ) -> bool {
        let Some((from, to, behind)) = self.graph.pair(start, goal) else {
            return true;
        };
        if from == to && !(behind || wrap) {
            return true;
        }
        let key = (self.graph.cell_root(to), self.variant(vehicle));
        if self.trees.contains_key(&key) {
            return true;
        }
        self.metrics.cache_misses += 1;
        self.request_build(key, BuildKind::Waiting);
        false
    }

    pub(super) fn has_ready_tree(&self, goal: usize, vehicle: VehicleType) -> bool {
        self.graph.lane_edge.get(goal).is_some_and(|&edge| {
            edge != UNASSIGNED
                && self
                    .trees
                    .contains_key(&(self.graph.cell_root(edge), self.variant(vehicle)))
        })
    }

    pub(super) fn route_with_budget(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
        record_metrics: bool,
        already_counted: bool,
        deadline: f64,
        now_ms: &mut impl FnMut() -> f64,
    ) -> TreeRouteLookup {
        self.route_with_budget_waited(
            start,
            goal,
            vehicle,
            bias,
            wrap,
            record_metrics,
            already_counted,
            0.0,
            deadline,
            now_ms,
        )
    }

    pub(super) fn route_with_budget_waited(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
        record_metrics: bool,
        already_counted: bool,
        queued_wait_seconds: f64,
        deadline: f64,
        now_ms: &mut impl FnMut() -> f64,
    ) -> TreeRouteLookup {
        let Some((from, to, behind)) = self.graph.pair(start, goal) else {
            return TreeRouteLookup::Ready(None);
        };
        let direct = SearchRequest {
            pair: (from, to, from == to && (behind || wrap)),
            vehicle,
            bias,
            cell: None,
        };
        // A tree ends at a whole destination edge, so it cannot serve a loop back
        // to the same edge.
        let tree_unusable = from == to && (behind || wrap);
        if !tree_unusable && self.search_request != Some(direct) {
            match self.lookup_tree_route(
                start,
                goal,
                vehicle,
                bias,
                wrap,
                record_metrics,
                already_counted,
                deadline,
                now_ms,
            ) {
                result @ TreeRouteLookup::Ready(Some(_)) => return result,
                TreeRouteLookup::Ready(None) => return TreeRouteLookup::Ready(None),
                TreeRouteLookup::Pending => {
                    if queued_wait_seconds < f64::from(config::ROUTE_TREE_WAIT_SECONDS)
                        && !deadline.is_infinite()
                    {
                        return TreeRouteLookup::Pending;
                    }
                }
            }
        }
        self.direct_route(start, goal, vehicle, bias, wrap, deadline, now_ms)
    }

    pub(super) fn partial_route(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
    ) -> Option<Vec<u32>> {
        let Some((from, to, _behind)) = self.graph.pair(start, goal) else {
            return None;
        };
        let root = self.graph.cell_root(to);
        let key = (root, self.variant(vehicle));
        self.touch_tree_if_ready(key);
        if let Some(tree) = self.trees.get(&key) {
            if let Some(edges) = route_edges(&tree.steps, &self.graph, from, root, bias, false) {
                if let Some(path) = project_lanes(
                    &self.graph,
                    &mut self.lane_previous,
                    &mut self.lane_open,
                    &edges,
                    start,
                    goal,
                ) {
                    self.metrics.route_partial += 1;
                    return Some(path);
                }
            }
        }
        self.find_route_with_wrap(start, goal, vehicle, bias, wrap)
    }

    fn touch_tree_if_ready(&mut self, key: TreeKey) {
        if self.trees.contains_key(&key) {
            self.touch_tree(key);
        }
    }

    fn direct_route(
        &mut self,
        start: usize,
        goal: usize,
        vehicle: VehicleType,
        bias: f64,
        wrap: bool,
        deadline: f64,
        now_ms: &mut impl FnMut() -> f64,
    ) -> TreeRouteLookup {
        let Some((from, to, behind)) = self.graph.pair(start, goal) else {
            return TreeRouteLookup::Ready(None);
        };
        let request = SearchRequest {
            pair: (from, to, from == to && (behind || wrap)),
            vehicle,
            bias,
            cell: None,
        };
        let started = now_ms();
        let result = self.search_until(request, deadline, now_ms);
        let elapsed = (now_ms() - started).max(0.0);
        self.search_elapsed += elapsed;
        self.metrics.search_ms += elapsed;
        self.metrics.search_ms_max = self.metrics.search_ms_max.max(self.search_elapsed);
        let Some(edges) = result else {
            return TreeRouteLookup::Pending;
        };
        self.metrics.searches += 1;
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

    pub(super) fn search_pending(&self) -> bool {
        self.search_request.is_some()
    }

    pub(super) fn cancel_search(&mut self) {
        self.search_request = None;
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
        self.route_with_budget(
            start,
            goal,
            vehicle,
            bias,
            wrap,
            true,
            false,
            f64::INFINITY,
            &mut diagnostic_now_ms,
        )
        .ready()
    }

    fn touch_tree(&mut self, key: TreeKey) {
        let tree = self.trees.get_mut(&key).expect("cached tree");
        self.lru.remove(&(tree.last_used, key));
        self.lookup = self.lookup.wrapping_add(1);
        tree.last_used = self.lookup;
        self.lru.insert((tree.last_used, key));
    }

    fn evict_tree(&mut self) -> Vec<TreeStep> {
        let (_, evicted) = self.lru.pop_first().expect("full tree cache has entries");
        self.trees
            .remove(&evicted)
            .expect("LRU entry has a tree")
            .steps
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
        let path = self.search(SearchRequest {
            pair: (from, to, wrap),
            vehicle,
            bias,
            cell: None,
        })?;
        let _ = path;
        Some(self.costs[to])
    }

    /// Whether the goal lane lies on an edge that leaves its destination cell.
    #[cfg(test)]
    pub(super) fn is_long_goal(&self, start: usize, goal: usize) -> bool {
        self.graph
            .pair(start, goal)
            .is_some_and(|(_, to, _)| !self.graph.edges[to].inside_cell)
    }

    #[cfg(test)]
    pub(super) fn refresh_all_trees(&mut self) {
        let keys: Vec<_> = self.trees.keys().copied().collect();
        for key in keys {
            self.request_build(key, BuildKind::Refresh);
        }
    }

    #[cfg(test)]
    pub(super) fn is_building(&self, goal_lane: usize) -> bool {
        self.builder
            .key
            .is_some_and(|(goal, _)| self.graph.cell_root(self.graph.lane_edge[goal_lane]) == goal)
    }

    /// Cost of the unbiased tree path, measured like the A* oracle.
    #[cfg(test)]
    pub(super) fn tree_cost(&self, start: usize, goal: usize, vehicle: VehicleType) -> Option<f64> {
        let (from, to, wrap) = self.graph.pair(start, goal)?;
        let variant = self.variant(vehicle);
        let root = self.graph.cell_root(to);
        let tree = self.trees.get(&(root, variant))?;
        let path = route_edges(&tree.steps, &self.graph, from, root, 0.0, wrap)?;
        Some(
            path.windows(2)
                .map(|pair| {
                    let (_, penalty) = self.graph.edges[pair[0]]
                        .turns
                        .iter()
                        .find(|&&(next, _)| next == pair[1])
                        .copied()
                        .expect("tree path follows a turn");
                    penalty
                        + self.graph.edges[pair[1]]
                            .weights
                            .for_vehicle(tree_vehicle(variant))
                })
                .sum(),
        )
    }

    #[cfg(test)]
    fn search(&mut self, request: SearchRequest) -> Option<Vec<usize>> {
        self.search_until(request, f64::INFINITY, &mut || 0.0)
            .expect("search without a deadline finishes")
    }

    // Outer None means the search can resume; inner None means no path exists.
    fn search_until(
        &mut self,
        request: SearchRequest,
        deadline: f64,
        now_ms: &mut impl FnMut() -> f64,
    ) -> Option<Option<Vec<usize>>> {
        let SearchRequest {
            pair: (start, goal, wrap),
            vehicle,
            bias,
            cell,
        } = request;
        if self.search_request != Some(request) {
            self.search_request = Some(request);
            self.search_elapsed = 0.0;
            for edge in self.touched.drain(..) {
                self.costs[edge] = f64::INFINITY;
            }
            self.open.clear();
            if !wrap {
                self.costs[start] = 0.0;
                self.previous[start] = UNASSIGNED;
                self.touched.push(start);
            }
            self.estimates[start] = 0.0;
            self.open.push_or_decrease(start, &self.estimates);
        }
        let stride = config::ROUTE_TREE_CLOCK_STRIDE.max(1) as usize;
        for expanded in 0.. {
            if expanded % stride == 0 && now_ms() >= deadline {
                return None;
            }
            let Some(current) = self.open.pop(&self.estimates) else {
                break;
            };
            let initial_loop_edge = wrap && current == start && self.costs[start].is_infinite();
            if current == goal && !initial_loop_edge {
                let mut path = vec![goal];
                if start != goal || wrap {
                    let mut cursor = self.previous[goal];
                    while cursor != start {
                        path.push(cursor);
                        cursor = self.previous[cursor];
                    }
                    path.push(start);
                }
                path.reverse();
                self.search_request = None;
                return Some(Some(path));
            }
            self.metrics.nodes_expanded += 1;
            let current_cost = if initial_loop_edge {
                0.0
            } else {
                self.costs[current]
            };
            for &(id, penalty) in &self.graph.edges[current].turns {
                let edge = &self.graph.edges[id];
                if cell.is_some_and(|cell| {
                    (!edge.inside_cell && id != goal)
                        || !adjacent_destination_cells(cell, edge.cell)
                }) {
                    continue;
                }
                let cost = current_cost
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
                self.previous[id] = current;
                self.estimates[id] = estimate;
                self.open.push_or_decrease(id, &self.estimates);
            }
        }
        self.search_request = None;
        Some(None)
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
        for (&key, tree) in &self.trees {
            if tree_touches(&self.graph, key.0, &tree.steps, changed) {
                self.refresh_keys.push(key);
            }
        }
        // A partial build may already include old weights of the changed edges.
        if let Some(key) = self.builder.key {
            self.builder.begin(key, self.builder.kind);
        }
        let removed = self.refresh_keys.len();
        for index in 0..removed {
            let key = self.refresh_keys[index];
            if let Some(tree) = self.trees.remove(&key) {
                self.lru.remove(&(tree.last_used, key));
            }
            if let Some(kind) = self.queued.remove(&key) {
                self.queue_mut(kind).retain(|queued| *queued != key);
            }
        }
        self.refresh_keys.clear();
        self.update_tree_metrics();
        self.metrics.invalidations += removed as u64;
        removed
    }

    pub(super) fn update_weights(&mut self, lanes: &[SimLane]) -> bool {
        self.search_request = None;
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
                    self.request_build(key, BuildKind::Refresh);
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
        self.metrics.invalidations = previous.invalidations;
        self.update_tree_metrics();
        previous.route_trees = self.metrics.route_trees;
        previous.route_tree_bytes = self.metrics.route_tree_bytes;
        previous
    }
}

fn tree_touches(
    graph: &RoadGraph,
    goal: usize,
    steps: &[TreeStep],
    changed: &BTreeSet<usize>,
) -> bool {
    steps.iter().enumerate().any(|(edge, step)| {
        let reached = step.best != NO_TURN || edge == goal;
        reached
            && (changed.contains(&edge)
                || [step.best, step.alt].into_iter().any(|turn| {
                    turn != NO_TURN && changed.contains(&graph.edges[edge].turns[turn as usize].0)
                }))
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

fn distance(a: GraphPoint, b: GraphPoint) -> f64 {
    let (x, y, z) = (a.x - b.x, a.y - b.y, a.z - b.z);
    (x * x + y * y + z * z).sqrt()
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
    let truck_slow = vehicle == VehicleType::Truck && truck_slow_road(lane);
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

fn truck_slow_road(lane: &SimLane) -> bool {
    lane.profile == "dirt" || lane.profile.starts_with("street")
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
