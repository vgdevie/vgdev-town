//! Signed city demand. Gathered in the same pass as the arrival plan.
// spec: 18#спрос-по-зонам
use super::{config, cycles_per_day, Totals, INCOMES, UNIT};
use crate::growth::ZoneKind;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Demand {
    pub values: [f64; 5],
    pub needed: [f64; 5],
    pub supplied: [f64; 5],
    pub free_jobs: [u64; INCOMES],
    pub unemployed: u64,
    pub eligible: [u64; INCOMES],
    /// Unmet job-driven housing needs, before assigning flexible starter arrivals.
    pub missing_homes: [f64; INCOMES],
    pub active: [bool; 6],
}

fn score(need: f64, supply: f64) -> f64 {
    (100.0 * (need - supply) / need.max(f64::from(config::DEMAND_BASE))).clamp(-100.0, 100.0)
}

impl Demand {
    pub fn value(&self, kind: ZoneKind) -> f64 {
        if kind == ZoneKind::Mixed {
            (self.values[0] + self.values[1]) / 2.0
        } else {
            self.values[kind as usize]
        }
    }

    pub(super) fn update(&mut self, totals: &Totals, rating: u8, first: bool) {
        let people = totals.residents.map(|n| n as f64 / f64::from(UNIT));
        let workers = people.map(|n| n * config::WORKFORCE_SHARE);
        let population = people.iter().sum::<f64>();
        let factor = (f64::from(rating) / f64::from(config::NEUTRAL_RATING)).clamp(
            config::DEMAND_MIN_RATING_FACTOR,
            config::DEMAND_MAX_RATING_FACTOR,
        );
        let starter = f64::from(config::STARTER_POPULATION);
        // Starter arrivals are flexible; later migrants need a vacancy of their
        // own income. A surplus of luxury flats cannot house low-paid workers.
        let mut missing = 0.0;
        let mut matched = 0.0;
        let mut can_arrive = population < starter;
        let mut spare = 0.0;
        for income in 0..INCOMES {
            let jobs = totals.jobs[income] as f64;
            let free = totals.free[income] as f64 / f64::from(UNIT);
            can_arrive |= jobs > workers[income] && rating > 0;
            let target = (jobs / config::WORKFORCE_SHARE * factor - people[income])
                .max(0.0)
                .min((jobs - workers[income]).max(0.0) / config::WORKFORCE_SHARE);
            let moving = totals.moving[income] as f64 / f64::from(UNIT);
            can_arrive |= moving > free;
            let target = target.max(moving);
            matched += target.min(free);
            self.missing_homes[income] = (target - free).max(0.0);
            missing += self.missing_homes[income];
            spare += (free - target).max(0.0);
            self.eligible[income] = free.round() as u64;
            self.free_jobs[income] = totals.jobs[income].saturating_sub(totals.occupied[income]);
        }
        let flexible = (starter - population).max(0.0);
        // Cap the nominal jobs + starter requirement by real prospective
        // arrivals. Count spare homes against flexible arrivals only when a
        // different income still has an unmet need.
        let nominal =
            totals.jobs.iter().sum::<u64>() as f64 / config::WORKFORCE_SHARE * factor + starter;
        let need = if missing > 0.0 {
            population + matched + missing + flexible
        } else {
            (population + matched + flexible).min(nominal)
        };
        let supply = population
            + matched
            + if missing > 0.0 {
                spare.min(flexible)
            } else {
                spare
            };
        let educated = totals.educated as f64 / f64::from(UNIT) * config::WORKFORCE_SHARE;
        self.needed = [
            need,
            population * config::PURCHASES_PER_RESIDENT + f64::from(config::VISITING_SHOPPERS),
            educated,
            population * config::WORKFORCE_SHARE - educated
                + f64::from(config::EXTERNAL_INDUSTRY_JOBS),
            totals.freight as f64 * config::LOGISTICS_FREIGHT_SHARE,
        ];
        self.supplied = [
            supply,
            totals.shops as f64,
            totals.offices as f64,
            totals.industry as f64,
            totals.logistics as f64,
        ];
        self.unemployed = totals.unemployed;
        let alpha = if first {
            1.0
        } else {
            1.0 / (cycles_per_day() as f64 * config::DEMAND_SMOOTHING_DAYS)
        };
        for i in 0..self.values.len() {
            self.values[i] += alpha * (score(self.needed[i], self.supplied[i]) - self.values[i]);
        }
        self.refresh_thresholds();
        // An exactly full starter town has zero demand, not a negative value.
        // Hysteresis alone would otherwise keep it expanding without jobs.
        self.active[0] &= can_arrive;
    }

    pub(super) fn refresh_thresholds(&mut self) {
        for i in 0..self.active.len() {
            let value = if i == self.values.len() {
                self.value(ZoneKind::Mixed)
            } else {
                self.values[i]
            };
            self.active[i] =
                value > f64::from(config::DEMAND_START) || (self.active[i] && value >= 0.0);
        }
    }
}
