//! Residents of houses: arrivals, departures, relocation after demolition and `city.bin`.
//!
//! Residents are counts per income and education in 1/256 fixed point. A cycle walks the
//! buildings in coordinate order twice (gather totals, then apply) in portions; the result
//! does not depend on the portion size, only on the number of completed cycles.
// spec: 18#принципы, 18#заселение-и-отъезд, 18#хранение

use std::collections::BTreeMap;
use std::ops::Bound;
use std::sync::Arc;

use world_format::CHUNK_SIDE;

use crate::buildings::PlacedBuilding;
use crate::constants::{population as config, traffic};
use crate::traffic::TrafficSimulation;
use crate::world::{ChunkSource, ChunkWorld, WorldError};

mod display;
mod forecast;
mod mobility;
mod study;
pub use study::Education;
mod demand;
use crate::growth::ZoneKind;
pub use demand::Demand;
mod rating;
pub use rating::{Factor, Rating, Reason};
mod work;
pub(crate) use work::Distribution;
pub use work::{commute_minutes, BuildingWork};

const SIDE: i32 = CHUNK_SIDE as i32;
pub(crate) const INCOMES: usize = 3;
const EDUCATIONS: usize = 4;
const UNIT: u32 = config::FIXED_POINT_SCALE as u32;
const MAGIC: &[u8; 4] = b"VGCT";
const HASH_BYTES: usize = 16;
const RECORD_BYTES: usize = 8 + 4 * INCOMES * EDUCATIONS + 2 * INCOMES;
type Key = (i32, i32);
type Counts = [[u32; EDUCATIONS]; INCOMES];

/// Cycles per game day; daily shares are split between them.
fn cycles_per_day() -> u64 {
    traffic::GAME_DAY_SECONDS as u64 / config::CYCLE_SECONDS as u64
}

struct Building {
    asset_id: String,
    /// Resident capacity per income, in people.
    homes: [u32; INCOMES],
    /// Workplaces per income level, in people.
    jobs: [u32; INCOMES],
    residents: Counts,
    size: Key,
    shop_places: u32,
    school: Option<usize>,
    students: u32,
    advanced: bool,
    kind: Option<ZoneKind>,
    freight: u32,
    ratings: [Rating; INCOMES],
    /// Cycles in a row with a rating below the leaving threshold.
    low_cycles: [u16; INCOMES],
}

impl Building {
    fn total(&self, income: usize) -> u32 {
        self.residents[income].iter().sum()
    }

    fn free(&self, income: usize) -> u32 {
        (self.homes[income] * UNIT).saturating_sub(self.total(income))
    }

    /// Whole residents that make trips.
    fn occupants(&self) -> u32 {
        let units: u32 = (0..INCOMES).map(|income| self.total(income)).sum();
        (units + UNIT / 2) / UNIT
    }

    fn is_house(&self) -> bool {
        self.homes.iter().any(|&capacity| capacity > 0)
    }
}

/// Whole people, rounded, for the interface.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CitySummary {
    pub(crate) display: display::CityDisplay,
    pub demand: Demand,
    pub population: u64,
    pub average_rating: u8,
    pub free_housing: [u64; INCOMES],
}

#[derive(Clone, Copy, Default)]
struct Totals {
    educated: u64,
    moving: [u64; INCOMES],
    shops: u64,
    offices: u64,
    industry: u64,
    freight: u64,
    logistics: u64,
    occupied: [u64; INCOMES],
    unemployed: u64,
    residents: [u64; INCOMES],
    jobs: [u64; INCOMES],
    rating_sum: f64,
    weighted: [u64; INCOMES],
    /// Eligible free housing of linked houses.
    free: [u64; INCOMES],
}

#[derive(Clone, Copy, Default)]
struct Apply {
    display: display::CityDisplay,
    demand: Demand,
    free: [u64; INCOMES],
    arrivals: [u64; INCOMES],
    carry: [u128; INCOMES],
    rating_sum: f64,
    /// Units handed out so far, so that education shares stay exact.
    given: [u64; INCOMES],
    after: [u64; INCOMES + INCOMES],
}

enum Phase {
    Idle,
    Renew(Option<Key>, Box<mobility::Day>),
    Move(Box<mobility::Day>),
    Gather(Option<Key>, Totals),
    Apply(Option<Key>, Apply),
    Work(Box<work::Matching>),
}

/// What the matching of residents and jobs has to know about the roads. A plain
/// `linked` closure answers only the first question; times are then estimated.
pub(crate) trait CityRoads {
    /// Whether trips can reach the building at this origin.
    fn linked(&self, origin: Key) -> bool;

    fn street(&self, origin: Key) -> f64 {
        f64::from(self.linked(origin) as u8)
    }

    /// Driving time between two buildings, when a route tree knows it.
    fn driving_seconds(&self, _home: Key, _job: Key) -> Option<f64> {
        None
    }
}

impl<F: Fn(Key) -> bool> CityRoads for F {
    fn linked(&self, origin: Key) -> bool {
        self(origin)
    }
}

pub(crate) struct Population {
    buildings: BTreeMap<Key, Building>,
    chunks: BTreeMap<Key, Vec<Key>>,
    /// Residents of demolished houses looking for free housing.
    pool: Counts,
    pool_cursor: Option<Key>,
    phase: Phase,
    cycle: u64,
    due: u32,
    accumulator: f64,
    revision: Option<u64>,
    /// Homes whose number of residents changed since the last `take_changed`.
    changed: Vec<(Key, u32)>,
    summary: CitySummary,
    /// Who works where, as of the last finished matching.
    work: BTreeMap<Key, BuildingWork>,
    work_changed: Vec<(Key, u32, u32)>,
    distribution: Option<Arc<Distribution>>,
    /// The distribution was not handed to trip demand yet.
    published: bool,
    /// Match again without waiting for a cycle.
    rematch: bool,
    moving: [u64; INCOMES],
    levels: [bool; 3],
    registry: rating::Registry,
    decorations: rating::Decorations,
}

impl Default for Population {
    fn default() -> Self {
        Self {
            buildings: BTreeMap::new(),
            chunks: BTreeMap::new(),
            pool: Counts::default(),
            pool_cursor: None,
            phase: Phase::Idle,
            cycle: 0,
            due: 0,
            accumulator: 0.0,
            revision: None,
            changed: Vec::new(),
            summary: CitySummary::default(),
            work: BTreeMap::new(),
            work_changed: Vec::new(),
            distribution: None,
            published: false,
            rematch: true,
            moving: [0; INCOMES],
            levels: [false; 3],
            registry: rating::Registry::default(),
            decorations: rating::Decorations::default(),
        }
    }
}

/// Splits `units` by the arrival education shares of the income; `given` keeps them exact.
fn settle(residents: &mut [u32; EDUCATIONS], income: usize, units: u32, given: &mut u64) {
    let shares = &config::ARRIVAL_EDUCATION_PERCENT[income * EDUCATIONS..][..EDUCATIONS];
    let (before, after) = (*given, *given + u64::from(units));
    let mut start = 0;
    for (count, &share) in residents.iter_mut().zip(shares) {
        let share = share as u64;
        // Units are numbered; each block of a hundred is divided by the percentages.
        let below = |n: u64| n / 100 * share + (n % 100).saturating_sub(start).min(share);
        *count += (below(after) - below(before)) as u32;
        start += share;
    }
    *given = after;
}

/// Moves up to `units` residents out, the lowest education first.
fn take(from: &mut [u32; EDUCATIONS], to: Option<&mut [u32; EDUCATIONS]>, mut units: u32) {
    let mut moved = [0; EDUCATIONS];
    for (count, moved) in from.iter_mut().zip(&mut moved) {
        *moved = (*count).min(units);
        *count -= *moved;
        units -= *moved;
    }
    if let Some(to) = to {
        for (count, moved) in to.iter_mut().zip(moved) {
            *count += moved;
        }
    }
}

/// Buildings after `cursor` in coordinate order, at most `limit` of them.
fn portion(
    buildings: &mut BTreeMap<Key, Building>,
    cursor: Option<Key>,
    limit: usize,
) -> impl Iterator<Item = (&Key, &mut Building)> {
    let start = cursor.map_or(Bound::Unbounded, Bound::Excluded);
    buildings.range_mut((start, Bound::Unbounded)).take(limit)
}

impl Population {
    pub(crate) fn growth_site(&self, at: Key) -> crate::growth_plan::Site {
        let Some(b) = self.buildings.get(&at) else {
            return Default::default();
        };
        crate::growth_plan::Site {
            ratings: b.is_house().then_some(b.ratings.map(|r| r.shown)),
            occupied: self
                .work
                .get(&at)
                .map_or(0, |work| work.occupied.iter().sum()),
            jobs: b.jobs.iter().sum(),
            residents: std::array::from_fn(|i| u64::from(b.total(i))),
        }
    }

    pub(crate) fn can_move(&self, change: &crate::growth_plan::Replacement) -> bool {
        (0..INCOMES).all(|i| {
            let units = change
                .from
                .iter()
                .filter_map(|key| self.buildings.get(key))
                .map(|b| u64::from(b.total(i)))
                .sum::<u64>();
            units <= u64::from(change.capacity[i]) * u64::from(UNIT)
        })
    }

    pub(crate) fn summary(&self) -> CitySummary {
        self.summary
    }

    pub(crate) fn occupants(&self, origin: Key, asset_id: &str) -> u32 {
        self.buildings
            .get(&origin)
            .filter(|building| building.asset_id == asset_id)
            .map_or(0, Building::occupants)
    }

    pub(crate) fn take_changed(&mut self) -> Vec<(Key, u32)> {
        std::mem::take(&mut self.changed)
    }

    pub(crate) fn work_at(&self, origin: Key) -> Option<BuildingWork> {
        self.work
            .get(&origin)
            .filter(|_| self.buildings.contains_key(&origin))
            .copied()
    }

    /// Up to `limit` of `(origin, employed, occupied)` of buildings whose numbers
    /// changed, oldest first, and whether more are waiting.
    pub(crate) fn take_work_changes(&mut self, limit: usize) -> (Vec<(Key, u32, u32)>, bool) {
        let count = limit.min(self.work_changed.len());
        let taken = self.work_changed.drain(..count).collect();
        (taken, !self.work_changed.is_empty())
    }

    /// Numbers of every building, for a new trip demand.
    pub(crate) fn work_plans(&self) -> impl Iterator<Item = (Key, u32, u32)> + '_ {
        self.work
            .iter()
            .map(|(&key, work)| (key, work.employed, work.occupied.iter().sum()))
    }

    pub(crate) fn distribution(&self) -> Option<Arc<Distribution>> {
        self.distribution.clone()
    }

    /// The distribution of a matching that finished since the last call.
    pub(crate) fn take_distribution(&mut self) -> Option<Arc<Distribution>> {
        std::mem::take(&mut self.published)
            .then(|| self.distribution.clone())
            .flatten()
    }

    /// The roads changed: match again before the next cycle.
    pub(crate) fn request_rematch(&mut self) {
        self.rematch = true;
    }

    pub(crate) fn advance(&mut self, seconds: f64) {
        if !seconds.is_finite() || seconds <= 0.0 {
            return;
        }
        let cycle = f64::from(config::CYCLE_SECONDS);
        self.accumulator += seconds;
        while self.accumulator >= cycle - 1e-9 {
            self.accumulator -= cycle;
            // A slow device skips cycles instead of piling them up.
            self.due = (self.due + 1).min(config::MAX_PENDING_CYCLES as u32);
        }
    }

    /// Replaces the buildings of one chunk; residents of the vanished ones join the pool.
    fn update_chunk(
        &mut self,
        chunk: Key,
        placed: &[(PlacedBuilding, &crate::growth::GrowthAsset)],
    ) {
        let mut keys = Vec::with_capacity(placed.len());
        let mut old = self.chunks.remove(&chunk).unwrap_or_default();
        old.sort_unstable();
        let mut decorations = Vec::new();
        for (building, asset) in placed {
            let size = asset.oriented(building.rotation);
            if let Some(effect) = asset.decor {
                decorations.push((building.origin, size, effect));
            }
            let (homes, jobs) = (asset.homes(), asset.workplaces());
            if homes == [0; INCOMES]
                && jobs == [0; INCOMES]
                && asset.students == 0
                && asset.shop_places() == 0
                && asset.trip_profile.freight == 0
            {
                continue;
            }
            let key = building.origin;
            keys.push(key);
            let kept = self.buildings.get(&key).is_some_and(|known| {
                known.asset_id == building.asset_id && known.homes == homes && known.jobs == jobs
            });
            if !kept {
                self.demolish(key);
                self.buildings.insert(
                    key,
                    Building {
                        asset_id: building.asset_id.clone(),
                        homes,
                        jobs,
                        size,
                        shop_places: asset.shop_places(),
                        school: asset
                            .study_level()
                            .filter(|&i| self.levels[i] && asset.students > 0),
                        students: asset.students,
                        advanced: matches!(
                            asset.category.as_str(),
                            "industrial/heavy"
                                | "office/low"
                                | "civic/hospital"
                                | "civic/health/hospital"
                                | "civic/healthcare/hospital"
                                | "civic/education/school"
                        ),
                        kind: asset.category_zone().map(|(kind, _)| kind),
                        freight: asset.trip_profile.freight,
                        ratings: [Rating::default(); INCOMES],
                        residents: Counts::default(),
                        low_cycles: [0; INCOMES],
                    },
                );
            }
        }
        self.decorations.replace(chunk, decorations);
        keys.sort_unstable();
        for key in old {
            if keys.binary_search(&key).is_err() {
                self.demolish(key);
            }
        }
        if !keys.is_empty() {
            self.chunks.insert(chunk, keys);
        }
    }

    fn demolish(&mut self, key: Key) {
        let Some(building) = self.buildings.remove(&key) else {
            return;
        };
        self.work.remove(&key);
        for (pool, residents) in self.pool.iter_mut().zip(building.residents) {
            for (pool, count) in pool.iter_mut().zip(residents) {
                if count > 0 {
                    *pool += count;
                    self.pool_cursor = None;
                }
            }
        }
    }

    fn pool_is_empty(&self) -> bool {
        self.pool.iter().flatten().all(|&count| count == 0)
    }

    pub(crate) fn has_work(&self) -> bool {
        !self.pool_is_empty() || self.due > 0 || self.rematch || !matches!(self.phase, Phase::Idle)
    }

    /// Processes up to `limit` buildings or one home cell; a portion is applied as a whole.
    pub(crate) fn step(&mut self, limit: usize, roads: impl CityRoads) {
        if !self.pool_is_empty() {
            self.relocate(limit, |origin| roads.linked(origin));
            return;
        }
        match std::mem::replace(&mut self.phase, Phase::Idle) {
            Phase::Idle => {
                if self.due > 0 {
                    self.due -= 1;
                    self.phase = if self.levels.contains(&true)
                        && (self.cycle + 1) % cycles_per_day() == 0
                    {
                        Phase::Renew(None, Box::default())
                    } else {
                        Phase::Gather(None, Totals::default())
                    };
                } else if std::mem::take(&mut self.rematch) {
                    self.phase = Phase::Work(Box::new(work::Matching::new(false, self.levels)));
                }
            }
            Phase::Renew(mut cursor, mut day) => {
                let mut visited = 0;
                for (&key, b) in portion(&mut self.buildings, cursor, limit) {
                    let linked = roads.linked(key);
                    let work = self.work.get(&key).copied().unwrap_or_default();
                    day.gather(key, b, work, linked, self.levels);
                    cursor = Some(key);
                    visited += 1;
                }
                self.phase = if visited < limit {
                    Phase::Move(day)
                } else {
                    Phase::Renew(cursor, day)
                };
            }
            Phase::Move(mut day) => {
                if day.apply(&mut self.buildings, &mut self.changed, limit) {
                    self.moving = day.missing;
                    self.phase = Phase::Gather(None, Totals::default());
                } else {
                    self.phase = Phase::Move(day);
                }
            }
            Phase::Gather(mut cursor, mut totals) => {
                totals.moving = self.moving;
                let mut visited = 0;
                for (&key, building) in portion(&mut self.buildings, cursor, limit) {
                    let jobs = building.jobs.iter().copied().map(u64::from).sum::<u64>();
                    totals.shops += u64::from(building.shop_places);
                    match building.kind {
                        Some(ZoneKind::Office) => totals.offices += jobs,
                        Some(ZoneKind::Industrial) => totals.industry += jobs,
                        Some(ZoneKind::Logistics) => {
                            totals.logistics += u64::from(building.freight)
                        }
                        _ => {}
                    }
                    if matches!(
                        building.kind,
                        Some(ZoneKind::Industrial | ZoneKind::Commercial | ZoneKind::Mixed)
                    ) {
                        totals.freight += u64::from(building.freight);
                    }
                    if let Some(work) = self.work.get(&key) {
                        totals.unemployed += u64::from(work.workers.saturating_sub(work.employed));
                        for (total, occupied) in totals.occupied.iter_mut().zip(work.occupied) {
                            *total += u64::from(occupied);
                        }
                    }
                    let linked = building.is_house() && roads.linked(key);
                    if building.is_house() {
                        let work = self
                            .work
                            .get(&key)
                            .filter(|_| linked)
                            .copied()
                            .unwrap_or_default();
                        self.registry.update(
                            &mut building.ratings,
                            &work,
                            roads.street(key),
                            self.decorations.bonus(key, building.size),
                        );
                    }
                    for income in 0..INCOMES {
                        totals.educated += building.residents[income][2..]
                            .iter()
                            .copied()
                            .map(u64::from)
                            .sum::<u64>();
                        totals.residents[income] += u64::from(building.total(income));
                        totals.jobs[income] += u64::from(building.jobs[income]);
                        let rating = building.ratings[income];
                        totals.rating_sum += rating.shown * f64::from(building.total(income));
                        if linked && rating.allows(income) {
                            let free = u64::from(building.free(income));
                            totals.free[income] += free;
                            totals.weighted[income] += free * rating.weight();
                        }
                    }
                    cursor = Some(key);
                    visited += 1;
                }
                self.phase = if visited < limit {
                    let mut apply = self.plan(&totals);
                    apply.demand = self.summary.demand;
                    apply.demand.update(
                        &totals,
                        average_rating(totals.rating_sum, totals.residents.iter().sum()),
                        self.cycle == 0,
                    );
                    Phase::Apply(None, apply)
                } else {
                    Phase::Gather(cursor, totals)
                };
            }
            Phase::Apply(cursor, apply) => {
                self.apply(cursor, apply, limit, |origin| roads.linked(origin))
            }
            Phase::Work(mut matching) => {
                let mut target = work::Target {
                    buildings: &self.buildings,
                    work: &mut self.work,
                    changed: &mut self.work_changed,
                    distribution: &mut self.distribution,
                };
                if matching.step(&mut target, limit, &roads) {
                    self.summary.display.enrolled = matching.display.enrolled;
                    self.summary.display.waiting = matching.display.waiting;
                    self.summary.display.shortage = matching.display.shortage;
                    self.published = true;
                } else {
                    self.phase = Phase::Work(matching);
                }
            }
        }
    }

    /// Arrivals of this cycle per income, decided on the totals of the whole city.
    fn plan(&self, totals: &Totals) -> Apply {
        let unit = f64::from(UNIT);
        let cycles = cycles_per_day() as f64;
        let population: u64 = totals.residents.iter().sum();
        let starter =
            (config::STARTER_POPULATION as u64 * u64::from(UNIT)).saturating_sub(population) as f64;
        let open: u64 = totals.free.iter().sum();
        let average = average_rating(totals.rating_sum, population);
        let mut apply = Apply {
            free: totals.weighted,
            ..Apply::default()
        };
        for income in 0..INCOMES {
            let free = totals.free[income];
            if free == 0 {
                continue;
            }
            let jobs = (totals.jobs[income] as f64 * unit
                - totals.residents[income] as f64 * config::WORKFORCE_SHARE)
                .max(0.0);
            let for_work =
                jobs * f64::from(config::ARRIVALS_PER_FREE_JOB_PER_DAY) * f64::from(average)
                    / 100.0;
            let starter = starter * free as f64 / open as f64;
            let housing = free as f64 * config::ARRIVAL_SHARE_PER_DAY;
            let per_day = for_work.max(starter).min(housing);
            // Rounded up, so that a small city keeps receiving people.
            apply.arrivals[income] = ((per_day / cycles).ceil() as u64).min(free);
            // A different house receives the odd units in every cycle.
            apply.carry[income] = u128::from(
                mix(self.cycle * INCOMES as u64 + income as u64) % totals.weighted[income],
            );
            apply.given[income] = mix(self.cycle ^ income as u64) % 100;
        }
        apply
    }

    fn apply(
        &mut self,
        mut cursor: Option<Key>,
        mut apply: Apply,
        limit: usize,
        linked: impl Fn(Key) -> bool,
    ) {
        let patience = (config::LEAVE_AFTER_DAYS as u64 * cycles_per_day()) as u16;
        let leaving = (cycles_per_day() as f64 / config::LEAVE_SHARE_PER_DAY) as u32;
        let mut visited = 0;
        for (&key, building) in portion(&mut self.buildings, cursor, limit) {
            cursor = Some(key);
            visited += 1;
            if !building.is_house() {
                continue;
            }
            let before = building.occupants();
            let linked = linked(key);
            for income in 0..INCOMES {
                let rating = building.ratings[income];
                let free = building.free(income);
                if rating.shown < f64::from(config::LEAVE_RATING) {
                    building.low_cycles[income] = building.low_cycles[income].saturating_add(1);
                } else {
                    building.low_cycles[income] = 0;
                }
                if building.low_cycles[income] > patience {
                    let units = building.total(income).div_ceil(leaving);
                    take(&mut building.residents[income], None, units);
                }
                let total = u128::from(apply.free[income]);
                if linked && rating.allows(income) && total > 0 {
                    apply.carry[income] += u128::from(free)
                        * u128::from(rating.weight())
                        * u128::from(apply.arrivals[income]);
                    let units = (apply.carry[income] / total).min(u128::from(free)) as u32;
                    apply.carry[income] %= total;
                    settle(
                        &mut building.residents[income],
                        income,
                        units,
                        &mut apply.given[income],
                    );
                }
                apply.rating_sum += rating.shown * f64::from(building.total(income));
                apply.after[income] += u64::from(building.total(income));
                apply.after[INCOMES + income] += u64::from(building.free(income));
            }
            apply.display.people(building);
            if building.occupants() != before {
                self.changed.push((key, building.occupants()));
            }
        }
        if visited < limit {
            self.cycle += 1;
            let residents: u64 = apply.after[..INCOMES].iter().sum();
            self.summary = CitySummary {
                display: display::CityDisplay {
                    education: apply.display.education,
                    income: apply.display.income,
                    ..self.summary.display
                },
                demand: apply.demand,
                population: rounded(residents),
                average_rating: average_rating(apply.rating_sum, residents),
                free_housing: std::array::from_fn(|income| rounded(apply.after[INCOMES + income])),
            };
            self.rematch = false;
            self.phase = Phase::Work(Box::new(work::Matching::new(true, self.levels)));
        } else {
            self.phase = Phase::Apply(cursor, apply);
        }
    }

    /// Moves residents of demolished houses into free housing of their income; the rest leave.
    fn relocate(&mut self, limit: usize, linked: impl Fn(Key) -> bool) {
        let mut cursor = self.pool_cursor;
        let mut visited = 0;
        for (&key, building) in portion(&mut self.buildings, cursor, limit) {
            cursor = Some(key);
            visited += 1;
            if !building.is_house() || !linked(key) {
                continue;
            }
            let before = building.occupants();
            for income in 0..INCOMES {
                let units = building.free(income);
                take(
                    &mut self.pool[income],
                    Some(&mut building.residents[income]),
                    units,
                );
            }
            if building.occupants() != before {
                self.changed.push((key, building.occupants()));
            }
        }
        self.pool_cursor = cursor;
        if visited < limit {
            self.pool = Counts::default();
            self.pool_cursor = None;
            self.refresh_summary();
        }
    }

    fn refresh_summary(&mut self) {
        let mut residents = 0;
        let mut rating_sum = 0.0;
        let mut free = [0_u64; INCOMES];
        let mut display = display::CityDisplay::default();
        for (key, building) in &self.buildings {
            display.people(building);
            display.jobs(building, self.work.get(key), self.levels);
            for (income, free) in free.iter_mut().enumerate() {
                rating_sum += building.ratings[income].shown * f64::from(building.total(income));
                residents += u64::from(building.total(income));
                *free += u64::from(building.free(income));
            }
        }
        self.summary = CitySummary {
            display,
            demand: self.summary.demand,
            population: rounded(residents),
            average_rating: average_rating(rating_sum, residents),
            free_housing: free.map(rounded),
        };
    }

    /// Fills houses of a city saved without population data.
    fn occupy_legacy(&mut self) {
        let mut given = [0; INCOMES];
        for building in self.buildings.values_mut() {
            for (income, given) in given.iter_mut().enumerate() {
                let units = (f64::from(building.homes[income] * UNIT) * config::LEGACY_OCCUPANCY)
                    .floor() as u32;
                settle(&mut building.residents[income], income, units, given);
            }
        }
    }

    fn save(&self, catalog_hash: &str) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(MAGIC);
        bytes.extend_from_slice(&(config::SAVE_VERSION as u32).to_le_bytes());
        let mut hash = [0; HASH_BYTES];
        let length = catalog_hash.len().min(HASH_BYTES);
        hash[..length].copy_from_slice(&catalog_hash.as_bytes()[..length]);
        bytes.extend_from_slice(&hash);
        bytes.extend_from_slice(&self.cycle.to_le_bytes());
        for count in self.pool.iter().flatten() {
            bytes.extend_from_slice(&count.to_le_bytes());
        }
        let records: Vec<_> = self
            .buildings
            .iter()
            .filter(|(_, building)| building.occupants_units() > 0 || building.low_cycles != [0; 3])
            .collect();
        bytes.extend_from_slice(&(records.len() as u32).to_le_bytes());
        for (&(x, z), building) in records {
            bytes.extend_from_slice(&x.to_le_bytes());
            bytes.extend_from_slice(&z.to_le_bytes());
            for count in building.residents.iter().flatten() {
                bytes.extend_from_slice(&count.to_le_bytes());
            }
            for cycles in building.low_cycles {
                bytes.extend_from_slice(&cycles.to_le_bytes());
            }
        }
        let demand = self.summary.demand;
        let size = std::mem::size_of_val(&demand.values) + demand.active.len();
        bytes.extend_from_slice(&(size as u32).to_le_bytes());
        for value in demand.values {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes.extend(demand.active.map(u8::from));
        let checksum = checksum(&bytes);
        bytes.extend_from_slice(&checksum.to_le_bytes());
        bytes
    }

    /// Applies a saved file to the current buildings; `false` leaves them untouched.
    fn load(&mut self, bytes: &[u8]) -> bool {
        let Some(saved) = Saved::parse(bytes) else {
            return false;
        };
        self.cycle = saved.cycle;
        self.summary.demand = saved.demand;
        self.pool = saved.pool;
        for record in saved.records.chunks_exact(RECORD_BYTES) {
            let mut reader = Reader(record);
            let key = (reader.i32(), reader.i32());
            let residents = reader.counts();
            let low_cycles = std::array::from_fn(|_| u16::from_le_bytes(reader.array()));
            // Buildings that no longer exist are skipped.
            let Some(building) = self.buildings.get_mut(&key) else {
                continue;
            };
            building.residents = residents;
            building.low_cycles = low_cycles;
            for income in 0..INCOMES {
                let limit = building.homes[income] * UNIT;
                let total = building.residents[income]
                    .iter()
                    .fold(0_u32, |sum, &count| sum.saturating_add(count));
                if total > limit {
                    take(&mut building.residents[income], None, total - limit);
                }
            }
        }
        true
    }
}

impl Building {
    fn occupants_units(&self) -> u32 {
        (0..INCOMES).map(|income| self.total(income)).sum()
    }
}

struct Saved<'a> {
    demand: Demand,
    cycle: u64,
    pool: Counts,
    records: &'a [u8],
}

impl<'a> Saved<'a> {
    fn parse(bytes: &'a [u8]) -> Option<Self> {
        const HEADER: usize = 4 + 4 + HASH_BYTES + 8 + 4 * INCOMES * EDUCATIONS + 4;
        let body = bytes.len().checked_sub(8)?;
        if body < HEADER + 4 || checksum(&bytes[..body]).to_le_bytes() != bytes[body..] {
            return None;
        }
        let mut reader = Reader(&bytes[..body]);
        if &reader.array::<4>() != MAGIC
            || u32::from_le_bytes(reader.array()) != config::SAVE_VERSION as u32
        {
            return None;
        }
        reader.array::<HASH_BYTES>();
        let cycle = u64::from_le_bytes(reader.array());
        let pool = reader.counts();
        let length = (u32::from_le_bytes(reader.array()) as usize).checked_mul(RECORD_BYTES)?;
        let records = reader.0.get(..length)?;
        let mut rest = Reader(&reader.0[length..]);
        if rest.0.len() < 4 || rest.0.len() - 4 != u32::from_le_bytes(rest.array()) as usize {
            return None;
        }
        let mut demand = Demand::default();
        if !rest.0.is_empty() {
            if rest.0.len() != std::mem::size_of_val(&demand.values) + demand.active.len() {
                return None;
            }
            for value in &mut demand.values {
                *value = f64::from_le_bytes(rest.array());
                if !(-100.0..=100.0).contains(value) {
                    return None;
                }
            }
            for active in &mut demand.active {
                *active = match rest.array() {
                    [1] => true,
                    [0] => false,
                    _ => return None,
                };
            }
        }
        Some(Self {
            demand,
            cycle,
            pool,
            records,
        })
    }
}

/// Little-endian reader over a slice whose length was checked by the caller.
struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn array<const N: usize>(&mut self) -> [u8; N] {
        let (head, tail) = self.0.split_at(N);
        self.0 = tail;
        head.try_into().expect("split at the array length")
    }

    fn i32(&mut self) -> i32 {
        i32::from_le_bytes(self.array())
    }

    fn counts(&mut self) -> Counts {
        std::array::from_fn(|_| std::array::from_fn(|_| u32::from_le_bytes(self.array())))
    }
}

fn checksum(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3)
    })
}

/// SplitMix64 finaliser.
fn mix(value: u64) -> u64 {
    let mut value = value.wrapping_add(0x9e37_79b9_7f4a_7c15);
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    value ^ (value >> 31)
}

fn average_rating(sum: f64, residents: u64) -> u8 {
    if residents == 0 {
        config::NEUTRAL_RATING as u8
    } else {
        (sum / residents as f64).round() as u8
    }
}

fn rounded(units: u64) -> u64 {
    (units + u64::from(UNIT / 2)) / u64::from(UNIT)
}

impl<S: ChunkSource> ChunkWorld<S> {
    /// Starts counting residents of the buildings that stand now. `saved` is `city.bin`;
    /// without it houses are filled as in an older save. Returns `false` when the file is
    /// unknown or damaged and the older-save rule was applied instead.
    pub fn enable_population(&mut self, saved: Option<&[u8]>) -> Result<bool, WorldError> {
        self.population = Some(Box::default());
        self.sync_population()?;
        let population = self.population.as_mut().expect("created above");
        let loaded = saved.is_some_and(|bytes| population.load(bytes));
        if !loaded {
            population.occupy_legacy();
        }
        population.refresh_summary();
        if population.cycle == 0 {
            population.summary.demand.update(
                &Totals::default(),
                config::NEUTRAL_RATING as u8,
                true,
            );
        }
        population.changed.clear();
        population.rematch = true;
        Ok(loaded || saved.is_none())
    }

    /// `city.bin` of the current state; `None` when population is not simulated.
    pub fn export_population(&mut self) -> Result<Option<Vec<u8>>, WorldError> {
        self.sync_population()?;
        let hash = self.growth_catalog_hash();
        Ok(self
            .population
            .as_ref()
            .map(|population| population.save(&hash)))
    }

    pub fn advance_population(&mut self, seconds: f64) {
        if let Some(population) = &mut self.population {
            population.advance(seconds);
        }
    }

    pub fn city_summary(&self) -> Option<CitySummary> {
        self.population.as_ref().map(|value| value.summary())
    }

    pub fn building_ratings(&self, origin: Key) -> Option<[Rating; INCOMES]> {
        let building = self.population.as_ref()?.buildings.get(&origin)?;
        building.is_house().then_some(building.ratings)
    }

    /// Work of the residents and jobs of the building at this origin.
    pub fn building_work(&self, origin: (i32, i32)) -> Option<BuildingWork> {
        self.population.as_ref()?.work_at(origin)
    }

    /// One bounded unit: either takes over building changes or processes one portion.
    /// Returns `true` while more work is pending.
    pub(crate) fn population_work(&mut self, roads: impl CityRoads) -> Result<bool, WorldError> {
        let revision = self.revision;
        let Some(population) = &self.population else {
            return Ok(false);
        };
        if population.revision != Some(revision) {
            self.sync_population()?;
            return Ok(self
                .population
                .as_ref()
                .is_some_and(|value| value.has_work()));
        }
        let population = self.population.as_mut().expect("checked above");
        if !population.has_work() {
            return Ok(false);
        }
        population.step(config::PORTION_BUILDINGS as usize, roads);
        Ok(population.has_work())
    }

    #[cfg(test)]
    pub(crate) fn take_population_changes(&mut self) -> Vec<((i32, i32), u32)> {
        self.population
            .as_mut()
            .map(|value| value.take_changed())
            .unwrap_or_default()
    }

    /// One unit of population work and the hand-over of its results to trip demand.
    pub(crate) fn serve_population(
        &mut self,
        transit: &mut TrafficSimulation,
    ) -> Result<bool, WorldError> {
        let mut pending = self.population_work(&*transit)?;
        if let Some(population) = &mut self.population {
            for (origin, residents) in population.take_changed() {
                transit.set_home_residents(origin, residents);
            }
            if let Some(distribution) = population.take_distribution() {
                transit.set_commute(distribution);
            }
            // A first matching changes every building: hand it over in portions too.
            let (changes, more) = population.take_work_changes(config::PORTION_BUILDINGS as usize);
            for (origin, employed, occupied) in changes {
                transit.set_work_plan(origin, employed, occupied);
            }
            pending |= more;
        }
        Ok(pending)
    }

    /// Gives a new trip demand the last matching and asks for a fresh one, because
    /// a new road graph changes what is linked.
    pub(crate) fn hand_commute_to(&mut self, transit: &mut TrafficSimulation) {
        let Some(population) = &mut self.population else {
            return;
        };
        if let Some(distribution) = population.distribution() {
            transit.set_commute(distribution);
            for (origin, employed, occupied) in population.work_plans() {
                transit.set_work_plan(origin, employed, occupied);
            }
        }
        population.request_rematch();
    }

    /// Move the exact income × education counts before the normal demolition
    /// pool can send them to an unrelated house.
    pub(crate) fn move_to_replacement(
        &mut self,
        change: &crate::growth_plan::Replacement,
    ) -> Result<(), WorldError> {
        let Some(population) = &mut self.population else {
            return Ok(());
        };
        let mut incoming = Counts::default();
        for key in &change.from {
            if let Some(building) = population.buildings.get_mut(key) {
                for (to, row) in incoming
                    .iter_mut()
                    .zip(std::mem::take(&mut building.residents))
                {
                    for (total, count) in to.iter_mut().zip(row) {
                        *total += count;
                    }
                }
            }
        }
        self.sync_population()?;
        let population = self.population.as_mut().expect("simulation still enabled");
        if let Some(building) = population.buildings.get_mut(&change.to) {
            building.residents = incoming;
            population.changed.push((change.to, building.occupants()));
        }
        population.request_rematch();
        population.refresh_summary();
        Ok(())
    }

    pub(crate) fn sync_population(&mut self) -> Result<(), WorldError> {
        let Some(mut population) = self.population.take() else {
            return Ok(());
        };
        let result = if population.revision == Some(self.revision) {
            Ok(())
        } else {
            let full = population.revision.is_none();
            if full {
                population.registry = rating::Registry::new(self.growth_assets());
                for asset in self.growth_assets().iter().filter(|a| a.approved) {
                    if let Some(i) = asset.study_level() {
                        population.levels[i] = true;
                    }
                }
            }
            self.changed_buildings(full).map(|changed| {
                // Every chunk is updated before residents look for new homes.
                for (chunk, placed) in changed {
                    let placed: Vec<_> = placed
                        .into_iter()
                        .filter_map(|building| {
                            let asset = self.growth_asset(&building.asset_id)?;
                            Some((building, asset))
                        })
                        .collect();
                    population.update_chunk(chunk, &placed);
                }
                population.revision = Some(self.revision);
            })
        };
        self.population = Some(population);
        result
    }
}

#[cfg(test)]
#[path = "population_tests.rs"]
mod tests;
