//! Daily renewal and income transitions. Gather vacancies before moving anyone:
//! a family can move at most once, and an unsuccessful move never evicts them.
use super::*;
use std::collections::VecDeque;

pub(super) fn renew(counts: &mut [u32; EDUCATIONS], [s, c, u]: [f64; 3]) {
    let college = config::COLLEGE_SHARE * s * c;
    let university = config::UNIVERSITY_SHARE * s * u;
    let target = [1.0 - s, s - college - university, college, university];
    let total = f64::from(counts.iter().sum::<u32>());
    let mut cumulative: f64 = 0.0;
    let mut assigned = 0;
    for (count, share) in counts.iter_mut().zip(target) {
        cumulative += f64::from(*count) * (1.0 - config::ADULT_RENEWAL_SHARE)
            + total * share * config::ADULT_RENEWAL_SHARE;
        let next = cumulative.round() as u32;
        *count = next - assigned;
        assigned = next;
    }
}

struct Change {
    origin: Key,
    from: usize,
    to: usize,
    education: usize,
    units: u32,
}

#[derive(Default)]
pub(super) struct Day {
    homes: [VecDeque<Key>; INCOMES],
    jobs: [[u64; EDUCATIONS]; INCOMES],
    changes: VecDeque<Change>,
    pub(super) missing: [u64; INCOMES],
}

impl Day {
    pub(super) fn gather(
        &mut self,
        key: Key,
        b: &mut Building,
        w: BuildingWork,
        linked: bool,
        levels: [bool; 3],
    ) {
        let mut coverage = w.education.coverage;
        if !levels[0] {
            coverage[0] = 1.0;
        }
        for income in 0..INCOMES {
            if linked {
                if b.free(income) > 0 && b.ratings[income].allows(income) {
                    self.homes[income].push_back(key);
                }
                let required = work::required(levels, work::slot(b, income));
                self.jobs[income][required] +=
                    u64::from(b.jobs[income].saturating_sub(w.occupied[income])) * u64::from(UNIT);
            }
            let counts = &mut b.residents[income];
            renew(counts, coverage);
            let down = income > 0
                && u64::from(w.unemployed_cycles[income])
                    > cycles_per_day() * config::UNEMPLOYMENT_DAYS as u64;
            if !down && (!linked || income == INCOMES - 1) {
                continue;
            }
            let to = if down { income - 1 } else { income + 1 };
            for (education, &count) in counts.iter().enumerate().rev() {
                let share = if down {
                    config::INCOME_CHANGE_SHARE.min(1.0 - w.access[income].share)
                } else if education == 2 {
                    config::COLLEGE_INCOME_CHANGE_SHARE
                } else {
                    config::INCOME_CHANGE_SHARE
                };
                let units = (f64::from(count) * share).floor() as u32;
                if units > 0 {
                    self.changes.push_back(Change {
                        origin: key,
                        from: income,
                        to,
                        education,
                        units,
                    });
                }
            }
        }
    }

    pub(super) fn apply(
        &mut self,
        buildings: &mut BTreeMap<Key, Building>,
        changed: &mut Vec<(Key, u32)>,
        limit: usize,
    ) -> bool {
        for _ in 0..limit {
            let Some(mut change) = self.changes.pop_front() else {
                return true;
            };
            let Change {
                origin,
                from,
                to,
                education,
                units,
            } = change;
            let Some(source) = buildings.get(&origin) else {
                continue;
            };
            let mut n = units.min(source.residents[from][education]);
            let mut vacancy = None;
            if to > from {
                let Some(job) = self.jobs[to][..=education]
                    .iter_mut()
                    .rev()
                    .find(|n| **n > 0)
                else {
                    continue;
                };
                n = n.min((*job).min(u64::from(u32::MAX)) as u32);
                vacancy = Some(job);
            }
            let Some(&destination) = self.homes[to].front() else {
                if let Some(job) = vacancy {
                    self.missing[to] += u64::from(n);
                    *job -= u64::from(n);
                }
                continue;
            };
            let free = buildings.get(&destination).map_or(0, |b| b.free(to));
            n = n.min(free);
            if free == n {
                self.homes[to].pop_front();
            }
            if n > 0 {
                if let Some(job) = vacancy {
                    *job -= u64::from(n);
                }
                let source = buildings.get_mut(&origin).unwrap();
                source.residents[from][education] -= n;
                changed.push((origin, source.occupants()));
                let target = buildings.get_mut(&destination).unwrap();
                target.residents[to][education] += n;
                changed.push((destination, target.occupants()));
            }
            if n < units && (free == n || n > 0) {
                change.units -= n;
                self.changes.push_front(change);
            }
        }
        self.changes.is_empty()
    }
}
