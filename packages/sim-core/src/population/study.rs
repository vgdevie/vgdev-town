//! Study places share the round clock, travel estimates and cell grid of work.
use super::{
    config,
    work::{commute_minutes, travel},
    Building, BuildingWork, CityRoads, Key, UNIT,
};
use crate::{
    constants::traffic::city_trips,
    traffic::{cell_of, Cell},
};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Education {
    /// Time-weighted coverage by level, at home.
    pub coverage: [f64; 3],
    pub enrolled: u32,
    pub(crate) outgoing: u32,
    pub waiting: u32,
    pub minutes: f64,
    pub estimated: bool,
    pub(crate) score: f64,
    pub(crate) served: f64,
}

#[derive(Debug, Default)]
pub(crate) struct Routes {
    pub(crate) forward: BTreeMap<Cell, Vec<(Cell, usize, f64)>>,
    pub(crate) reverse: BTreeMap<(Cell, usize), Vec<(Cell, usize, f64)>>,
    pub(crate) counts: BTreeMap<Key, (u32, u32)>,
}

#[derive(Default)]
struct Seats {
    origin: Key,
    capacity: f64,
    taken: f64,
    demand: f64,
    waiting: f64,
    time: f64,
    estimated: bool,
    assigned: f64,
}

#[derive(Default)]
struct Students {
    need: [f64; 3],
    given: [f64; 3],
    score: [f64; 3],
    time: f64,
    estimated: bool,
    assigned: f64,
}

#[derive(Default)]
pub(super) struct Study {
    seats: BTreeMap<(Cell, usize), Seats>,
    homes: BTreeMap<Cell, Students>,
    active: [bool; 3],
}

impl Study {
    pub(super) fn new(active: [bool; 3]) -> Self {
        Self {
            active,
            ..Self::default()
        }
    }

    pub(super) fn add_seats(&mut self, key: Key, level: usize, count: u32) {
        self.seats
            .entry((cell_of(key), level))
            .or_insert_with(|| Seats {
                origin: key,
                ..Seats::default()
            })
            .capacity += f64::from(count);
    }

    pub(super) fn share(&self, key: Key, level: usize, count: u32) -> f64 {
        f64::from(count) / self.seats[&(cell_of(key), level)].capacity.max(1.0)
    }

    pub(super) fn gather(&mut self, key: Key, building: &Building) {
        if let Some(level) = building.school {
            self.add_seats(key, level, building.students);
        }
        if building.is_house() {
            let people = f64::from(building.occupants_units()) / f64::from(UNIT);
            let students = self.homes.entry(cell_of(key)).or_default();
            let higher = self.active[1..].iter().filter(|&&on| on).count().max(1);
            for (level, on) in self.active.iter().enumerate() {
                if *on {
                    students.need[level] += people
                        * if level == 0 {
                            config::SCHOOL_SHARE
                        } else {
                            config::HIGHER_STUDY_SHARE / higher as f64
                        };
                }
            }
        }
    }

    /// Request then allocate the same weighted shares. Only the last round
    /// records unsuccessful applications, never counting a waiting student twice.
    pub(super) fn round(
        &mut self,
        home: Key,
        roads: &impl CityRoads,
        routes: Option<&mut Routes>,
        last: bool,
    ) {
        let cell = cell_of(home);
        let Some(students) = self.homes.get_mut(&cell) else {
            return;
        };
        let mut routes = routes;
        for level in 0..3 {
            let left = students.need[level] - students.given[level];
            if left < 1e-9 {
                continue;
            }
            let mut total = 0.0;
            let mut nearest = None;
            let mut requests = Vec::new();
            for (&id, seats) in &self.seats {
                if id.1 != level {
                    continue;
                }
                let (seconds, estimated) = travel(roads, home, seats.origin);
                if nearest.is_none_or(|(_, t)| seconds < t) {
                    nearest = Some((id, seconds));
                }
                let free = seats.capacity - seats.taken;
                if free < 1e-9 {
                    continue;
                }
                let weight = free * (-city_trips::COMMUTE_BETA * seconds).exp();
                if weight > 0.0 {
                    total += weight;
                    requests.push((id, weight, commute_minutes(seconds), estimated));
                }
            }
            for (id, weight, minutes, estimated) in requests {
                let seats = self.seats.get_mut(&id).unwrap();
                let ask = left * weight / total;
                let Some(routes) = routes.as_deref_mut() else {
                    seats.demand += ask;
                    continue;
                };
                let count = ask * ((seats.capacity - seats.taken) / seats.demand).min(1.0);
                seats.assigned += count;
                seats.time += count * minutes;
                seats.estimated |= estimated;
                students.given[level] += count;
                students.time += count * minutes;
                students.estimated |= estimated;
                students.score[level] += count
                    * super::rating::falloff(
                        minutes,
                        config::STUDY_FULL_MINUTES,
                        config::STUDY_ZERO_MINUTES,
                    );
                routes
                    .forward
                    .entry(cell)
                    .or_default()
                    .push((id.0, level, count));
                routes
                    .reverse
                    .entry(id)
                    .or_default()
                    .push((cell, level, count));
            }
            if last && routes.is_some() {
                if let Some((id, _)) = nearest {
                    self.seats.get_mut(&id).unwrap().waiting +=
                        (students.need[level] - students.given[level]).max(0.0);
                }
            }
        }
    }

    pub(super) fn finish_round(&mut self) {
        for seats in self.seats.values_mut() {
            seats.taken += seats.assigned;
            seats.assigned = 0.0;
            seats.demand = 0.0;
        }
    }

    pub(super) fn assign(
        &mut self,
        key: Key,
        b: &Building,
        work: &mut BuildingWork,
        routes: &mut Routes,
    ) {
        let cell = cell_of(key);
        let info = &mut work.education;
        let mut outgoing = 0;
        if b.is_house() {
            let Some(home) = self.homes.get_mut(&cell) else {
                return;
            };
            let given: f64 = home.given.iter().sum();
            let need: f64 = home.need.iter().sum();
            if need > 0.0 {
                info.coverage = std::array::from_fn(|i| {
                    if home.need[i] > 0.0 {
                        (home.score[i] / home.need[i]).min(1.0)
                    } else {
                        0.0
                    }
                });
                info.score = home.score.iter().sum::<f64>() / need;
                info.served = given / need;
                info.minutes = if given > 0.0 { home.time / given } else { 0.0 };
                info.estimated = home.estimated;
                let before = home.assigned.round() as u32;
                let share = if self.active[0] {
                    config::SCHOOL_SHARE
                } else {
                    0.0
                } + if self.active[1] || self.active[2] {
                    config::HIGHER_STUDY_SHARE
                } else {
                    0.0
                };
                home.assigned +=
                    f64::from(b.occupants_units()) / f64::from(UNIT) * share * info.served;
                outgoing = home.assigned.round() as u32 - before;
            }
        }
        if let Some(level) = b.school {
            let Some(seats) = self.seats.get_mut(&(cell, level)) else {
                return;
            };
            let ratio = f64::from(b.students) / seats.capacity.max(1.0);
            let before = seats.assigned.round() as u32;
            seats.assigned += ratio * seats.taken;
            info.enrolled = seats.assigned.round() as u32 - before;
            info.waiting = (ratio * seats.waiting).round() as u32;
            info.minutes = if seats.taken > 0.0 {
                seats.time / seats.taken
            } else {
                0.0
            };
            info.estimated = seats.estimated;
        }
        info.outgoing = outgoing;
        if outgoing > 0 || info.enrolled > 0 {
            routes.counts.insert(key, (outgoing, info.enrolled));
        }
    }
}
