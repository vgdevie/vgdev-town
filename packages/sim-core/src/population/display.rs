//! Read-only projections of existing counts and matching results (specs 38, 39).
use super::{work, Building, BuildingWork, Key, EDUCATIONS, INCOMES};
use crate::{
    traffic::cell_of,
    world::{ChunkSource, ChunkWorld},
};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct CityDisplay {
    pub income: [u64; INCOMES],
    pub education: [u64; EDUCATIONS],
    pub shortage: [u64; EDUCATIONS],
    pub enrolled: [u64; INCOMES],
    pub waiting: [u64; INCOMES],
}
impl CityDisplay {
    pub(super) fn people(&mut self, building: &Building) {
        for (income, row) in self.income.iter_mut().zip(building.residents) {
            *income += u64::from(row.iter().sum::<u32>());
            for (sum, value) in self.education.iter_mut().zip(row) {
                *sum += u64::from(value);
            }
        }
    }
    pub(super) fn jobs(
        &mut self,
        b: &Building,
        work: Option<&BuildingWork>,
        levels: [bool; INCOMES],
    ) {
        let Some(work) = work else { return };
        for (i, short) in work.short_of_workers.iter().enumerate() {
            if *short {
                self.shortage[work::required(levels, work::slot(b, i))] +=
                    u64::from(b.jobs[i].saturating_sub(work.occupied[i]));
            }
        }
        if let Some(i) = b.school {
            self.enrolled[i] += u64::from(work.education.enrolled);
            self.waiting[i] += u64::from(work.education.waiting);
        }
    }
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub(crate) fn card_data(&self, origin: Key) -> Option<Value> {
        let p = self.population.as_ref()?;
        let b = p.buildings.get(&origin)?;
        let w = p.work_at(origin);
        Some(json!({
            "residents":b.residents,
            "ratings":b.ratings.map(|r| json!({"shown":r.shown,"reasons":r.reasons.into_iter().flatten().collect::<Vec<_>>() })),
            "jobs": b.jobs,
            "required": ([0,1,2].map(|i| work::required(p.levels, work::slot(b,i)))),
            "school":b.school,
            "work":w.map(|v| json!({"occupied":v.occupied,"short":v.short_of_workers,
                "enrolled":v.education.enrolled,"waiting":v.education.waiting,
                "minutes":v.education.minutes,"estimated":v.education.estimated}))
        }))
    }

    /// Only origins indexed in this resident chunk. Study matching groups seats
    /// by cell and level; multiple schools sharing a cell share a catchment.
    pub(crate) fn layer_people(&self, chunk: Key, source: Option<Key>) -> Vec<Value> {
        let Some(p) = &self.population else {
            return vec![];
        };
        let service = source.and_then(|key| Some((key, p.buildings.get(&key)?.school?)));
        let mut rows = Vec::new();
        for &key in p.chunks.get(&chunk).into_iter().flatten() {
            let b = &p.buildings[&key];
            if !b.is_house() && b.school.is_none() {
                continue;
            }
            if let Some((school, level)) = service {
                if key != school && b.school.is_some() {
                    continue;
                }
                if key != school
                    && !p
                        .distribution
                        .as_ref()
                        .and_then(|d| d.study.forward.get(&cell_of(key)))
                        .is_some_and(|routes| {
                            routes.iter().any(|&(target, i, n)| {
                                target == cell_of(school) && i == level && n > 0.0
                            })
                        })
                {
                    continue;
                }
            }
            let study = p.work_at(key).map(|work| work.education);
            rows.push(json!({"origin":key,"residents":b.residents,"ratings":b.ratings.map(|r|r.shown),
                "school":b.school,"capacity":b.students,"levels":p.levels,
                "coverage":study.map(|s|s.coverage),"waiting":study.map(|s|s.waiting),"enrolled":study.map(|s|s.enrolled)}));
        }
        rows
    }
}
