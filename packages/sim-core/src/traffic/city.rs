//! City trip demand: commute, shopping and freight journeys between markers and buildings.
use super::routing::TreeRouteLookup;
use super::*;
use crate::constants::{grid, traffic::city_trips as config};
use crate::roads::{allows_trip_access, TripCapacity, TripSite, TripSourceId};

#[derive(Clone, Copy, PartialEq)]
enum Purpose {
    CommuteOut,
    CommuteBack,
    Shopping,
    FreightOut,
    FreightBack,
}

impl Purpose {
    const ALL: [Self; 5] = [
        Self::CommuteOut,
        Self::CommuteBack,
        Self::Shopping,
        Self::FreightOut,
        Self::FreightBack,
    ];

    /// Capacity that generates departures of this purpose at a source.
    fn origin_units(self, capacity: &TripCapacity) -> u32 {
        match self {
            Self::CommuteOut | Self::Shopping => capacity.residents,
            Self::CommuteBack => capacity.jobs,
            Self::FreightOut => capacity.depot,
            Self::FreightBack => capacity.freight,
        }
    }

    fn curve(self) -> &'static [f64] {
        match self {
            Self::CommuteOut => &config::COMMUTE_OUT,
            Self::CommuteBack => &config::COMMUTE_BACK,
            Self::Shopping => &config::SHOPPING,
            Self::FreightOut | Self::FreightBack => &config::FREIGHT,
        }
    }

    fn beta(self) -> f64 {
        match self {
            Self::CommuteOut | Self::CommuteBack => config::COMMUTE_BETA,
            Self::Shopping => config::SHOPPING_BETA,
            Self::FreightOut | Self::FreightBack => config::FREIGHT_BETA,
        }
    }

    fn target_capacity(self, zone: &Zone) -> u32 {
        let capacity = &zone.capacity;
        match self {
            Self::CommuteOut => capacity
                .jobs
                .saturating_sub(zone.at_work + zone.reserved_jobs),
            Self::CommuteBack => zone.away.saturating_sub(zone.reserved_returns),
            Self::Shopping => capacity.visitors.saturating_sub(zone.reserved_visits),
            Self::FreightOut => capacity.freight.saturating_sub(zone.freight_reserved()),
            Self::FreightBack => capacity.depot.saturating_sub(zone.freight_reserved()),
        }
    }

    fn can_depart(self, zone: &Zone) -> bool {
        match self {
            Self::CommuteOut | Self::Shopping => zone.away < zone.capacity.residents,
            Self::CommuteBack => zone.at_work > 0,
            Self::FreightOut | Self::FreightBack => true,
        }
    }

    fn vehicle(self, mix: Option<[f64; 4]>, sample: f64) -> VehicleType {
        match self {
            Self::FreightOut | Self::FreightBack => VehicleType::Truck,
            _ => vehicle_from_mix(&mix.unwrap_or(config::PASSENGER_VEHICLE_MIX), sample),
        }
    }
}

#[derive(Clone, Copy)]
struct Access {
    lane: usize,
    position: f64,
}

type Capacity = [u64; Purpose::ALL.len()];

#[derive(Default)]
struct CityTargets {
    zones: Vec<usize>,
    ranks: Vec<usize>,
    groups: Vec<std::ops::Range<usize>>,
    weights: Vec<Capacity>,
    tree: Vec<Capacity>,
}

impl CityTargets {
    fn new(zones: &[Zone]) -> Self {
        let mut accesses: Vec<_> = zones
            .iter()
            .enumerate()
            .filter_map(|(zone, value)| {
                let access = value.access?;
                Some(((access.lane, access.position.to_bits()), zone))
            })
            .collect();
        accesses.sort_unstable();
        let mut index = Self {
            zones: accesses.iter().map(|&(_, zone)| zone).collect(),
            ranks: vec![usize::MAX; zones.len()],
            groups: vec![0..0; accesses.len()],
            weights: vec![Capacity::default(); accesses.len()],
            tree: vec![Capacity::default(); accesses.len() + 1],
        };
        let mut start = 0;
        while start < accesses.len() {
            let end =
                start + accesses[start..].partition_point(|entry| entry.0 == accesses[start].0);
            for rank in start..end {
                let zone = index.zones[rank];
                index.ranks[zone] = rank;
                index.groups[rank] = start..end;
                index.update(zone, &zones[zone]);
            }
            start = end;
        }
        index
    }

    fn update(&mut self, zone: usize, value: &Zone) {
        let rank = self.ranks[zone];
        if rank == usize::MAX {
            return;
        }
        let new = Purpose::ALL.map(|purpose| u64::from(purpose.target_capacity(value)));
        let old = std::mem::replace(&mut self.weights[rank], new);
        let mut node = rank + 1;
        while node < self.tree.len() {
            for purpose in 0..new.len() {
                self.tree[node][purpose] = self.tree[node][purpose] - old[purpose] + new[purpose];
            }
            node += node & node.wrapping_neg();
        }
    }

    fn total_before(&self, mut end: usize, purpose: usize) -> u64 {
        let mut count = 0;
        while end != 0 {
            count += self.tree[end][purpose];
            end &= end - 1;
        }
        count
    }

    fn select(&self, from: usize, purpose: Purpose, sample: f64) -> Option<usize> {
        let group = self.groups.get(self.ranks[from])?;
        let purpose = purpose as usize;
        let prefix = self.total_before(group.start, purpose);
        let excluded = self.total_before(group.end, purpose) - prefix;
        let total = self.total_before(self.zones.len(), purpose) - excluded;
        if total == 0 {
            return None;
        }
        let mut rank = ((sample * total as f64) as u64).min(total - 1);
        if rank >= prefix {
            rank += excluded;
        }
        // Fenwick lower bound: descend the cumulative capacity without a scan.
        let mut step = self.tree.len().next_power_of_two() / 2;
        let mut position = 0;
        while step != 0 {
            let next = position + step;
            if next < self.tree.len() && self.tree[next][purpose] <= rank {
                rank -= self.tree[next][purpose];
                position = next;
            }
            step /= 2;
        }
        self.zones.get(position).copied()
    }
}

struct Zone {
    id: TripSourceId,
    anchor: (f64, f64),
    capacity: TripCapacity,
    vehicle_mix: Option<[f64; 4]>,
    access: Option<Access>,
    /// A demolished building kept only for journeys that still refer to it.
    retired: bool,
    away: u32,
    at_work: u32,
    reserved_jobs: u32,
    reserved_returns: u32,
    reserved_visits: u32,
    reserved_freight: u32,
    departed: u64,
    arrived: u64,
    offscreen: u64,
    lost: u64,
    no_target: u64,
}

impl Zone {
    fn is_building(&self) -> bool {
        matches!(self.id, TripSourceId::Building { .. })
    }

    /// A marker shares one reservation pool between shoppers and freight.
    fn freight_reserved(&self) -> u32 {
        if self.is_building() {
            self.reserved_freight
        } else {
            self.reserved_visits
        }
    }

    fn freight_reservation(&mut self) -> &mut u32 {
        if self.is_building() {
            &mut self.reserved_freight
        } else {
            &mut self.reserved_visits
        }
    }
}

struct Departure {
    from: usize,
    purpose: Purpose,
    credit: f64,
    tick_rate: f64,
    pending: bool,
}

#[derive(Clone, Copy)]
struct Journey {
    from: usize,
    to: usize,
    purpose: Purpose,
    finish: Access,
}

#[derive(Clone, Copy)]
pub(super) struct PendingCityTrip {
    departure: usize,
    start: Access,
    journey: Journey,
    vehicle: VehicleType,
    bias: f64,
    acceptance_sample: f64,
}

impl PendingCityTrip {
    pub(super) fn hash(self, hasher: &mut impl Hasher) {
        (
            self.departure,
            self.start.lane,
            self.start.position.to_bits(),
            self.journey.to,
            self.vehicle,
            self.bias.to_bits(),
            self.acceptance_sample.to_bits(),
        )
            .hash(hasher);
    }
}

pub(super) enum Arrival {
    Reached,
    Flow,
    Lost,
}

#[derive(Default)]
pub(super) struct CityDemand {
    zones: Vec<Zone>,
    targets: CityTargets,
    departures: Vec<Departure>,
    next_departure: usize,
    in_flight: Vec<Option<Journey>>,
    warm_regions: VecDeque<([i32; 2], usize)>,
    pending_routes: usize,
}

impl CityDemand {
    pub(super) fn pending_routes(&self) -> usize {
        self.pending_routes
    }

    /// Lanes that split road graph edges. Buildings never add stops, so their
    /// changes leave the road graph untouched.
    pub(super) fn route_stops(&self) -> Vec<usize> {
        self.zones
            .iter()
            .filter(|zone| !zone.is_building())
            .filter_map(|zone| zone.access.map(|access| access.lane))
            .collect()
    }

    pub(super) fn route_destinations(&self) -> Vec<(usize, u64)> {
        let mut capacities = BTreeMap::<usize, u64>::new();
        for zone in &self.zones {
            let Some(access) = zone.access else {
                continue;
            };
            let capacity = &zone.capacity;
            let units = capacity
                .residents
                .max(capacity.jobs)
                .max(capacity.visitors)
                .max(capacity.depot)
                .max(capacity.freight);
            *capacities.entry(access.lane).or_default() += u64::from(units);
        }
        capacities.into_iter().collect()
    }

    fn depart(&mut self, trip: Journey) {
        self.zones[trip.from].departed += 1;
        match trip.purpose {
            Purpose::CommuteOut => {
                self.zones[trip.from].away += 1;
                self.zones[trip.to].reserved_jobs += 1;
            }
            Purpose::CommuteBack => {
                self.zones[trip.from].at_work -= 1;
                self.zones[trip.to].reserved_returns += 1;
            }
            Purpose::Shopping => self.zones[trip.to].reserved_visits += 1,
            Purpose::FreightOut | Purpose::FreightBack => {
                *self.zones[trip.to].freight_reservation() += 1;
            }
        }
        self.targets.update(trip.from, &self.zones[trip.from]);
        self.targets.update(trip.to, &self.zones[trip.to]);
    }

    fn finish(&mut self, trip: Journey, outcome: Arrival) {
        let reached = !matches!(outcome, Arrival::Lost);
        // A demolished workplace or home sends the commuter straight back.
        let demolished = self.zones[trip.from].retired || self.zones[trip.to].retired;
        let destination = &mut self.zones[trip.to];
        match outcome {
            Arrival::Reached => destination.arrived += 1,
            Arrival::Flow => destination.offscreen += 1,
            Arrival::Lost => destination.lost += 1,
        }
        match trip.purpose {
            Purpose::CommuteOut => {
                destination.reserved_jobs -= 1;
                if reached && !demolished {
                    destination.at_work += 1;
                } else {
                    self.zones[trip.from].away -= 1;
                }
            }
            Purpose::CommuteBack => {
                destination.reserved_returns -= 1;
                destination.away -= 1;
            }
            Purpose::Shopping => destination.reserved_visits -= 1,
            Purpose::FreightOut | Purpose::FreightBack => *destination.freight_reservation() -= 1,
        }
        self.targets.update(trip.from, &self.zones[trip.from]);
        self.targets.update(trip.to, &self.zones[trip.to]);
    }
}

/// Removes the commuters that a demolished building employed or housed, so
/// they neither stay away forever nor keep a workplace occupied.
fn release_commuters(zones: &mut [Zone], removed: &[usize], in_flight: &[Option<Journey>]) {
    if removed.is_empty() {
        return;
    }
    let mut outbound = vec![0_u32; zones.len()];
    for trip in in_flight.iter().flatten() {
        if trip.purpose == Purpose::CommuteOut {
            outbound[trip.from] += 1;
        }
    }
    let working = |zones: &[Zone], home: usize| {
        zones[home]
            .away
            .saturating_sub(zones[home].reserved_returns + outbound[home])
    };
    // Which commuter fills which job is not stored: release them in zone order.
    let (mut next_home, mut next_work) = (0, 0);
    for &index in removed {
        let mut jobs = std::mem::take(&mut zones[index].at_work);
        while jobs > 0 && next_home < zones.len() {
            let released = working(zones, next_home).min(jobs);
            zones[next_home].away -= released;
            jobs -= released;
            if jobs > 0 {
                next_home += 1;
            }
        }
        let mut residents = working(zones, index);
        zones[index].away -= residents;
        while residents > 0 && next_work < zones.len() {
            let released = zones[next_work].at_work.min(residents);
            zones[next_work].at_work -= released;
            residents -= released;
            if residents > 0 {
                next_work += 1;
            }
        }
    }
}

impl TrafficSimulation {
    /// Buildings without a road that trips can use: the «нет связи» flag.
    pub(crate) fn unlinked_buildings(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        self.city
            .zones
            .iter()
            .filter(|zone| zone.is_building() && !zone.retired && zone.access.is_none())
            .map(|zone| zone.anchor)
    }

    pub(crate) fn configure_city_trips(&mut self, sites: Vec<TripSite>) {
        self.route_planner.cancel_search();
        let old_stops = self.city.route_stops();
        self.route_requests
            .retain(|request| matches!(request.work, RouteWork::Reroute { .. }));
        let main_component = self.main_city_component();
        let lane_ids: BTreeMap<_, _> = self
            .lanes
            .iter()
            .enumerate()
            .filter(|(index, lane)| main_component[*index] && allows_trip_access(&lane.profile))
            .map(|(index, lane)| (lane.id.as_str(), index))
            .collect();
        let tile_size = f64::from(grid::METERS_PER_TILE);
        let mut zones: Vec<_> = sites
            .into_iter()
            .map(|site| {
                let access = site.road.and_then(|((x, z), prefix)| {
                    let center = GraphPoint {
                        x: (f64::from(x) + 0.5) * tile_size,
                        y: 0.0,
                        z: (f64::from(z) + 0.5) * tile_size,
                    };
                    let anchor_x = site.anchor.0 * tile_size;
                    let anchor_z = site.anchor.1 * tile_size;
                    let mut best: Option<(f64, Access)> = None;
                    for (_, &lane) in lane_ids
                        .range(prefix.as_str()..)
                        .take_while(|(id, _)| id.starts_with(&prefix))
                    {
                        let position = closest_distance_along_lane(&self.lanes[lane], center);
                        let (point, _, _, _) = sample_lane(&self.lanes[lane], position);
                        let distance = (point.x - anchor_x).hypot(point.z - anchor_z);
                        if best.is_none_or(|(previous, _)| distance < previous) {
                            best = Some((distance, Access { lane, position }));
                        }
                    }
                    best.map(|(_, access)| access)
                });
                Zone {
                    id: site.id,
                    anchor: site.anchor,
                    capacity: site.capacity,
                    vehicle_mix: site.vehicle_mix,
                    access,
                    retired: false,
                    away: 0,
                    at_work: 0,
                    reserved_jobs: 0,
                    reserved_returns: 0,
                    reserved_visits: 0,
                    reserved_freight: 0,
                    departed: 0,
                    arrived: 0,
                    offscreen: 0,
                    lost: 0,
                    no_target: 0,
                }
            })
            .collect();
        let mut previous = std::mem::take(&mut self.city);
        let mut remap = vec![None; previous.zones.len()];
        let mut old_ids: BTreeMap<_, _> = previous
            .zones
            .iter()
            .enumerate()
            .filter(|(_, zone)| !zone.retired)
            .map(|(index, zone)| (zone.id.clone(), index))
            .collect();
        let matched: Vec<_> = zones.iter().map(|zone| old_ids.remove(&zone.id)).collect();
        let removed: Vec<_> = {
            let mut removed: Vec<_> = old_ids
                .into_values()
                .filter(|&index| previous.zones[index].is_building())
                .collect();
            removed.sort_unstable();
            removed
        };
        release_commuters(&mut previous.zones, &removed, &previous.in_flight);
        let mut old_zones: Vec<_> = previous.zones.into_iter().map(Some).collect();
        for (index, (zone, old_index)) in zones.iter_mut().zip(matched).enumerate() {
            if let Some(old_index) = old_index {
                let mut old = old_zones[old_index].take().expect("matched zone");
                old.access = zone.access;
                old.capacity = zone.capacity;
                old.vehicle_mix = zone.vehicle_mix;
                *zone = old;
                remap[old_index] = Some(index);
            }
        }
        // Retired endpoints live only while an existing journey needs their balance.
        for trip in previous.in_flight.iter().flatten() {
            for endpoint in [trip.from, trip.to] {
                if remap[endpoint].is_none() {
                    let mut zone = old_zones[endpoint].take().expect("journey endpoint");
                    zone.access = None;
                    zone.retired = zone.is_building();
                    remap[endpoint] = Some(zones.len());
                    zones.push(zone);
                }
            }
        }
        for trip in previous.in_flight.iter_mut().flatten() {
            trip.from = remap[trip.from].expect("retained origin");
            trip.to = remap[trip.to].expect("retained destination");
        }
        let mut credits: BTreeMap<_, _> = previous
            .departures
            .iter()
            .filter_map(|old| Some(((remap[old.from]?, old.purpose as usize), old.credit)))
            .collect();
        let mut departures = Vec::new();
        for purpose in Purpose::ALL {
            let curve = purpose.curve();
            let tick_rate = curve.len() as f64 * traffic_constants::SIMULATION_STEP_SECONDS
                / (curve.iter().sum::<f64>() * f64::from(traffic_constants::GAME_DAY_SECONDS));
            departures.extend(zones.iter().enumerate().filter_map(|(from, zone)| {
                let units = purpose.origin_units(&zone.capacity);
                (zone.access.is_some() && units > 0).then(|| Departure {
                    from,
                    purpose,
                    credit: credits.remove(&(from, purpose as usize)).unwrap_or(0.0),
                    tick_rate: f64::from(units) * tick_rate,
                    pending: false,
                })
            }));
        }
        let mut in_flight = previous.in_flight;
        if !departures.is_empty() {
            in_flight.resize(self.capacity, None);
        }
        // Building changes keep arriving while loaded regions still warm up.
        let mut warm_regions = previous.warm_regions;
        for (_, index) in &mut warm_regions {
            *index = (*index).min(departures.len());
        }
        if departures.is_empty() {
            warm_regions.clear();
        }
        self.city = CityDemand {
            targets: CityTargets::new(&zones),
            zones,
            next_departure: previous.next_departure % departures.len().max(1),
            departures,
            in_flight,
            warm_regions,
            pending_routes: 0,
        };
        if old_stops != self.city.route_stops() {
            self.rebuild_road_routing();
        } else {
            let destinations = self.city.route_destinations();
            self.route_planner.queue_warm_destinations(&destinations);
        }
    }

    pub(super) fn queue_city_warm_start(&mut self, regions: &BTreeSet<[i32; 2]>) {
        self.city
            .warm_regions
            .retain(|(region, _)| self.active_regions.contains(region));
        if !self.city.departures.is_empty() && self.trip_intensity > 0.0 {
            self.city
                .warm_regions
                .extend(regions.iter().map(|&region| (region, 0)));
        }
    }

    pub(super) fn warm_start_city_trips(&mut self) -> bool {
        let start = diagnostic_now_ms();
        let budget = f64::from(traffic_constants::TRAFFIC_WARM_START_MS);
        self.route_planner
            .advance_trees(start + budget / 2.0, diagnostic_now_ms);
        self.warm_start_city_trips_until(start + budget, diagnostic_now_ms)
    }

    pub(super) fn warm_start_city_trips_until(
        &mut self,
        deadline: f64,
        mut now_ms: impl FnMut() -> f64,
    ) -> bool {
        if self.city.warm_regions.is_empty() || self.route_planner.search_pending() {
            return false;
        }
        let mut spawned = false;
        for _ in 0..traffic_constants::WARM_START_ROUTE_SEARCHES_PER_FRAME {
            if now_ms() >= deadline {
                break;
            }
            let Some(&(region, index)) = self.city.warm_regions.front() else {
                break;
            };
            if !self.active_regions.contains(&region)
                || index == self.city.departures.len()
                || self.trip_intensity == 0.0
                || self.free_slots.is_empty()
            {
                self.city.warm_regions.pop_front();
                continue;
            }
            self.city
                .warm_regions
                .front_mut()
                .expect("pending region")
                .1 += 1;
            let source = &self.city.departures[index];
            let from = source.from;
            let purpose = source.purpose;
            let rate = source.tick_rate / traffic_constants::SIMULATION_STEP_SECONDS
                * daily_factor(purpose.curve(), self.game_time_seconds)
                * self.trip_intensity;
            if rate == 0.0 || !purpose.can_depart(&self.city.zones[from]) {
                continue;
            }
            let start = self.city.zones[from].access.expect("connected departure");
            let sample = self.random_unit();
            let Some(mut target) = self.city_target(from, purpose, sample) else {
                continue;
            };
            let mix = self.city.zones[from].vehicle_mix;
            let vehicle = purpose.vehicle(mix, self.random_unit());
            for _ in 0..traffic_constants::WARM_START_ROUTE_SEARCHES_PER_FRAME {
                if self.route_planner.has_ready_tree(target.1.lane, vehicle) || now_ms() >= deadline
                {
                    break;
                }
                let sample = self.random_unit();
                if let Some(candidate) =
                    self.city_target(from, purpose, sample).filter(|candidate| {
                        self.route_planner.has_ready_tree(candidate.1.lane, vehicle)
                    })
                {
                    target = candidate;
                    break;
                }
            }
            let (to, finish) = target;
            let wrap = start.lane == finish.lane && start.position >= finish.position;
            let path = match self.route_planner.route_with_budget(
                start.lane,
                finish.lane,
                vehicle,
                0.0,
                wrap,
                false,
                false,
                deadline,
                &mut now_ms,
            ) {
                TreeRouteLookup::Pending => {
                    self.route_planner.cancel_search();
                    break;
                }
                TreeRouteLookup::Ready(Some(path)) => path,
                TreeRouteLookup::Ready(None) => continue,
            };
            let seconds = self.route_planner.path_cost(
                &self.lanes,
                &self.next_lanes,
                &self.lateral_lanes,
                &self.lane_maneuvers,
                &self.maneuvers,
                &path,
                vehicle,
                0.0,
            );
            let positions = self.warm_route_positions(
                &path,
                start.position,
                finish.position,
                rate * (-purpose.beta() * seconds).exp(),
                &BTreeSet::from([region]),
            );
            let journey = Journey {
                from,
                to,
                purpose,
                finish,
            };
            for (step, position) in positions {
                if !purpose.can_depart(&self.city.zones[from])
                    || purpose.target_capacity(&self.city.zones[to]) == 0
                {
                    break;
                }
                if let Some(slot) = self.spawn_warm_agent(vehicle, &path, step, position) {
                    self.city.in_flight[slot] = Some(journey);
                    self.city.depart(journey);
                    spawned = true;
                }
            }
        }
        spawned
    }

    fn main_city_component(&self) -> Vec<bool> {
        let count = self.lanes.len();
        let mut visited: Vec<_> = self
            .lanes
            .iter()
            .map(|lane| !lane.drivable || lane.closed)
            .collect();
        let neighbors = |lane: usize| {
            self.next_lanes[lane]
                .iter()
                .chain(&self.lateral_lanes[lane])
                .map(|&lane| lane as usize)
        };
        let mut reverse = vec![Vec::new(); count];
        let mut order = Vec::with_capacity(count);
        let mut stack = Vec::new();
        for lane in 0..count {
            if self.lanes[lane].drivable && !self.lanes[lane].closed {
                for next in neighbors(lane) {
                    reverse[next].push(lane);
                }
            }
            stack.push((lane, false));
            while let Some((current, finished)) = stack.pop() {
                if finished {
                    order.push(current);
                } else if !visited[current] {
                    visited[current] = true;
                    stack.push((current, true));
                    stack.extend(neighbors(current).map(|next| (next, false)));
                }
            }
        }
        let mut components = vec![usize::MAX; count];
        let mut main = None;
        let mut best = 0;
        for root in order.into_iter().rev() {
            if components[root] != usize::MAX {
                continue;
            }
            let mut component_size = 0;
            let mut local_lanes = 0;
            components[root] = root;
            stack.push((root, false));
            while let Some((lane, _)) = stack.pop() {
                component_size += 1;
                local_lanes += usize::from(allows_trip_access(&self.lanes[lane].profile));
                for &next in &reverse[lane] {
                    if components[next] == usize::MAX {
                        components[next] = root;
                        stack.push((next, false));
                    }
                }
            }
            if component_size > 1 && local_lanes > best {
                best = local_lanes;
                main = Some(root);
            }
        }
        components.into_iter().map(|id| main == Some(id)).collect()
    }

    pub(super) fn spawn_city_trips(&mut self, budget: &mut i32) {
        let count = self.city.departures.len();
        if count == 0 || *budget == 0 {
            return;
        }
        let mut daily_factors = [0.0; Purpose::ALL.len()];
        for (factor, purpose) in daily_factors.iter_mut().zip(Purpose::ALL) {
            *factor = daily_factor(purpose.curve(), self.game_time_seconds);
        }
        for source in &mut self.city.departures {
            let zone = &self.city.zones[source.from];
            let factor = daily_factors[source.purpose as usize];
            if factor == 0.0 || self.trip_intensity == 0.0 || !source.purpose.can_depart(zone) {
                source.credit = 0.0;
            } else {
                source.credit = (source.credit + factor * source.tick_rate * self.trip_intensity)
                    .min(f64::from(source.purpose.origin_units(&zone.capacity)));
            }
        }
        for _ in 0..count {
            if *budget == 0 {
                break;
            }
            let index = self.city.next_departure;
            self.city.next_departure = (index + 1) % count;
            let source = &self.city.departures[index];
            if source.credit < 1.0 || source.pending {
                continue;
            }
            let from = source.from;
            let purpose = source.purpose;
            let zone = &self.city.zones[from];
            if !purpose.can_depart(zone) {
                continue;
            }
            let start = zone.access.expect("configured departure has road access");
            if self.lane_available(start.lane as u32)
                && (self.free_slots.is_empty() || !self.has_spawn_gap(start.lane, start.position))
            {
                continue;
            }
            let sample = self.random_unit();
            *budget -= 1;
            let Some((to, finish)) = self.city_target(from, purpose, sample) else {
                self.city.zones[from].no_target += 1;
                self.city.departures[index].credit -= 1.0;
                continue;
            };
            let mix = self.city.zones[from].vehicle_mix;
            let vehicle = purpose.vehicle(mix, self.random_unit());
            let bias =
                (self.random_unit() * 2.0 - 1.0) * traffic_constants::ROUTE_DRIVER_BIAS_SIGMA;
            let acceptance_sample = self.random_unit();
            let journey = Journey {
                from,
                to,
                purpose,
                finish,
            };
            let wrap = start.lane == finish.lane && start.position >= finish.position;
            let lookup_counted =
                !self
                    .route_planner
                    .request_tree_for_trip(start.lane, finish.lane, vehicle, wrap);
            self.city.departures[index].pending = true;
            self.city.pending_routes += 1;
            self.route_requests.push_back(RouteRequest {
                queued_tick: self.tick,
                lookup_counted,
                work: RouteWork::City(PendingCityTrip {
                    departure: index,
                    start,
                    journey,
                    vehicle,
                    bias,
                    acceptance_sample,
                }),
            });
        }
    }

    pub(super) fn city_route_with_budget(
        &mut self,
        trip: &PendingCityTrip,
        already_counted: bool,
        queued_wait_seconds: f64,
        deadline: f64,
        now_ms: &mut impl FnMut() -> f64,
    ) -> TreeRouteLookup {
        let wrap = trip.start.lane == trip.journey.finish.lane
            && trip.start.position >= trip.journey.finish.position;
        self.route_planner.route_with_budget_waited(
            trip.start.lane,
            trip.journey.finish.lane,
            trip.vehicle,
            trip.bias,
            wrap,
            true,
            already_counted,
            queued_wait_seconds,
            deadline,
            now_ms,
        )
    }

    pub(super) fn partial_city_route(&mut self, trip: &PendingCityTrip) -> Option<Vec<u32>> {
        let wrap = trip.start.lane == trip.journey.finish.lane
            && trip.start.position >= trip.journey.finish.position;
        self.route_planner.partial_route(
            trip.start.lane,
            trip.journey.finish.lane,
            trip.vehicle,
            trip.bias,
            wrap,
        )
    }

    pub(super) fn service_city_trip(
        &mut self,
        trip: PendingCityTrip,
        expired: bool,
        route: Option<Vec<u32>>,
    ) {
        self.city.pending_routes -= 1;
        self.city.departures[trip.departure].pending = false;
        let Journey {
            from,
            to,
            purpose,
            finish,
        } = trip.journey;
        if !expired
            && (self.trip_intensity == 0.0
                || !purpose.can_depart(&self.city.zones[from])
                || purpose.target_capacity(&self.city.zones[to]) == 0)
        {
            return;
        }
        let Some(path) = route else {
            self.route_refusals += 1;
            self.city.zones[from].no_target += 1;
            self.city.departures[trip.departure].credit =
                (self.city.departures[trip.departure].credit - 1.0).max(0.0);
            return;
        };
        let seconds = self.route_planner.path_cost(
            &self.lanes,
            &self.next_lanes,
            &self.lateral_lanes,
            &self.lane_maneuvers,
            &self.maneuvers,
            &path,
            trip.vehicle,
            0.0,
        );
        // Capacity chooses the proposal; travel time controls its probability of departure.
        if trip.acceptance_sample >= (-purpose.beta() * seconds).exp() {
            return;
        }
        if let Some(entry) = path.iter().position(|&lane| self.lane_available(lane)) {
            let lane = path[entry] as usize;
            let position = if entry == 0 { trip.start.position } else { 0.0 };
            if self.free_slots.is_empty() || !self.has_spawn_gap(lane, position) {
                return;
            }
            let slot =
                self.initialize_agent(trip.vehicle, lane, position, finish.lane as u32, true);
            self.driver_bias[slot] = trip.bias;
            self.routes[slot].extend_from_slice(&path[entry + 1..]);
            self.city.in_flight[slot] = Some(trip.journey);
            self.city.depart(trip.journey);
            self.register_agent_on_lane(slot, lane);
        } else {
            self.city.depart(trip.journey);
            self.city.finish(trip.journey, Arrival::Flow);
        }
        self.city.departures[trip.departure].credit =
            (self.city.departures[trip.departure].credit - 1.0).max(0.0);
    }

    fn city_target(&self, from: usize, purpose: Purpose, sample: f64) -> Option<(usize, Access)> {
        let target = self.city.targets.select(from, purpose, sample)?;
        self.city.zones[target]
            .access
            .map(|access| (target, access))
    }

    pub(super) fn city_reached_destination(&self, slot: usize, position: f64) -> bool {
        self.city.in_flight.get(slot).is_some_and(|trip| {
            trip.is_some_and(|trip| {
                self.lane_id[slot] as usize == trip.finish.lane
                    && self.route_step[slot] as usize + 1 == self.routes[slot].len()
                    && position >= trip.finish.position
            })
        })
    }

    pub(super) fn finish_city_trip(&mut self, slot: usize, outcome: Arrival) {
        if let Some(trip) = self.city.in_flight.get_mut(slot).and_then(Option::take) {
            self.city.finish(trip, outcome);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::growth::GrowthAsset;
    use crate::roads::{RoadHeightMode, TrafficNetwork};
    use crate::world::{ChunkWorld, FlatSource, WorldBounds};
    use world_format::TripMarker;
    use world_format::TripMarkerKind::{self, Depot, Home, Shop, Work};

    fn kind(zone: &Zone) -> TripMarkerKind {
        match zone.id {
            TripSourceId::Marker { kind, .. } => [Home, Work, Shop, Depot]
                .into_iter()
                .find(|&candidate| candidate as u8 == kind)
                .expect("marker kind"),
            TripSourceId::Building { .. } => panic!("not a marker"),
        }
    }

    fn marked_world(markers: &[(i32, i32, TripMarkerKind, u8)]) -> ChunkWorld<FlatSource> {
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: -32,
                min_z: -32,
                max_x: 31,
                max_z: 31,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap();
        world
            .restore_trip_markers(
                markers
                    .iter()
                    .map(|&(x, z, kind, size)| TripMarker { x, z, kind, size })
                    .collect(),
            )
            .unwrap();
        world
    }

    fn hour(hour: f64) -> f64 {
        hour * f64::from(traffic_constants::GAME_DAY_SECONDS) / 24.0
    }

    fn simulation(world: &ChunkWorld<FlatSource>, seed: u32) -> TrafficSimulation {
        let TrafficNetwork { graph, sites, .. } =
            world.traffic_network(u64::from(seed), false).unwrap();
        let mut sim = TrafficSimulation::new(graph, seed, 128).unwrap();
        sim.configure_city_trips(sites);
        sim
    }

    #[test]
    fn commuters_fill_jobs_in_the_morning_and_return_home_in_the_evening() {
        let mut world = marked_world(&[(-3, 1, Home, 2), (3, -1, Work, 1)]);
        world
            .build_road_path(&[(-5, 0), (5, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let run = |seed| {
            let mut sim = simulation(&world, seed);
            let home = sim.city.zones[0].access.expect("home access");
            let work = sim.city.zones[1].access.expect("work access");
            assert_eq!(sample_lane(&sim.lanes[home.lane], home.position).0.x, -25.0);
            assert_eq!(sample_lane(&sim.lanes[work.lane], work.position).0.x, 35.0);
            sim.game_time_seconds = hour(5.0);
            sim.advance(hour(3.0), [0.0; 3]).unwrap();
            let [home, work] = sim.city.zones.as_slice() else {
                panic!("expected two zones");
            };
            assert!(home.departed > 0);
            assert!(work.arrived > 0);
            assert_eq!(home.arrived, 0);
            assert_eq!(work.departed, 0);
            let morning = (home.departed, work.arrived, sim.state_hash());

            sim.advance(hour(6.0), [0.0; 3]).unwrap();
            let [home, work] = sim.city.zones.as_slice() else {
                panic!("expected two zones");
            };
            assert_eq!(work.reserved_jobs, 0);
            assert!(work.at_work > 0 && work.at_work <= work.capacity.jobs);
            assert_eq!(home.departed, u64::from(work.at_work));
            assert_eq!(work.arrived, home.departed);
            assert_eq!(home.away, work.at_work);
            let employed = work.at_work;

            sim.advance(hour(10.0), [0.0; 3]).unwrap();
            let [home, work] = sim.city.zones.as_slice() else {
                panic!("expected two zones");
            };
            assert!(home.arrived >= morning.1);
            assert_eq!(work.departed, home.arrived);
            assert_eq!(home.away + work.departed as u32, employed);
            assert_eq!(home.offscreen + work.offscreen + home.lost + work.lost, 0);
            (morning, home.arrived, sim.state_hash())
        };
        assert_eq!(run(42), run(42));
    }

    #[test]
    fn city_target_excludes_shared_access_and_updates_commute_capacity() {
        let mut world = marked_world(&[(-3, -1, Home, 4), (0, 1, Work, 4), (3, 1, Work, 4)]);
        world
            .build_road_path(&[(-5, 0), (5, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let mut sim = simulation(&world, 42);
        let purpose = Purpose::CommuteOut;
        assert_eq!(kind(&sim.city.zones[0]), Home);
        assert!(sim.city.targets.select(0, purpose, 0.0).is_some());
        sim.city.zones[1].access = sim.city.zones[0].access;
        sim.city.zones[2].capacity.jobs = 1;
        sim.city.targets = CityTargets::new(&sim.city.zones);
        let (to, finish) = sim.city_target(0, purpose, 0.0).unwrap();
        assert_eq!(to, 2);
        let trip = Journey {
            from: 0,
            to,
            purpose,
            finish,
        };
        sim.city.depart(trip);
        assert_eq!(sim.city_target(0, purpose, 0.5).map(|(to, _)| to), None);
        sim.city.finish(trip, Arrival::Lost);
        assert_eq!(sim.city_target(0, purpose, 0.5).map(|(to, _)| to), Some(2));
    }

    #[test]
    fn passenger_marker_demand_remains_off_at_midnight() {
        let mut world = marked_world(&[(-3, -1, Home, 4), (3, 1, Work, 4), (0, 1, Shop, 4)]);
        world
            .build_road_path(&[(-5, 0), (5, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let mut sim = simulation(&world, 42);
        sim.game_time_seconds = hour(0.0);
        sim.advance(hour(2.0), [0.0; 3]).unwrap();
        assert_eq!(sim.city.zones[0].departed, 0);
        assert_eq!(sim.active_count(), 0);
    }

    #[test]
    fn marker_routes_are_populated_on_load_and_arrivals_keep_capacity_balanced() {
        let mut world = marked_world(&[(-25, -1, Home, 4), (25, 1, Work, 4)]);
        world
            .build_road_path(&[(-30, 0), (30, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let TrafficNetwork { graph, sites, .. } = world.traffic_network(42, false).unwrap();
        let mut sim = TrafficSimulation::new(graph, 42, 256).unwrap();
        sim.set_active_regions([]).unwrap();
        sim.configure_city_trips(sites);
        let time = sim.game_time_seconds();
        sim.set_transit_regions([[-1, 0], [0, 0]]).unwrap();
        assert!(sim.active_count() > 0);
        assert_eq!(sim.game_time_seconds(), time);
        assert!(sim.city.zones[1].reserved_jobs > 0);
        let warmed = sim.city.zones[0].departed;
        assert_eq!(warmed, u64::from(sim.city.zones[1].reserved_jobs));
        assert!(sim.pos_on_lane.iter().enumerate().any(|(slot, &position)| {
            sim.active[slot]
                && sample_lane(&sim.lanes[sim.lane_id[slot] as usize], position)
                    .0
                    .x
                    .abs()
                    < 150.0
        }));
        let ids = sim.next_vehicle_id;
        sim.set_transit_regions([[-1, 0], [0, 0]]).unwrap();
        assert_eq!(sim.next_vehicle_id, ids);
        sim.set_trip_intensity(0.0).unwrap();
        sim.advance(100.0, [0.0; 3]).unwrap();
        assert_eq!(sim.city.zones[1].reserved_jobs, 0);
        assert_eq!(sim.city.zones[1].arrived, warmed);
        assert_eq!(sim.city.zones[1].at_work, warmed as u32);
        assert_eq!(sim.city.zones[0].away, warmed as u32);
        assert_eq!(sim.city.zones[1].lost, 0);
    }

    #[test]
    fn marker_changes_preserve_journeys_and_retire_removed_endpoints() {
        let mut world = marked_world(&[(-25, -1, Home, 4), (25, 1, Work, 4)]);
        world
            .build_road_path(&[(-30, 0), (30, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let mut sim = simulation(&world, 42);
        sim.set_active_regions([]).unwrap();
        sim.set_transit_regions([[-1, 0], [0, 0]]).unwrap();
        let warmed = sim.city.zones[1].reserved_jobs;
        assert!(warmed > 0);
        let hash = sim.state_hash();
        let frame = sim.interpolated_frame().unwrap();
        world
            .place_trip_marker(TripMarker {
                x: 0,
                z: 1,
                kind: Shop,
                size: 1,
            })
            .unwrap();
        sim.configure_city_trips(world.traffic_network(42, true).unwrap().sites);
        assert_eq!(sim.city.zones[1].reserved_jobs, warmed);
        assert!(sim
            .city
            .zones
            .iter()
            .any(|zone| kind(zone) == Shop && zone.access.is_some()));
        assert_eq!(sim.state_hash(), hash);
        assert_eq!(sim.interpolated_frame().unwrap(), frame);
        world.remove_trip_marker(0, 1).unwrap();
        world.remove_trip_marker(-25, -1).unwrap();
        sim.configure_city_trips(world.traffic_network(42, true).unwrap().sites);
        assert_eq!(sim.state_hash(), hash);
        assert_eq!(sim.interpolated_frame().unwrap(), frame);
        let work = sim
            .city
            .zones
            .iter()
            .position(|zone| kind(zone) == Work)
            .unwrap();
        assert_eq!(sim.city.zones[work].reserved_jobs, warmed);
        assert!(sim
            .city
            .departures
            .iter()
            .all(|departure| { kind(&sim.city.zones[departure.from]) != Home }));

        let graph = world.traffic_network(42, true).unwrap().graph;
        world.remove_trip_marker(25, 1).unwrap();
        let network = world.traffic_network(42, true).unwrap();
        assert_eq!(
            network.graph, graph,
            "removing the last marker must not erase the road graph"
        );
        sim.configure_city_trips(network.sites);
        assert_eq!(sim.state_hash(), hash);
        assert!(sim.city.departures.is_empty());
        let work = sim
            .city
            .zones
            .iter()
            .position(|zone| kind(zone) == Work)
            .unwrap();
        let trips = sim.next_vehicle_id;
        sim.set_trip_intensity(0.0).unwrap();
        sim.advance(100.0, [0.0; 3]).unwrap();
        assert_eq!(sim.next_vehicle_id, trips);
        assert_eq!(sim.city.zones[work].reserved_jobs, 0);
        assert_eq!(sim.city.zones[work].arrived, u64::from(warmed));
        assert_eq!(sim.city.zones[work].at_work, warmed);
        assert_eq!(sim.city.zones[work].lost, 0);
        sim.configure_city_trips(world.traffic_network(42, false).unwrap().sites);
        assert!(sim.city.zones.is_empty());
        assert!(sim.city.departures.is_empty());
    }

    #[test]
    fn intensity_scales_marker_demand_and_zero_disables_departures() {
        let mut world = marked_world(&[(-3, 1, Depot, 4), (3, -1, Shop, 4)]);
        world
            .build_road_path(&[(-5, 0), (5, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let run = |intensity| {
            let mut sim = simulation(&world, 42);
            sim.set_trip_intensity(intensity).unwrap();
            sim.set_active_regions([]).unwrap();
            sim.advance(60.0, [0.0; 3]).unwrap();
            sim.city.zones.iter().map(|zone| zone.departed).sum::<u64>()
        };
        assert_eq!(run(0.0), 0);
        assert!(run(1.0) > 0);
        assert!(run(2.0) > run(1.0));
    }

    #[test]
    fn inaccessible_markers_do_not_spawn_and_an_unseen_route_only_counts_as_flow() {
        let mut world = marked_world(&[(-3, -5, Depot, 4), (3, -3, Shop, 2), (2, 2, Home, 3)]);
        world
            .build_road_path(&[(-7, -4), (7, -4)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(
                &[(-5, 1), (5, 1)],
                "street_oneway",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        let mut sim = simulation(&world, 123);
        assert!(
            sim.city.zones[2].access.is_none(),
            "one-way dead end is not connected in both directions"
        );
        sim.set_active_regions([]).unwrap();
        sim.advance(60.0, [0.0; 3]).unwrap();
        assert_eq!(sim.active_count(), 0);
        assert_eq!(sim.city.zones[2].departed, 0);
        assert!(sim.city.zones[1].offscreen > 0);
        assert_eq!(sim.city.zones[1].offscreen, sim.city.zones[0].departed);
    }

    fn town_assets() -> Vec<GrowthAsset> {
        serde_json::from_str(
            r#"[
                {"id":"test:b/house","category":"residential/low","footprint":[2,2],
                 "tripProfile":{"residents":8}},
                {"id":"test:b/factory","category":"industrial/light","footprint":[2,2],
                 "tripProfile":{"jobs":6,"freight":1,
                                "vehicle_mix":{"car_a":0,"car_b":3,"truck":1}}},
                {"id":"test:b/mixed","category":"mixed/medium","footprint":[2,2],
                 "tripProfile":{"residents":4,"jobs":1,"visitors":5}},
                {"id":"test:b/hut","category":"residential/low","footprint":[1,1],
                 "tripProfile":{"residents":1}}
            ]"#,
        )
        .unwrap()
    }

    /// A street along `z = 0` and a catalog of a house, a factory and a mixed block.
    fn town() -> ChunkWorld<FlatSource> {
        let mut world = marked_world(&[]);
        let assets = town_assets();
        assert_eq!(
            assets[1].trip_profile.vehicle_mix(),
            Some([0.0, 0.75, 0.25, 0.0])
        );
        world.set_growth_catalog(assets);
        world
            .build_road_path(&[(-12, 0), (12, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
    }

    fn place(world: &mut ChunkWorld<FlatSource>, name: &str, x: i32, z: i32) {
        let size = if name == "hut" { (1, 1) } else { (2, 2) };
        for (dx, dz) in [(-1, -1), (-1, 2), (2, -1), (2, 2)] {
            world
                .get((x + dx).div_euclid(16), (z + dz).div_euclid(16))
                .unwrap();
        }
        world
            .place_building(&format!("test:b/{name}"), size, (x, z), 0)
            .unwrap();
    }

    fn zone_of<'a>(sim: &'a TrafficSimulation, name: &str) -> &'a Zone {
        let id = format!("test:b/{name}");
        sim.city
            .zones
            .iter()
            .find(|zone| {
                !zone.retired
                    && matches!(&zone.id, TripSourceId::Building { asset_id, .. } if *asset_id == id)
            })
            .expect("building zone")
    }

    #[test]
    fn buildings_alone_drive_commuters_to_work_and_back() {
        let mut world = town();
        place(&mut world, "house", -8, 1);
        place(&mut world, "factory", 6, -2);
        let run = || {
            let mut sim = simulation(&world, 7);
            sim.game_time_seconds = hour(5.0);
            sim.advance(hour(9.0), [0.0; 3]).unwrap();
            let employed = zone_of(&sim, "factory").at_work;
            assert!(employed > 0 && employed <= 6);
            assert_eq!(zone_of(&sim, "house").away, employed);
            sim.advance(hour(10.0), [0.0; 3]).unwrap();
            assert!(zone_of(&sim, "house").arrived > 0);
            assert!(zone_of(&sim, "factory").departed > 0);
            sim.state_hash()
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn a_mixed_building_is_a_home_and_a_shop_at_once() {
        let mut world = town();
        place(&mut world, "mixed", -2, 1);
        let sim = simulation(&world, 7);
        let zone = zone_of(&sim, "mixed");
        assert_eq!(zone.capacity.residents, 4);
        assert_eq!(zone.capacity.visitors, 5);
        assert!(sim
            .city
            .departures
            .iter()
            .any(|departure| departure.purpose == Purpose::Shopping));
    }

    #[test]
    fn buildings_without_a_road_are_reported_unlinked() {
        let mut world = town();
        place(&mut world, "house", -8, 1);
        place(&mut world, "factory", 6, 10);
        let sim = simulation(&world, 7);
        assert_eq!(sim.unlinked_buildings().collect::<Vec<_>>(), [(7.0, 11.0)]);
    }

    #[test]
    fn demolishing_the_workplace_during_a_trip_loses_no_vehicle_or_commuter() {
        let mut world = town();
        place(&mut world, "house", -8, 1);
        place(&mut world, "factory", 6, -2);
        let graph = world.traffic_network(7, false).unwrap().graph;
        let mut sim = simulation(&world, 7);
        sim.game_time_seconds = hour(7.0);
        for _ in 0..600 {
            if sim.active_count() > 0 {
                break;
            }
            sim.advance(0.1, [0.0; 3]).unwrap();
        }
        let vehicles = sim.active_count();
        assert!(vehicles > 0);
        let hash = sim.state_hash();
        world.remove_building(6, -2).unwrap();
        sim.configure_city_trips(world.current_trip_sites().unwrap());
        assert_eq!(sim.state_hash(), hash, "vehicles survive the demolition");
        assert_eq!(sim.active_count(), vehicles);
        assert_eq!(world.traffic_network(7, true).unwrap().graph, graph);
        sim.advance(hour(3.0), [0.0; 3]).unwrap();
        assert_eq!(zone_of(&sim, "house").away, 0);
    }

    #[test]
    fn a_thousand_building_changes_keep_the_road_graph() {
        let mut world = town();
        place(&mut world, "house", -8, 1);
        place(&mut world, "factory", 6, -2);
        let network = world.traffic_network(7, false).unwrap();
        let mut sim = simulation(&world, 7);
        let stops = sim.city.route_stops();
        assert!(stops.is_empty());
        for change in 0..1000 {
            let x = -5 + change / 2 % 8;
            if change % 2 == 0 {
                place(&mut world, "hut", x, 1);
            } else {
                world.remove_building(x, 1).unwrap();
            }
            sim.configure_city_trips(world.current_trip_sites().unwrap());
        }
        assert_eq!(world.traffic_network(7, true).unwrap().graph, network.graph);
        assert_eq!(sim.city.route_stops(), stops);
        assert_eq!(sim.city.zones.len(), 2);
    }

    /// `cargo test --release -p sim-core trip_demand_on_five_thousand -- --ignored --nocapture`
    #[test]
    #[ignore = "timing report, run by hand in release"]
    fn trip_demand_on_five_thousand_buildings() {
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: -256,
                min_z: -256,
                max_x: 255,
                max_z: 255,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap();
        world.set_growth_catalog(town_assets());
        let mut buildings = 0;
        for row in 0..50 {
            let z = -150 + row * 6;
            world
                .build_road_path(
                    &[(-101, z), (101, z)],
                    "street",
                    RoadHeightMode::Follow,
                    0.0,
                )
                .unwrap();
            for column in 0..100 {
                let id = if column % 4 == 0 { "factory" } else { "house" };
                place(&mut world, id, -100 + column * 2, z + 1);
                buildings += 1;
            }
        }
        for x in [-101, 101] {
            world
                .build_road_path(
                    &[(x, -150), (x, 144)],
                    "street",
                    RoadHeightMode::Follow,
                    0.0,
                )
                .unwrap();
        }
        let started = diagnostic_now_ms();
        let network = world.traffic_network(7, false).unwrap();
        println!("network: {:.0} ms", diagnostic_now_ms() - started);
        let mut sim = TrafficSimulation::new(network.graph, 7, 2000).unwrap();
        let started = diagnostic_now_ms();
        sim.configure_city_trips(network.sites);
        println!(
            "{buildings} buildings, first configure: {:.0} ms",
            diagnostic_now_ms() - started
        );
        let started = diagnostic_now_ms();
        let sites = world.current_trip_sites().unwrap();
        println!("sites refresh: {:.1} ms", diagnostic_now_ms() - started);
        let started = diagnostic_now_ms();
        sim.configure_city_trips(sites);
        println!("configure refresh: {:.1} ms", diagnostic_now_ms() - started);
        sim.game_time_seconds = hour(8.0);
        let ticks = 600;
        let mut generation = 0.0;
        let trips = sim.next_vehicle_id;
        for _ in 0..ticks {
            let mut budget = traffic_constants::TRIPS_PER_TICK;
            let started = diagnostic_now_ms();
            sim.spawn_city_trips(&mut budget);
            generation += diagnostic_now_ms() - started;
            sim.advance(0.1, [0.0; 3]).unwrap();
        }
        println!(
            "generation: {:.3} ms per tick, {} trips, {} vehicles",
            generation / f64::from(ticks),
            sim.next_vehicle_id - trips,
            sim.active_count()
        );
    }
}
