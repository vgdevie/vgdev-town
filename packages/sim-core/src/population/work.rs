//! Who works where: residents are matched to jobs home cell by home cell, nearer jobs
//! first. Qualified workers prefer their level before accepting simpler jobs.
//!
//! Every step is one home cell or one portion of buildings, and the result does not
//! depend on the portion size.
// spec: 18#заселение-и-отъезд

use std::collections::BTreeMap;
use std::ops::Bound;
use std::sync::Arc;

use super::{cycles_per_day, Building, CityRoads, Key, INCOMES, UNIT};
use crate::constants::{grid, population as config, traffic::city_trips};
use crate::traffic::{cell_of, Cell};

const GROUPS: usize = INCOMES * super::EDUCATIONS;
const SLOTS: usize = INCOMES * 2;
pub(super) fn slot(b: &Building, income: usize) -> usize {
    if b.school == Some(0) || (b.advanced && income == 1) {
        income + INCOMES
    } else {
        income
    }
}

pub(super) fn required(levels: [bool; 3], slot: usize) -> usize {
    let desired = if slot >= INCOMES { 2 } else { [0, 1, 3][slot] };
    (1..=desired).rev().find(|&i| levels[i - 1]).unwrap_or(0)
}

fn cohort(b: &Building, i: usize) -> f64 {
    f64::from(b.residents[i / super::EDUCATIONS][i % super::EDUCATIONS]) / f64::from(UNIT)
        * config::WORKFORCE_SHARE
}

/// Minutes shown to the player for a commute of `seconds` of travel.
pub fn commute_minutes(seconds: f64) -> f64 {
    seconds / f64::from(config::TRAVEL_SECONDS_PER_MINUTE)
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Access {
    pub(super) share: f64,
    pub(super) minutes: f64,
    pub(super) estimated: bool,
}

#[derive(Default)]
struct Shop {
    origin: Key,
    places: f64,
    demand: f64,
}

/// Work of the residents of a building and the workers of its jobs.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BuildingWork {
    pub education: super::Education,
    pub(super) simpler: [f64; INCOMES],
    pub(super) unemployed_cycles: [u16; INCOMES],
    /// Residents looking for work.
    pub workers: u32,
    /// Residents who have a job.
    pub employed: u32,
    /// Mean travel time of the employed residents.
    pub commute_seconds: f32,
    /// Part of that time is a distance estimate: no route tree reaches the job yet.
    pub estimated: bool,
    /// Taken jobs per level.
    pub occupied: [u32; INCOMES],
    /// Levels short of workers for three days in a row.
    pub short_of_workers: [bool; INCOMES],
    pub(super) access: [Access; INCOMES],
    pub(super) shopping: Access,
    short_cycles: [u16; INCOMES],
}

impl BuildingWork {
    pub fn employed_share(&self) -> f64 {
        if self.workers == 0 {
            0.0
        } else {
            f64::from(self.employed) / f64::from(self.workers)
        }
    }
}

/// Commute flows between home cells and job cells, for the choice of trip targets.
#[derive(Debug, Default)]
pub(crate) struct Distribution {
    pub(crate) study: super::study::Routes,
    /// Both sorted.
    pub(crate) home_cells: Vec<Cell>,
    pub(crate) job_cells: Vec<Cell>,
    /// `(job cell index, workers)` per home cell.
    pub(crate) forward: Vec<Vec<(u32, f32)>>,
    /// `(home cell index, workers)` per job cell.
    pub(crate) reverse: Vec<Vec<(u32, f32)>>,
}

struct Flow {
    job: u32,
    group: u8,
    simpler: bool,
    workers: f64,
    seconds: f32,
    estimated: bool,
}

#[derive(Default)]
struct HomeCell {
    /// First linked house of the cell, for distances.
    origin: Key,
    workers: [f64; GROUPS],
    /// Workers still without a job.
    left: [f64; GROUPS],
    flows: Vec<Flow>,
    assigned: [f64; INCOMES],
    shopping: Option<(Cell, Access)>,
}

struct JobCell {
    origin: Key,
    jobs: [f64; SLOTS],
    free: [f64; SLOTS],
    /// Workers asking for these jobs in the current pass.
    demand: [f64; SLOTS],
    taken: [f64; SLOTS],
}

#[derive(Clone, Copy, Default)]
struct HomeResult {
    share: f64,
    seconds: f32,
    estimated: bool,
    simpler: f64,
}

#[derive(Clone, Copy, Default)]
struct JobResult {
    share: f64,
    /// Running sum of jobs, for exact rounding.
    jobs: u32,
}

#[derive(Clone, Copy)]
enum Stage {
    Gather(Option<Key>),
    Demand(u32, usize),
    Flow(u32, usize),
    Index(usize),
    Assign(Option<Key>),
}

pub(super) struct Matching {
    pub(super) display: super::display::CityDisplay,
    stage: Stage,
    levels: [bool; 3],
    study: super::study::Study,
    /// Part of a regular cycle: shortages age only then.
    regular: bool,
    home_map: BTreeMap<Cell, HomeCell>,
    job_map: BTreeMap<Cell, (Key, [u64; SLOTS])>,
    shops: BTreeMap<Cell, Shop>,
    home_cells: Vec<Cell>,
    homes: Vec<HomeCell>,
    job_cells: Vec<Cell>,
    jobs: Vec<JobCell>,
    home_results: Vec<[HomeResult; GROUPS]>,
    job_results: Vec<[JobResult; SLOTS]>,
    distribution: Distribution,
    work: BTreeMap<Key, BuildingWork>,
}

/// What a matching reads and writes.
pub(super) struct Target<'a> {
    pub(super) buildings: &'a BTreeMap<Key, Building>,
    pub(super) work: &'a mut BTreeMap<Key, BuildingWork>,
    /// `(origin, employed, occupied)` of buildings whose numbers changed.
    pub(super) changed: &'a mut Vec<(Key, u32, u32)>,
    pub(super) distribution: &'a mut Option<Arc<Distribution>>,
}

/// Workers among the residents of a house, per income level.
fn workers(building: &Building, income: usize) -> f64 {
    f64::from(building.total(income)) / f64::from(UNIT) * config::WORKFORCE_SHARE
}

/// Whole workers of a running sum; tolerant to the last bits of the addition.
fn whole(value: f64) -> u32 {
    (value + 1e-6).floor() as u32
}

/// Travel seconds between two buildings and whether they are an estimate.
pub(super) fn travel(roads: &impl CityRoads, home: Key, job: Key) -> (f64, bool) {
    let tiles = (home.0 - job.0).unsigned_abs() + (home.1 - job.1).unsigned_abs();
    let metres = f64::from(tiles) * f64::from(grid::METERS_PER_TILE);
    let at = |kmh: i32| metres / (f64::from(kmh) / 3.6);
    if tiles < config::WALK_MAX_TILES as u32 {
        return (at(config::WALK_SPEED_KMH), false);
    }
    match roads.driving_seconds(home, job) {
        Some(seconds) => (seconds, false),
        None => (at(config::ESTIMATE_SPEED_KMH), true),
    }
}

/// Weight of every job cell for one home cell and level: free jobs, nearer first.
fn weights(
    jobs: &[JobCell],
    home: Key,
    income: usize,
    roads: &impl CityRoads,
    mut weight: impl FnMut(usize, f64, f64, bool),
) {
    for (index, job) in jobs.iter().enumerate() {
        if job.free[income] < 1e-9 {
            continue;
        }
        let (seconds, estimated) = travel(roads, home, job.origin);
        let value = job.free[income] * (-city_trips::COMMUTE_BETA * seconds).exp();
        if value > 0.0 {
            weight(index, value, seconds, estimated);
        }
    }
}

fn after(
    buildings: &BTreeMap<Key, Building>,
    cursor: Option<Key>,
) -> impl Iterator<Item = (&Key, &Building)> {
    let start = cursor.map_or(Bound::Unbounded, Bound::Excluded);
    buildings.range((start, Bound::Unbounded))
}

impl Matching {
    pub(super) fn new(regular: bool, active: [bool; 3]) -> Self {
        Self {
            display: Default::default(),
            stage: Stage::Gather(None),
            levels: active,
            study: super::study::Study::new(active),
            regular,
            home_map: BTreeMap::new(),
            job_map: BTreeMap::new(),
            shops: BTreeMap::new(),
            home_cells: Vec::new(),
            homes: Vec::new(),
            job_cells: Vec::new(),
            jobs: Vec::new(),
            home_results: Vec::new(),
            job_results: Vec::new(),
            distribution: Distribution::default(),
            work: BTreeMap::new(),
        }
    }

    /// One unit of at most `limit` buildings or one home cell. `true` when finished;
    /// the new work and flows are then in place.
    pub(super) fn step(
        &mut self,
        state: &mut Target<'_>,
        limit: usize,
        roads: &impl CityRoads,
    ) -> bool {
        match self.stage {
            Stage::Gather(mut cursor) => {
                let mut visited = 0;
                for (&key, building) in after(state.buildings, cursor).take(limit) {
                    cursor = Some(key);
                    visited += 1;
                    self.gather(key, building, roads);
                }
                self.stage = if visited < limit {
                    self.start_matching();
                    Stage::Demand(0, 0)
                } else {
                    Stage::Gather(cursor)
                };
            }
            Stage::Demand(round, at) => {
                if at < self.homes.len() {
                    if round == 0 {
                        self.shopping(at, roads);
                    }
                    self.study.round(self.homes[at].origin, roads, None, false);
                    self.match_jobs(at, roads, false);
                    self.stage = Stage::Demand(round, at + 1);
                } else {
                    self.stage = Stage::Flow(round, 0);
                }
            }
            Stage::Flow(round, at) => {
                if at < self.homes.len() {
                    self.study.round(
                        self.homes[at].origin,
                        roads,
                        Some(&mut self.distribution.study),
                        round + 1 == config::MATCH_ROUNDS as u32,
                    );
                    self.match_jobs(at, roads, true);
                    self.stage = Stage::Flow(round, at + 1);
                } else {
                    self.study.finish_round();
                    for job in &mut self.jobs {
                        job.free = std::array::from_fn(|i| (job.jobs[i] - job.taken[i]).max(0.0));
                        job.demand = [0.0; SLOTS];
                    }
                    self.stage = if round + 1 < config::MATCH_ROUNDS as u32 {
                        Stage::Demand(round + 1, 0)
                    } else {
                        self.start_index();
                        Stage::Index(0)
                    };
                }
            }
            Stage::Index(at) => {
                if at < self.homes.len() {
                    self.index(at, roads);
                    self.stage = Stage::Index(at + 1);
                } else {
                    self.start_assign();
                    self.stage = Stage::Assign(None);
                }
            }
            Stage::Assign(mut cursor) => {
                let mut visited = 0;
                for (&key, building) in after(state.buildings, cursor).take(limit) {
                    cursor = Some(key);
                    visited += 1;
                    self.assign(key, building, state.work, state.changed, roads);
                }
                if visited < limit {
                    *state.work = std::mem::take(&mut self.work);
                    let mut distribution = std::mem::take(&mut self.distribution);
                    distribution.home_cells = std::mem::take(&mut self.home_cells);
                    distribution.job_cells = std::mem::take(&mut self.job_cells);
                    *state.distribution = Some(Arc::new(distribution));
                    return true;
                }
                self.stage = Stage::Assign(cursor);
            }
        }
        false
    }

    fn gather(&mut self, key: Key, building: &Building, roads: &impl CityRoads) {
        if !roads.linked(key) {
            return;
        }
        let cell = cell_of(key);
        self.study.gather(key, building);
        if building.shop_places > 0 {
            self.shops
                .entry(cell)
                .or_insert_with(|| Shop {
                    origin: key,
                    ..Shop::default()
                })
                .places += f64::from(building.shop_places);
        }
        if building.is_house() {
            let home = self.home_map.entry(cell).or_insert_with(|| HomeCell {
                origin: key,
                ..HomeCell::default()
            });
            for (income, sum) in home.workers.iter_mut().enumerate() {
                *sum += cohort(building, income);
            }
        }
        if building.jobs != [0; INCOMES] {
            let (_, jobs) = self.job_map.entry(cell).or_insert((key, [0; SLOTS]));
            for (income, &count) in building.jobs.iter().enumerate() {
                jobs[slot(building, income)] += u64::from(count);
            }
        }
    }

    fn start_matching(&mut self) {
        for (cell, mut home) in std::mem::take(&mut self.home_map) {
            home.left = home.workers;
            self.home_cells.push(cell);
            self.homes.push(home);
        }
        for (cell, (origin, jobs)) in std::mem::take(&mut self.job_map) {
            let jobs = jobs.map(|count| count as f64);
            self.job_cells.push(cell);
            self.jobs.push(JobCell {
                origin,
                jobs,
                free: jobs,
                demand: [0.0; SLOTS],
                taken: [0.0; SLOTS],
            });
        }
    }

    /// Share visitor slots of the nearest shopping cell among all its catchment.
    fn shopping(&mut self, at: usize, roads: &impl CityRoads) {
        let home = &mut self.homes[at];
        let nearest = self
            .shops
            .iter_mut()
            .map(|(cell, shop)| {
                let (seconds, estimated) = travel(roads, home.origin, shop.origin);
                (cell, shop, commute_minutes(seconds), estimated)
            })
            .min_by(|a, b| a.2.total_cmp(&b.2));
        if let Some((&cell, shop, minutes, estimated)) = nearest {
            if minutes < f64::from(config::SHOPPING_ZERO_MINUTES) {
                shop.demand += home.workers.iter().sum::<f64>() / config::WORKFORCE_SHARE;
                home.shopping = Some((
                    cell,
                    Access {
                        minutes,
                        estimated,
                        share: 0.0,
                    },
                ));
            }
        }
    }

    /// Each cohort applies to the best paying qualified tier with vacancies.
    /// Competing cells see the same capacity until the end of a round.
    fn match_jobs(&mut self, at: usize, roads: &impl CityRoads, allocate: bool) {
        let home = &mut self.homes[at];
        let mut asked = Vec::new();
        for group in 0..GROUPS {
            let left = home.left[group];
            if left < 1e-9 {
                continue;
            }
            let income = group / super::EDUCATIONS;
            let education = group % super::EDUCATIONS;
            let mut total = 0.0;
            asked.clear();
            for tier in (0..=income).rev() {
                for slot in [tier, tier + INCOMES] {
                    if education < required(self.levels, slot) {
                        continue;
                    }
                    weights(
                        &self.jobs,
                        home.origin,
                        slot,
                        roads,
                        |job, value, seconds, estimated| {
                            total += value;
                            asked.push((job, slot, value, seconds, estimated));
                        },
                    );
                }
                if total > 0.0 || !self.levels.contains(&true) {
                    break;
                }
            }
            for &(job, slot, value, seconds, estimated) in &asked {
                let cell = &mut self.jobs[job];
                let request = value * left / total;
                if !allocate {
                    cell.demand[slot] += request;
                    continue;
                }
                let workers = request * (cell.free[slot] / cell.demand[slot]).min(1.0);
                cell.taken[slot] += workers;
                home.left[group] = (home.left[group] - workers).max(0.0);
                home.flows.push(Flow {
                    job: job as u32,
                    group: group as u8,
                    workers,
                    seconds: seconds as f32,
                    estimated,
                    simpler: self.levels.contains(&true)
                        && (slot % INCOMES < income
                            || (education > required(self.levels, slot)
                                && self.levels[education - 1])),
                });
            }
        }
    }

    fn start_index(&mut self) {
        self.distribution.forward = vec![Vec::new(); self.homes.len()];
        self.distribution.reverse = vec![Vec::new(); self.jobs.len()];
        self.home_results = vec![[HomeResult::default(); GROUPS]; self.homes.len()];
    }

    /// Sums the flows of one home cell and builds both directions of the distribution.
    fn index(&mut self, at: usize, roads: &impl CityRoads) {
        let flows = std::mem::take(&mut self.homes[at].flows);
        let mut per_job = BTreeMap::<u32, f64>::new();
        let mut sums = [(0.0, 0.0, false, 0.0); GROUPS];
        for flow in flows {
            *per_job.entry(flow.job).or_default() += flow.workers;
            let (given, time, rough, simpler) = &mut sums[usize::from(flow.group)];
            if flow.simpler {
                *simpler += flow.workers;
            }
            *given += flow.workers;
            *time += flow.workers * f64::from(flow.seconds);
            *rough |= flow.estimated;
        }
        for ((result, workers), (given, time, rough, simpler)) in self.home_results[at]
            .iter_mut()
            .zip(self.homes[at].workers)
            .zip(sums)
        {
            if given > 0.0 {
                result.share = (given / workers).min(1.0);
                result.simpler = simpler / workers;
                result.seconds = (time / given) as f32;
                result.estimated = rough;
            }
        }
        // Even an empty house needs a score: evaluate a prospective worker
        // against unfilled vacancies, without taking a place in the distribution.
        for income in 0..INCOMES {
            let mut total = 0.0;
            let mut time = 0.0;
            let mut rough = false;
            for slot in [income, income + INCOMES] {
                weights(
                    &self.jobs,
                    self.homes[at].origin,
                    slot,
                    roads,
                    |_, weight, seconds, estimated| {
                        time += weight * seconds;
                        total += weight;
                        rough |= estimated;
                    },
                );
            }
            let i = income * super::EDUCATIONS;
            if total > 0.0
                && self.homes[at].workers[i..i + super::EDUCATIONS]
                    .iter()
                    .all(|&v| v == 0.0)
            {
                let result = &mut self.home_results[at][i];
                result.share = 1.0;
                result.seconds = (time / total) as f32;
                result.estimated = rough;
            }
        }
        for (job, value) in per_job {
            self.distribution.forward[at].push((job, value as f32));
            self.distribution.reverse[job as usize].push((at as u32, value as f32));
        }
    }

    fn start_assign(&mut self) {
        self.job_results = self
            .jobs
            .iter()
            .map(|job| {
                std::array::from_fn(|income| JobResult {
                    share: if job.jobs[income] > 0.0 {
                        (job.taken[income] / job.jobs[income]).min(1.0)
                    } else {
                        0.0
                    },
                    jobs: 0,
                })
            })
            .collect();
    }

    /// Gives one building its whole workers, keeping the sums of its cell exact.
    fn assign(
        &mut self,
        key: Key,
        building: &Building,
        previous: &BTreeMap<Key, BuildingWork>,
        changed: &mut Vec<(Key, u32, u32)>,
        roads: &impl CityRoads,
    ) {
        let old = previous.get(&key).copied();
        let mut work = BuildingWork::default();
        let linked = roads.linked(key);
        let cell = cell_of(key);
        let seeking: f64 = (0..INCOMES).map(|income| workers(building, income)).sum();
        work.workers = whole(seeking + 0.5);
        if linked && building.is_house() {
            if let Ok(at) = self.home_cells.binary_search(&cell) {
                if let Some((cell, mut shopping)) = self.homes[at].shopping {
                    let shop = &self.shops[&cell];
                    shopping.share = (shop.places / shop.demand.max(1.0)).min(1.0);
                    work.shopping = shopping;
                }
                let mut time = 0.0;
                for income in 0..INCOMES {
                    let seeking = workers(building, income);
                    let start = income * super::EDUCATIONS;
                    let mut share = 0.0;
                    let mut seconds = 0.0;
                    let mut estimated = false;
                    let mut simpler = 0.0;
                    let cell_workers = self.homes[at].workers[start..start + super::EDUCATIONS]
                        .iter()
                        .sum::<f64>();
                    for group in start..start + super::EDUCATIONS {
                        let result = self.home_results[at][group];
                        let proportion = if seeking > 0.0 {
                            cohort(building, group) / seeking
                        } else if cell_workers > 0.0 {
                            self.homes[at].workers[group] / cell_workers
                        } else {
                            f64::from((group == start) as u8)
                        };
                        share += proportion * result.share;
                        simpler += proportion * result.simpler;
                        seconds += proportion * result.share * f64::from(result.seconds);
                        estimated |= proportion > 0.0 && result.estimated;
                    }
                    if share > 0.0 {
                        seconds /= share;
                    }
                    work.access[income] = Access {
                        share,
                        minutes: commute_minutes(seconds),
                        estimated,
                    };
                    work.simpler[income] = simpler;
                    let assigned = &mut self.homes[at].assigned[income];
                    let before = whole(*assigned);
                    *assigned += seeking * share;
                    let employed = whole(*assigned) - before;
                    work.employed += employed;
                    time += f64::from(employed) * seconds;
                    work.estimated |= employed > 0 && estimated;
                }
                work.workers = work.workers.max(work.employed);
                if work.employed > 0 {
                    work.commute_seconds = (time / f64::from(work.employed)) as f32;
                }
            }
        }
        for income in 1..INCOMES {
            if building.total(income) > 0 && work.access[income].share < 1.0 - 1e-9 {
                work.unemployed_cycles[income] = old
                    .map_or(0, |w| w.unemployed_cycles[income])
                    .saturating_add(u16::from(self.regular));
            }
        }
        if building.jobs != [0; INCOMES] {
            let at = linked
                .then(|| self.job_cells.binary_search(&cell).ok())
                .flatten();
            let patience = (config::WORKER_SHORTAGE_DAYS as u64 * cycles_per_day()) as u16;
            for (income, &jobs) in building.jobs.iter().enumerate() {
                if let Some(at) = at {
                    let result = &mut self.job_results[at][slot(building, income)];
                    let before = whole(f64::from(result.jobs) * result.share);
                    result.jobs += jobs;
                    work.occupied[income] = whole(f64::from(result.jobs) * result.share) - before;
                }
                let short = f64::from(work.occupied[income])
                    < f64::from(jobs) * config::WORKER_SHORTAGE_SHARE;
                if short {
                    let cycles = old.map_or(0, |old| old.short_cycles[income]);
                    work.short_cycles[income] = cycles.saturating_add(u16::from(self.regular));
                    work.short_of_workers[income] = work.short_cycles[income] >= patience;
                }
            }
        }
        if linked {
            self.study
                .assign(key, building, &mut work, &mut self.distribution.study);
        }
        let occupied = |work: &BuildingWork| work.occupied.iter().sum::<u32>();
        if old.is_none_or(|old| {
            old.education.outgoing != work.education.outgoing
                || old.education.enrolled != work.education.enrolled
                || old.employed != work.employed
                || occupied(&old) != occupied(&work)
        }) {
            changed.push((key, work.employed, occupied(&work)));
        }
        self.display.jobs(building, Some(&work), self.levels);
        self.work.insert(key, work);
    }
}
