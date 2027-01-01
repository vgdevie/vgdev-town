//! City trip demand: commute, shopping and freight journeys between markers and buildings.
use std::sync::Arc;

use super::routing::TreeRouteLookup;
use super::transit::{ExternalGate, MAX_EXTERNAL_GATES};
use super::*;
use crate::constants::{grid, population, traffic::city_trips as config};
use crate::population::{CityRoads, Distribution};
use crate::roads::{allows_trip_access, TripCapacity, TripSite, TripSourceId};

#[derive(Clone, Copy, PartialEq)]
enum Purpose {
    CommuteOut,
    CommuteBack,
    Shopping,
    FreightOut,
    FreightBack,
    /// A worker from outside: from a gate to the job and back to the same gate.
    ExternalIn,
    ExternalBack,
    StudyOut,
    StudyBack,
}

impl Purpose {
    const ALL: [Self; 9] = [
        Self::CommuteOut,
        Self::CommuteBack,
        Self::Shopping,
        Self::FreightOut,
        Self::FreightBack,
        Self::ExternalIn,
        Self::ExternalBack,
        Self::StudyOut,
        Self::StudyBack,
    ];

    fn is_external(self) -> bool {
        matches!(self, Self::ExternalIn | Self::ExternalBack)
    }

    /// Capacity of a source that makes departures of this purpose possible at all.
    fn installed_units(self, capacity: &TripCapacity) -> u32 {
        match self {
            Self::StudyOut | Self::CommuteOut | Self::Shopping => capacity.residents,
            Self::StudyBack => u32::from(capacity.study.is_some()),
            Self::CommuteBack | Self::ExternalIn | Self::ExternalBack => capacity.jobs,
            Self::FreightOut => capacity.depot,
            Self::FreightBack => capacity.freight,
        }
    }

    /// Departures a day from a source.
    fn origin_units(self, zone: &Zone) -> u32 {
        match self {
            Self::StudyOut => zone.students,
            Self::StudyBack => zone.enrolled.max(zone.at_study),
            Self::CommuteOut => zone.employed_residents(),
            Self::CommuteBack => zone.taken_jobs(),
            // Jobs that residents leave to outsiders.
            Self::ExternalIn => zone.capacity.jobs - zone.taken_jobs(),
            // Residents may take a job back while an outsider is still in it.
            Self::ExternalBack => Self::ExternalIn
                .origin_units(zone)
                .max(zone.external_at_work.iter().sum()),
            _ => self.installed_units(&zone.capacity),
        }
    }

    /// Whether the worker matching, not gravity, decides these journeys.
    fn matched(self, zone: &Zone) -> bool {
        match self {
            Self::StudyOut | Self::StudyBack => true,
            Self::CommuteOut => zone.employed.is_some(),
            Self::CommuteBack => zone.occupied.is_some(),
            _ => false,
        }
    }

    fn curve(self) -> &'static [f64] {
        match self {
            Self::StudyOut | Self::CommuteOut | Self::ExternalIn => &config::COMMUTE_OUT,
            Self::StudyBack => &config::STUDY_BACK,
            Self::CommuteBack | Self::ExternalBack => &config::COMMUTE_BACK,
            Self::Shopping => &config::SHOPPING,
            Self::FreightOut | Self::FreightBack => &config::FREIGHT,
        }
    }

    fn beta(self) -> f64 {
        match self {
            Self::StudyOut
            | Self::StudyBack
            | Self::CommuteOut
            | Self::CommuteBack
            | Self::ExternalIn
            | Self::ExternalBack => config::COMMUTE_BETA,
            Self::Shopping => config::SHOPPING_BETA,
            Self::FreightOut | Self::FreightBack => config::FREIGHT_BETA,
        }
    }

    fn target_capacity(self, zone: &Zone) -> u32 {
        let capacity = &zone.capacity;
        match self {
            Self::StudyOut => zone
                .enrolled
                .saturating_sub(zone.at_study + zone.reserved_study),
            Self::StudyBack => zone.studying.saturating_sub(zone.returning_students),
            Self::CommuteOut => zone
                .taken_jobs()
                .saturating_sub(zone.at_work + zone.reserved_jobs),
            Self::CommuteBack => zone.away.saturating_sub(zone.reserved_returns),
            Self::Shopping => capacity.visitors.saturating_sub(zone.reserved_visits),
            Self::FreightOut => capacity.freight.saturating_sub(zone.freight_reserved()),
            Self::FreightBack => capacity.depot.saturating_sub(zone.freight_reserved()),
            // Outsiders are never picked by the gravity index.
            Self::ExternalIn | Self::ExternalBack => 0,
        }
    }

    fn can_depart(self, zone: &Zone) -> bool {
        match self {
            Self::StudyOut => zone.studying < zone.students,
            Self::StudyBack => zone.at_study > 0,
            Self::CommuteOut => zone.away < zone.employed_residents(),
            Self::Shopping => zone.away < zone.capacity.residents,
            Self::CommuteBack => zone.at_work > 0,
            Self::FreightOut | Self::FreightBack => true,
            // The city-wide limit is checked by the demand.
            Self::ExternalIn => zone.external_present() < self.origin_units(zone),
            Self::ExternalBack => zone.external_at_work.iter().any(|&count| count > 0),
        }
    }

    fn vehicle(self, mix: Option<[f64; 4]>, sample: f64) -> VehicleType {
        match self {
            Self::FreightOut | Self::FreightBack => VehicleType::Truck,
            Self::ExternalIn | Self::ExternalBack => {
                vehicle_from_mix(&traffic_constants::transit::EXTERNAL_VEHICLE_MIX, sample)
            }
            _ => vehicle_from_mix(&mix.unwrap_or(config::PASSENGER_VEHICLE_MIX), sample),
        }
    }
}

#[derive(Clone, Copy)]
struct Access {
    lane: usize,
    position: f64,
}

impl Access {
    fn same(self, other: Self) -> bool {
        self.lane == other.lane && self.position.to_bits() == other.position.to_bits()
    }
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
    resident_slots: u32,
    vehicle_mix: Option<[f64; 4]>,
    /// Road tile and lanes that `access` was found on.
    road: Option<((i32, i32), String)>,
    access: Option<Access>,
    /// A demolished building kept only for journeys that still refer to it.
    retired: bool,
    /// Residents with a job and taken jobs of a building, once workers are matched.
    employed: Option<u32>,
    occupied: Option<u32>,
    students: u32,
    enrolled: u32,
    studying: u32,
    at_study: u32,
    reserved_study: u32,
    returning_students: u32,
    away: u32,
    at_work: u32,
    reserved_jobs: u32,
    reserved_returns: u32,
    reserved_visits: u32,
    reserved_freight: u32,
    /// Workers from outside on the way here and at work, by their gate.
    external_incoming: u32,
    external_at_work: [u32; MAX_EXTERNAL_GATES],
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

    fn origin(&self) -> (i32, i32) {
        match self.id {
            TripSourceId::Building { x, z, .. } => (x, z),
            TripSourceId::Marker { x, z, .. } => (x, z),
        }
    }

    fn employed_residents(&self) -> u32 {
        let residents = self.capacity.residents;
        self.employed
            .map_or(residents, |count| count.min(residents))
    }

    fn taken_jobs(&self) -> u32 {
        let jobs = self.capacity.jobs;
        self.occupied.map_or(jobs, |count| count.min(jobs))
    }

    fn external_present(&self) -> u32 {
        self.external_incoming + self.external_at_work.iter().sum::<u32>()
    }

    /// Close enough to the other end to walk.
    fn walks_to(&self, other: &Self) -> bool {
        let distance =
            (self.anchor.0 - other.anchor.0).abs() + (self.anchor.1 - other.anchor.1).abs();
        self.is_building()
            && other.is_building()
            && distance < f64::from(population::WALK_MAX_TILES)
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
    /// The gate of an external worker, whose `from` and `to` are both the job.
    gate: u8,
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
            self.journey.gate,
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

/// Departures per tick of one unit of capacity at the peak of the curve.
fn tick_rate(curve: &[f64]) -> f64 {
    curve.len() as f64 * traffic_constants::SIMULATION_STEP_SECONDS
        / (curve.iter().sum::<f64>() * f64::from(traffic_constants::GAME_DAY_SECONDS))
}

#[derive(Default)]
pub(super) struct CityDemand {
    zones: Vec<Zone>,
    building_zones: std::ops::Range<usize>,
    targets: CityTargets,
    departures: Vec<Departure>,
    next_departure: usize,
    in_flight: Vec<Option<Journey>>,
    warm_regions: VecDeque<([i32; 2], usize)>,
    pending_routes: usize,
    lane_ids: Option<BTreeMap<String, usize>>,
    /// Who works where; `None` without a matched population.
    commute: Option<Arc<Distribution>>,
    /// Building zones of every cell.
    cells: BTreeMap<Cell, Vec<usize>>,
    walked: u64,
    /// Workers from outside in the city or on the way, and the most there may be.
    external_total: u32,
    external_limit: u32,
    /// Access points looked up by the last configuration.
    #[cfg(test)]
    located: usize,
}

impl CityDemand {
    pub(super) fn pending_routes(&self) -> usize {
        self.pending_routes
    }

    /// Lane availability changed, so access points have to be looked up again.
    pub(super) fn forget_lanes(&mut self) {
        self.lane_ids = None;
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

    fn can_depart(&self, purpose: Purpose, from: usize) -> bool {
        purpose.can_depart(&self.zones[from])
            && (purpose != Purpose::ExternalIn || self.external_total < self.external_limit)
    }

    fn depart(&mut self, trip: Journey) {
        self.zones[trip.from].departed += 1;
        match trip.purpose {
            Purpose::ExternalIn => {
                self.zones[trip.to].external_incoming += 1;
                self.external_total += 1;
            }
            Purpose::ExternalBack => {
                self.zones[trip.from].external_at_work[usize::from(trip.gate)] -= 1;
                self.external_total -= 1;
            }
            Purpose::CommuteOut => {
                self.zones[trip.from].away += 1;
                self.zones[trip.to].reserved_jobs += 1;
            }
            Purpose::CommuteBack => {
                self.zones[trip.from].at_work -= 1;
                self.zones[trip.to].reserved_returns += 1;
            }
            Purpose::StudyOut => {
                self.zones[trip.from].studying += 1;
                self.zones[trip.to].reserved_study += 1;
            }
            Purpose::StudyBack => {
                self.zones[trip.from].at_study -= 1;
                self.zones[trip.to].returning_students += 1;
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
            Purpose::ExternalIn => {
                destination.external_incoming -= 1;
                if reached && !demolished {
                    destination.external_at_work[usize::from(trip.gate)] += 1;
                } else {
                    self.external_total -= 1;
                }
            }
            Purpose::ExternalBack => {}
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
            Purpose::StudyOut => {
                destination.reserved_study -= 1;
                if reached && !demolished {
                    destination.at_study += 1;
                } else {
                    self.zones[trip.from].studying -= 1;
                }
            }
            Purpose::StudyBack => {
                destination.returning_students -= 1;
                destination.studying -= 1;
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
    // Release both balances independently; a demolished school cannot
    // strand students or release workers from their jobs.
    for study in [false, true] {
        let out = if study {
            Purpose::StudyOut
        } else {
            Purpose::CommuteOut
        };
        let away = |z: &Zone| if study { z.studying } else { z.away };
        let returns = |z: &Zone| {
            if study {
                z.returning_students
            } else {
                z.reserved_returns
            }
        };
        fn balance(z: &mut Zone, study: bool) -> &mut u32 {
            if study {
                &mut z.studying
            } else {
                &mut z.away
            }
        }
        fn present(z: &mut Zone, study: bool) -> &mut u32 {
            if study {
                &mut z.at_study
            } else {
                &mut z.at_work
            }
        }
        let mut outbound = vec![0_u32; zones.len()];
        for trip in in_flight.iter().flatten() {
            if trip.purpose == out {
                outbound[trip.from] += 1;
            }
        }
        let working = |zones: &[Zone], home: usize| {
            away(&zones[home]).saturating_sub(returns(&zones[home]) + outbound[home])
        };
        // Which commuter fills which job is not stored: release them in zone order.
        let (mut next_home, mut next_work) = (0, 0);
        for &index in removed {
            let mut jobs = std::mem::take(present(&mut zones[index], study));
            while jobs > 0 && next_home < zones.len() {
                let released = working(zones, next_home).min(jobs);
                *balance(&mut zones[next_home], study) -= released;
                jobs -= released;
                if jobs > 0 {
                    next_home += 1;
                }
            }
            let mut residents = working(zones, index);
            *balance(&mut zones[index], study) -= residents;
            while residents > 0 && next_work < zones.len() {
                let released = (*present(&mut zones[next_work], study)).min(residents);
                *present(&mut zones[next_work], study) -= released;
                residents -= released;
                if residents > 0 {
                    next_work += 1;
                }
            }
        }
    }
}

impl CityDemand {
    fn building_zone(&self, origin: (i32, i32)) -> Option<usize> {
        let range = self.building_zones.clone();
        self.zones[range.clone()]
            .binary_search_by_key(&origin, Zone::origin)
            .ok()
            .map(|index| range.start + index)
    }

    /// Only assigned cells participate. The level distinguishes a school and a
    /// university sharing the same destination cell.
    fn study_target(&self, from: usize, purpose: Purpose, sample: f64) -> Option<usize> {
        let routes = &self.commute.as_ref()?.study;
        let zone = &self.zones[from];
        let own = cell_of(zone.origin());
        let out = purpose == Purpose::StudyOut;
        let flows = if out {
            routes.forward.get(&own)?
        } else {
            routes.reverse.get(&(own, zone.capacity.study?))?
        };
        let places = |index: usize, level: usize| {
            let z = &self.zones[index];
            if z.access.is_some() && (!out || z.capacity.study == Some(level)) {
                purpose.target_capacity(z)
            } else {
                0
            }
        };
        let available = |cell, level| {
            self.cells
                .get(&cell)
                .into_iter()
                .flatten()
                .map(|&i| u64::from(places(i, level)))
                .sum::<u64>()
        };
        let total: f64 = flows
            .iter()
            .filter(|&&(cell, level, _)| available(cell, level) > 0)
            .map(|f| f.2)
            .sum();
        let mut rank = sample * total;
        for &(cell, level, weight) in flows {
            let free = available(cell, level);
            if free == 0 {
                continue;
            }
            if rank >= weight {
                rank -= weight;
                continue;
            }
            let mut place = (rank / weight * free as f64) as u64;
            return self.cells.get(&cell)?.iter().copied().find(|&i| {
                let n = u64::from(places(i, level));
                if place < n {
                    true
                } else {
                    place -= n;
                    false
                }
            });
        }
        None
    }

    /// Target of a matched commuter: a cell by the flows of the own cell, then a
    /// building of that cell by its free places. `None` falls back to gravity.
    fn commute_target(&self, from: usize, purpose: Purpose, sample: f64) -> Option<usize> {
        let commute = self.commute.as_deref()?;
        let outbound = purpose == Purpose::CommuteOut;
        let (own, other, flows) = if outbound {
            (&commute.home_cells, &commute.job_cells, &commute.forward)
        } else {
            (&commute.job_cells, &commute.home_cells, &commute.reverse)
        };
        let cell = cell_of(self.zones[from].origin());
        let flows = &flows[own.binary_search(&cell).ok()?];
        let total: f64 = flows.iter().map(|&(_, workers)| f64::from(workers)).sum();
        let mut rank = sample * total;
        let &(at, workers) = flows.iter().find(|&&(_, workers)| {
            let inside = rank < f64::from(workers);
            if !inside {
                rank -= f64::from(workers);
            }
            inside
        })?;
        let buildings = self.cells.get(&other[at as usize])?;
        let places = |zone: usize| {
            let zone = &self.zones[zone];
            if zone.access.is_some() {
                u64::from(purpose.target_capacity(zone))
            } else {
                0
            }
        };
        let free: u64 = buildings.iter().map(|&zone| places(zone)).sum();
        if free == 0 {
            return None;
        }
        // The part of the draw inside the chosen flow picks the building.
        let mut place = ((rank / f64::from(workers) * free as f64) as u64).min(free - 1);
        buildings.iter().copied().find(|&zone| {
            let count = places(zone);
            let inside = place < count;
            if !inside {
                place -= count;
            }
            inside
        })
    }

    fn departure(&mut self, purpose: Purpose, from: usize) -> Option<&mut Departure> {
        // Departures are grouped by purpose and ordered by zone inside a group.
        let index = self
            .departures
            .binary_search_by_key(&(purpose as usize, from), |departure| {
                (departure.purpose as usize, departure.from)
            })
            .ok()?;
        self.departures.get_mut(index)
    }

    /// New numbers of one zone: departure rates and free places follow them.
    fn refresh_zone(&mut self, zone: usize) {
        for purpose in [
            Purpose::CommuteOut,
            Purpose::CommuteBack,
            Purpose::StudyOut,
            Purpose::StudyBack,
            Purpose::Shopping,
            Purpose::ExternalIn,
            Purpose::ExternalBack,
        ] {
            let units = purpose.origin_units(&self.zones[zone]);
            if let Some(departure) = self.departure(purpose, zone) {
                departure.tick_rate = f64::from(units) * tick_rate(purpose.curve());
            }
        }
        self.targets.update(zone, &self.zones[zone]);
    }
}

impl CityRoads for &TrafficSimulation {
    fn linked(&self, origin: (i32, i32)) -> bool {
        self.home_linked(origin)
    }

    fn street(&self, origin: (i32, i32)) -> f64 {
        self.city
            .building_zone(origin)
            .and_then(|zone| self.city.zones[zone].access)
            .map_or(0.0, |access| self.lanes[access.lane].congestion_speed_ratio)
    }

    fn driving_seconds(&self, home: (i32, i32), job: (i32, i32)) -> Option<f64> {
        let zone = self.city.building_zone(job)?;
        let access = self.city.zones[zone].access?;
        self.route_planner.cell_seconds(cell_of(home), access.lane)
    }
}

impl TrafficSimulation {
    /// Size of the stored cell times.
    #[cfg(test)]
    pub(crate) fn cell_time_bytes(&self) -> usize {
        self.route_planner.cell_times.bytes()
    }

    /// Builds every queued route tree at once.
    #[cfg(test)]
    pub(crate) fn build_route_trees(&mut self) {
        self.route_planner.advance_trees(f64::INFINITY, || 0.0);
    }

    /// Whether trips can reach the building at this origin.
    pub(crate) fn home_linked(&self, origin: (i32, i32)) -> bool {
        self.city
            .building_zone(origin)
            .is_some_and(|zone| self.city.zones[zone].access.is_some())
    }

    /// Changes how many residents of one house make trips, without rebuilding demand.
    pub(crate) fn set_home_residents(&mut self, origin: (i32, i32), residents: u32) {
        let Some(zone) = self.city.building_zone(origin) else {
            return;
        };
        self.city.zones[zone].capacity.residents = residents;
        self.city.refresh_zone(zone);
    }

    /// From now on commuters follow the matched workers. A building keeps gravity
    /// until its numbers arrive; one built later sends nobody before that.
    pub(crate) fn set_commute(&mut self, distribution: Arc<Distribution>) {
        self.city.commute = Some(distribution);
    }

    /// Residents of one building with a job and its taken jobs.
    pub(crate) fn set_work_plan(&mut self, origin: (i32, i32), employed: u32, occupied: u32) {
        let Some(zone) = self.city.building_zone(origin) else {
            return;
        };
        let (students, enrolled) = self
            .city
            .commute
            .as_ref()
            .and_then(|d| d.study.counts.get(&origin))
            .copied()
            .unwrap_or_default();
        self.city.zones[zone].students = students;
        self.city.zones[zone].enrolled = enrolled;
        self.city.zones[zone].employed = Some(employed);
        self.city.zones[zone].occupied = Some(occupied);
        self.city.refresh_zone(zone);
    }

    /// Buildings without a road that trips can use: the «нет связи» flag.
    pub(crate) fn unlinked_buildings(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        self.city
            .zones
            .iter()
            .filter(|zone| zone.is_building() && !zone.retired && zone.access.is_none())
            .map(|zone| zone.anchor)
    }

    /// Replaces the demand in one step. The road graph is the same, so queued route
    /// requests, lane lookups and access points of untouched sources stay.
    pub(crate) fn configure_city_trips(&mut self, sites: Vec<TripSite>) {
        let old_stops = self.city.route_stops();
        let mut previous = std::mem::take(&mut self.city);
        // Cached until a lane closes; a new graph is a new simulation.
        let cached_lanes = previous.lane_ids.take();
        let reuse_access = cached_lanes.is_some();
        let lane_ids = cached_lanes.unwrap_or_else(|| self.city_lane_ids());
        let mut old_ids: BTreeMap<_, _> = previous
            .zones
            .iter()
            .enumerate()
            .filter(|(_, zone)| !zone.retired)
            .map(|(index, zone)| (&zone.id, index))
            .collect();
        #[cfg(test)]
        let mut located = 0;
        let commute = previous.commute.take();
        let mut matched = Vec::with_capacity(sites.len());
        // Markers come first, then buildings in coordinate order; retired zones follow.
        let first_building = sites
            .iter()
            .take_while(|site| matches!(site.id, TripSourceId::Marker { .. }))
            .count();
        let building_zones = first_building..sites.len();
        let mut zones: Vec<_> = sites
            .into_iter()
            .map(|site| {
                let old = old_ids.remove(&site.id);
                matched.push(old);
                let kept = old
                    .filter(|_| reuse_access)
                    .map(|index| &previous.zones[index])
                    .filter(|zone| zone.road == site.road);
                let access = match kept {
                    Some(zone) => zone.access,
                    None => {
                        #[cfg(test)]
                        {
                            located += 1;
                        }
                        self.site_access(&lane_ids, &site)
                    }
                };
                let plan = (commute.is_some() && matches!(site.id, TripSourceId::Building { .. }))
                    .then_some(0);
                Zone {
                    id: site.id,
                    anchor: site.anchor,
                    capacity: site.capacity,
                    resident_slots: site.resident_slots,
                    vehicle_mix: site.vehicle_mix,
                    road: site.road,
                    access,
                    retired: false,
                    employed: plan,
                    occupied: plan,
                    students: 0,
                    enrolled: 0,
                    studying: 0,
                    at_study: 0,
                    reserved_study: 0,
                    returning_students: 0,
                    away: 0,
                    at_work: 0,
                    reserved_jobs: 0,
                    reserved_returns: 0,
                    reserved_visits: 0,
                    reserved_freight: 0,
                    external_incoming: 0,
                    external_at_work: [0; MAX_EXTERNAL_GATES],
                    departed: 0,
                    arrived: 0,
                    offscreen: 0,
                    lost: 0,
                    no_target: 0,
                }
            })
            .collect();
        let mut remap = vec![None; previous.zones.len()];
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
                old.road = zone.road.take();
                old.capacity = zone.capacity;
                old.resident_slots = zone.resident_slots;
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
        let (mut external_total, mut jobs) = (0, 0_u64);
        for zone in &mut zones {
            // Nobody can collect outsiders from a building without a road.
            if zone.access.is_none() {
                zone.external_at_work = [0; MAX_EXTERNAL_GATES];
            }
            external_total += zone.external_present();
            if zone.is_building() && !zone.retired {
                jobs += u64::from(zone.capacity.jobs);
            }
        }
        let gates = !self.transit.external.is_empty();
        let zones_have_school = zones.iter().any(|z| z.capacity.study.is_some());
        let mut departures = Vec::new();
        for purpose in Purpose::ALL {
            if purpose.is_external() && !gates {
                continue;
            }
            let curve = purpose.curve();
            let tick_rate = tick_rate(curve);
            departures.extend(zones.iter().enumerate().filter_map(|(from, zone)| {
                let installed = purpose.installed_units(&zone.capacity);
                // An empty house keeps its departure, so residents moving in only change a rate.
                let empty_house = matches!(purpose, Purpose::CommuteOut | Purpose::Shopping)
                    && zone.resident_slots > 0;
                let wanted = if purpose == Purpose::StudyOut {
                    zone.is_building() && zone.resident_slots > 0 && zones_have_school
                } else if purpose.is_external() {
                    zone.is_building() && installed > 0
                } else {
                    installed > 0 || empty_house
                };
                (zone.access.is_some() && wanted).then(|| Departure {
                    from,
                    purpose,
                    credit: credits.remove(&(from, purpose as usize)).unwrap_or(0.0),
                    tick_rate: f64::from(purpose.origin_units(zone)) * tick_rate,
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
        let pending_routes =
            self.remap_city_requests(&previous.departures, &remap, &zones, &mut departures);
        let mut cells = BTreeMap::<Cell, Vec<usize>>::new();
        let mut origins = BTreeMap::new();
        for index in building_zones.clone() {
            let zone = &zones[index];
            let cell = cell_of(zone.origin());
            cells.entry(cell).or_default().push(index);
            if let Some(access) = zone.access.filter(|_| zone.resident_slots > 0) {
                origins.entry(cell).or_insert(access.lane);
            }
        }
        self.city = CityDemand {
            building_zones,
            targets: CityTargets::new(&zones),
            zones,
            next_departure: previous.next_departure % departures.len().max(1),
            departures,
            in_flight,
            warm_regions,
            pending_routes,
            lane_ids: Some(lane_ids),
            commute,
            cells,
            walked: previous.walked,
            external_total,
            external_limit: (jobs as f64 * config::EXTERNAL_JOBS_SHARE_MAX) as u32,
            #[cfg(test)]
            located,
        };
        if old_stops != self.city.route_stops() {
            self.rebuild_road_routing();
        } else {
            let destinations = self.city.route_destinations();
            self.route_planner.queue_warm_destinations(&destinations);
        }
        self.route_planner
            .set_cell_origins(origins.into_iter().collect());
    }

    /// Gates with a lane into the city streets and a lane out of them.
    pub(super) fn external_gates<'a>(
        &self,
        gates: impl Iterator<Item = (&'a [usize], &'a [usize], f64)>,
    ) -> Vec<ExternalGate> {
        let Some(street) = self.city_lane_ids().into_values().next() else {
            return Vec::new();
        };
        let mut reverse = vec![Vec::new(); self.lanes.len()];
        for lane in 0..self.lanes.len() {
            for &next in self.next_lanes[lane]
                .iter()
                .chain(&self.lateral_lanes[lane])
            {
                reverse[next as usize].push(lane as u32);
            }
        }
        let reached = |links: &dyn Fn(usize) -> Vec<u32>| {
            let mut seen = vec![false; self.lanes.len()];
            seen[street] = true;
            let mut stack = vec![street];
            while let Some(lane) = stack.pop() {
                for next in links(lane) {
                    let next = next as usize;
                    if !seen[next] && !self.lanes[next].closed {
                        seen[next] = true;
                        stack.push(next);
                    }
                }
            }
            seen
        };
        // The streets are one strongly connected component, so one lane stands for all.
        let from_city =
            reached(&|lane| [&self.next_lanes[lane][..], &self.lateral_lanes[lane][..]].concat());
        let to_city = reached(&|lane| reverse[lane].clone());
        gates
            .filter_map(|(entries, exits, attractiveness)| {
                Some(ExternalGate {
                    entry: *entries.iter().find(|&&lane| to_city[lane])?,
                    exit: *exits.iter().find(|&&lane| from_city[lane])?,
                    attractiveness,
                })
            })
            .take(MAX_EXTERNAL_GATES)
            .collect()
    }

    /// Ends of an external journey of one workplace: the gate is drawn by
    /// attractiveness on the way in and is the worker's own gate on the way back.
    fn external_ends(
        &self,
        job: usize,
        purpose: Purpose,
        sample: f64,
    ) -> Option<(u8, Access, Access)> {
        let zone = &self.city.zones[job];
        let access = zone.access?;
        let gates = &self.transit.external;
        let weight = |index: usize| {
            if purpose == Purpose::ExternalIn {
                gates[index].attractiveness
            } else {
                f64::from(zone.external_at_work[index])
            }
        };
        let total: f64 = (0..gates.len()).map(weight).sum();
        let mut rank = sample * total;
        let index = (0..gates.len()).find(|&index| {
            let inside = rank < weight(index);
            if !inside {
                rank -= weight(index);
            }
            inside
        })?;
        let gate = gates[index];
        let (start, finish) = if purpose == Purpose::ExternalIn {
            let start = Access {
                lane: gate.entry,
                position: 0.0,
            };
            (start, access)
        } else {
            let finish = Access {
                lane: gate.exit,
                position: self.lanes[gate.exit].length_meters,
            };
            (access, finish)
        };
        Some((index as u8, start, finish))
    }

    /// Drivable lanes of the main road component that trips may start on.
    fn city_lane_ids(&self) -> BTreeMap<String, usize> {
        let main_component = self.main_city_component();
        self.lanes
            .iter()
            .enumerate()
            .filter(|(index, lane)| main_component[*index] && allows_trip_access(&lane.profile))
            .map(|(index, lane)| (lane.id.clone(), index))
            .collect()
    }

    pub(crate) fn forecast_lane(&self, site: &TripSite) -> Option<usize> {
        let ids;
        let lanes = if let Some(lanes) = &self.city.lane_ids {
            lanes
        } else {
            ids = self.city_lane_ids();
            &ids
        };
        self.site_access(lanes, site).map(|a| a.lane)
    }

    pub(crate) fn forecast_seconds(&self, home: (i32, i32), lane: usize) -> Option<f64> {
        self.route_planner.cell_seconds(cell_of(home), lane)
    }

    fn site_access(&self, lane_ids: &BTreeMap<String, usize>, site: &TripSite) -> Option<Access> {
        let ((x, z), prefix) = site.road.as_ref()?;
        let tile_size = f64::from(grid::METERS_PER_TILE);
        let center = GraphPoint {
            x: (f64::from(*x) + 0.5) * tile_size,
            y: 0.0,
            z: (f64::from(*z) + 0.5) * tile_size,
        };
        let anchor_x = site.anchor.0 * tile_size;
        let anchor_z = site.anchor.1 * tile_size;
        let mut best: Option<(f64, Access)> = None;
        let from_prefix = (
            std::ops::Bound::Included(prefix.as_str()),
            std::ops::Bound::Unbounded,
        );
        for (_, &lane) in lane_ids
            .range::<str, _>(from_prefix)
            .take_while(|(id, _)| id.starts_with(prefix.as_str()))
        {
            let position = closest_distance_along_lane(&self.lanes[lane], center);
            let (point, _, _, _) = sample_lane(&self.lanes[lane], position);
            let distance = (point.x - anchor_x).hypot(point.z - anchor_z);
            if best.is_none_or(|(previous, _)| distance < previous) {
                best = Some((distance, Access { lane, position }));
            }
        }
        best.map(|(_, access)| access)
    }

    /// Moves queued city requests to the new indices, keeping their place and waiting
    /// time. Requests whose endpoint or purpose disappeared are dropped.
    fn remap_city_requests(
        &mut self,
        old_departures: &[Departure],
        remap: &[Option<usize>],
        zones: &[Zone],
        departures: &mut [Departure],
    ) -> usize {
        if self.route_requests.is_empty() {
            return 0;
        }
        let indices: BTreeMap<_, _> = departures
            .iter()
            .enumerate()
            .map(|(index, departure)| ((departure.from, departure.purpose as usize), index))
            .collect();
        let mut pending = 0;
        let mut head = true;
        let mut restart_search = false;
        self.route_requests.retain_mut(|request| {
            let is_head = std::mem::take(&mut head);
            let RouteWork::City(trip) = &mut request.work else {
                return true;
            };
            let moved = (|| {
                let old = &old_departures[trip.departure];
                let from = remap[old.from]?;
                let to = remap[trip.journey.to]?;
                let departure = *indices.get(&(from, old.purpose as usize))?;
                // The gate end of an external journey does not move.
                let start = match old.purpose {
                    Purpose::ExternalIn => zones[from].access.map(|_| trip.start)?,
                    _ => zones[from].access?,
                };
                let finish = match old.purpose {
                    Purpose::ExternalBack => zones[to].access.map(|_| trip.journey.finish)?,
                    _ => zones[to].access?,
                };
                Some((departure, from, to, start, finish))
            })();
            let Some((departure, from, to, start, finish)) = moved else {
                restart_search |= is_head;
                return false;
            };
            // A moved access point changes the search itself.
            restart_search |=
                is_head && (!start.same(trip.start) || !finish.same(trip.journey.finish));
            trip.departure = departure;
            trip.start = start;
            trip.journey.from = from;
            trip.journey.to = to;
            trip.journey.finish = finish;
            departures[departure].pending = true;
            pending += 1;
            true
        });
        if restart_search {
            self.route_planner.cancel_search();
        }
        pending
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
            // Outsiders only arrive by their daily curve, through the gates.
            if purpose.is_external() || rate == 0.0 || !purpose.can_depart(&self.city.zones[from]) {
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
            let matched = purpose.matched(&self.city.zones[from]);
            if matched && self.city.zones[from].walks_to(&self.city.zones[to]) {
                continue;
            }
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
            // Matched commuters go anyway: the matching has already weighed the time.
            let willing = if matched {
                1.0
            } else {
                (-purpose.beta() * seconds).exp()
            };
            let positions = self.warm_route_positions(
                &path,
                start.position,
                finish.position,
                rate * willing,
                &BTreeSet::from([region]),
            );
            let journey = Journey {
                from,
                to,
                purpose,
                finish,
                gate: 0,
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
        let external_open = self.city.external_total < self.city.external_limit;
        for source in &mut self.city.departures {
            let zone = &self.city.zones[source.from];
            let factor = daily_factors[source.purpose as usize];
            if factor == 0.0
                || self.trip_intensity == 0.0
                || !source.purpose.can_depart(zone)
                || (source.purpose == Purpose::ExternalIn && !external_open)
            {
                // Half a departure of head start rounds a day of commutes.
                source.credit = if source.purpose.matched(zone) || source.purpose.is_external() {
                    0.5
                } else {
                    0.0
                };
            } else {
                source.credit = (source.credit + factor * source.tick_rate * self.trip_intensity)
                    .min(f64::from(source.purpose.origin_units(zone)));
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
            if !self.city.can_depart(purpose, from) {
                continue;
            }
            let outside = if purpose.is_external() {
                let sample = self.random_unit();
                let Some(ends) = self.external_ends(from, purpose, sample) else {
                    continue;
                };
                Some(ends)
            } else {
                None
            };
            let start = match outside {
                Some((_, start, _)) => start,
                None => self.city.zones[from]
                    .access
                    .expect("configured departure has road access"),
            };
            if self.lane_available(start.lane as u32)
                && (self.free_slots.is_empty() || !self.has_spawn_gap(start.lane, start.position))
            {
                continue;
            }
            let sample = self.random_unit();
            *budget -= 1;
            let target = match outside {
                Some((_, _, finish)) => Some((from, finish)),
                None => self.city_target(from, purpose, sample),
            };
            let Some((to, finish)) = target else {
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
                gate: outside.map_or(0, |(gate, _, _)| gate),
            };
            let walking = !purpose.is_external()
                && self.city.commute.is_some()
                && self.city.zones[from].walks_to(&self.city.zones[to]);
            if walking {
                self.city.depart(journey);
                self.city.finish(journey, Arrival::Reached);
                self.city.walked += 1;
                self.city.departures[index].credit -= 1.0;
                continue;
            }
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
            gate,
        } = trip.journey;
        // An expired request still has to respect who may leave at all.
        let stale = if purpose.is_external() {
            !self.city.can_depart(purpose, from)
                || (purpose == Purpose::ExternalBack
                    && self.city.zones[from].external_at_work[usize::from(gate)] == 0)
        } else {
            !expired
                && (!purpose.can_depart(&self.city.zones[from])
                    || purpose.target_capacity(&self.city.zones[to]) == 0)
        };
        if stale || (!expired && self.trip_intensity == 0.0) {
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
        // For outsiders this weighs the drawn gate; they always drive home.
        if !purpose.matched(&self.city.zones[from])
            && purpose != Purpose::ExternalBack
            && trip.acceptance_sample >= (-purpose.beta() * seconds).exp()
        {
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
        if matches!(purpose, Purpose::StudyOut | Purpose::StudyBack) {
            let target = self.city.study_target(from, purpose, sample)?;
            return self.city.zones[target]
                .access
                .map(|access| (target, access));
        }
        let matched = purpose.matched(&self.city.zones[from]);
        let target = matched
            .then(|| self.city.commute_target(from, purpose, sample))
            .flatten()
            .or_else(|| self.city.targets.select(from, purpose, sample))?;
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
#[path = "commute_tests.rs"]
mod commute_tests;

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
            gate: 0,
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

    #[test]
    fn queued_routes_keep_their_place_and_age_across_demand_refreshes() {
        let mut world = town();
        place(&mut world, "house", -8, 1);
        place(&mut world, "factory", 6, -2);
        let mut sim = simulation(&world, 7);
        sim.game_time_seconds = hour(7.0);
        let queue_one = |sim: &mut TrafficSimulation| {
            for _ in 0..10_000 {
                let mut budget = traffic_constants::TRIPS_PER_TICK;
                sim.spawn_city_trips(&mut budget);
                if !sim.route_requests.is_empty() {
                    return;
                }
            }
            panic!("no route was requested");
        };
        queue_one(&mut sim);
        let queued = sim.route_requests[0].queued_tick;
        sim.tick += 30;
        // Sorts before the house, so every zone and departure index moves.
        place(&mut world, "hut", -11, 1);
        sim.configure_city_trips(world.current_trip_sites().unwrap());
        assert_eq!(sim.route_requests.len(), 1);
        assert_eq!(sim.route_requests[0].queued_tick, queued);
        let RouteWork::City(trip) = sim.route_requests[0].work else {
            panic!("city request");
        };
        let departure = &sim.city.departures[trip.departure];
        assert!(departure.pending);
        assert_eq!(departure.from, trip.journey.from);
        assert_eq!(sim.city.pending_routes, 1);
        assert_eq!(
            sim.city.zones[trip.journey.from].id,
            zone_of(&sim, "house").id
        );
        assert_eq!(
            sim.city.zones[trip.journey.to].id,
            zone_of(&sim, "factory").id
        );
        for _ in 0..600 {
            sim.advance(0.1, [0.0; 3]).unwrap();
        }
        assert!(zone_of(&sim, "house").departed > 0);

        let mut sim = simulation(&world, 7);
        sim.game_time_seconds = hour(7.0);
        queue_one(&mut sim);
        world.remove_building(6, -2).unwrap();
        sim.configure_city_trips(world.current_trip_sites().unwrap());
        assert!(sim.route_requests.is_empty());
        assert_eq!(sim.city.pending_routes, 0);
        assert!(sim
            .city
            .departures
            .iter()
            .all(|departure| !departure.pending));
    }

    #[test]
    fn a_demand_refresh_only_reads_what_changed() {
        let mut world = town();
        place(&mut world, "house", -8, 1);
        place(&mut world, "factory", 6, -2);
        let mut sim = simulation(&world, 7);
        assert_eq!(sim.city.located, 2);
        let decoded = world.decoded_trip_chunks();

        place(&mut world, "hut", -3, 1);
        sim.configure_city_trips(world.current_trip_sites().unwrap());
        assert_eq!(world.decoded_trip_chunks(), decoded + 1);
        assert_eq!(sim.city.located, 1);

        let matches_cold_scan = |world: &ChunkWorld<FlatSource>| {
            let cached = world.current_trip_sites().unwrap();
            *world.trip_cache.borrow_mut() = Default::default();
            assert_eq!(cached, world.current_trip_sites().unwrap());
        };
        matches_cold_scan(&world);
        world
            .build_road_path(&[(-5, 0), (-5, 8)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        matches_cold_scan(&world);
        world.undo().unwrap();
        matches_cold_scan(&world);

        // A closed lane can move access points, so all of them are looked up again.
        let lane = zone_of(&sim, "house").access.unwrap().lane;
        let id = sim.lanes[lane].id.clone();
        sim.set_lane_closed(&id, true);
        sim.configure_city_trips(world.current_trip_sites().unwrap());
        assert_eq!(sim.city.located, 3);
    }

    #[test]
    fn a_building_on_a_long_road_is_routed_through_a_tree() {
        let mut world = marked_world(&[]);
        world.set_growth_catalog(town_assets());
        for path in [
            [(-30, 0), (30, 0)],
            [(30, 0), (30, 20)],
            [(30, 20), (-30, 20)],
            [(-30, 20), (-30, 0)],
            [(0, 0), (0, 20)],
        ] {
            world
                .build_road_path(&path, "street", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        place(&mut world, "house", 1, 10);
        for x in [-22, -10, 8, 20] {
            place(&mut world, "factory", x, 21);
            place(&mut world, "factory", x, -2);
        }
        let mut sim = simulation(&world, 7);
        let start = zone_of(&sim, "house").access.unwrap().lane;
        let goals: Vec<_> = sim
            .city
            .zones
            .iter()
            .filter(|zone| zone.capacity.jobs > 0)
            .map(|zone| zone.access.unwrap().lane)
            .collect();
        let (mut long_goals, car) = (0, VehicleType::CarA);
        for goal in goals {
            if !sim.route_planner.is_long_goal(start, goal) {
                continue;
            }
            long_goals += 1;
            sim.route_planner
                .request_tree_for_trip(start, goal, car, false);
            sim.route_planner.advance_trees(f64::INFINITY, || 0.0);
            let routing::TreeRouteLookup::Ready(Some(route)) = sim
                .route_planner
                .route_from_tree(start, goal, car, 0.0, false, true, false)
            else {
                panic!("the tree does not reach {}", sim.lanes[goal].id);
            };
            // Asked afterwards, so the route above cannot come from this search.
            let oracle = sim.route_planner.a_star_cost(start, goal, car, 0.0);
            assert!(!route.is_empty());
            assert_eq!(sim.route_planner.tree_cost(start, goal, car), oracle);
        }
        assert!(long_goals > 0, "no destination on an edge leaving its cell");
    }

    /// `cargo test --release -p sim-core trip_demand_on_five_thousand -- --ignored --nocapture`
    #[test]
    #[ignore = "timing report, run by hand in release"]
    fn trip_demand_on_five_thousand_buildings() {
        // Two long avenues leave trips across hundreds of lanes; streets every
        // forty tiles give the ordinary block length.
        for cross in [&[-101, 101][..], &[-101, -61, -21, 19, 59, 101]] {
            println!("cross streets at {cross:?}");
            report_trip_demand(cross);
        }
    }

    fn report_trip_demand(cross: &[i32]) {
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
        for row in 0..52 {
            let z = -156 + row * 6;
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
                let x = -100 + column * 2;
                // The same lots stay empty in both layouts.
                if [-61, -21, 19, 59]
                    .iter()
                    .any(|&street| street == x || street == x + 1)
                {
                    continue;
                }
                place(&mut world, id, x, z + 1);
                buildings += 1;
            }
        }
        for &x in cross {
            world
                .build_road_path(
                    &[(x, -156), (x, 150)],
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
        place(&mut world, "hut", 0, -151);
        let started = diagnostic_now_ms();
        let sites = world.current_trip_sites().unwrap();
        println!(
            "one building, sites: {:.1} ms",
            diagnostic_now_ms() - started
        );
        let started = diagnostic_now_ms();
        sim.configure_city_trips(sites);
        println!(
            "one building, configure: {:.1} ms",
            diagnostic_now_ms() - started
        );
        sim.game_time_seconds = hour(8.0);
        let mut elapsed = 0.0;
        let trips = sim.next_vehicle_id;
        let mut queued = BTreeMap::<(u64, usize), u64>::new();
        let mut waits = Vec::new();
        // The first game minute holds the morning burst and the tree warm-up.
        for (minute, label) in ["first minute", "second minute"].into_iter().enumerate() {
            for _ in 0..600 {
                let started = diagnostic_now_ms();
                sim.advance(0.1, [0.0; 3]).unwrap();
                elapsed += diagnostic_now_ms() - started;
                let mut waiting = BTreeMap::new();
                for request in &sim.route_requests {
                    if let RouteWork::City(trip) = request.work {
                        waiting.insert((request.queued_tick, trip.departure), request.queued_tick);
                    }
                }
                for (key, since) in std::mem::replace(&mut queued, waiting) {
                    if !queued.contains_key(&key) {
                        waits.push(sim.tick - since);
                    }
                }
            }
            waits.sort_unstable();
            let p95 = waits
                .get(waits.len().saturating_sub(1) * 95 / 100)
                .map_or(0.0, |&ticks| {
                    ticks as f64 * traffic_constants::SIMULATION_STEP_SECONDS
                });
            let metrics = sim.route_search_metrics();
            println!(
                "{label}: {} requests waited, p95 {p95:.1} s, {} left; since the start {} searches, {} tree builds, {} hits, {} misses, {:.0} ms of search, {:.2} ms per tick, {} trips",
                waits.len(),
                sim.route_requests.len(),
                metrics.searches,
                metrics.route_tree_builds,
                metrics.cache_hits,
                metrics.cache_misses,
                metrics.search_ms,
                elapsed / f64::from(600 * (minute as i32 + 1)),
                sim.next_vehicle_id - trips
            );
            waits.clear();
        }
    }
}
