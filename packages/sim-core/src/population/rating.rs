//! Per-income satisfaction. Factor order also breaks equal-loss ties.
// spec: 18#довольство
use super::{config, cycles_per_day, BuildingWork, Key, INCOMES};
use crate::constants::zone_growth::FILLER_BONUS_CAP;
use crate::growth::{Decor, GrowthAsset};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Factor {
    Commute,
    Employment,
    Shopping,
    Education,
    Street,
    Decor,
}

const REGISTRY: [Factor; 6] = [
    Factor::Commute,
    Factor::Employment,
    Factor::Shopping,
    Factor::Education,
    Factor::Street,
    Factor::Decor,
];

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct Reason {
    pub factor: Factor,
    /// Lost rating points after normalization.
    pub loss: f32,
    /// Minutes, share employed, street speed ratio or decoration points.
    pub value: f32,
    /// Share of shopping demand served. One for other factors.
    pub coverage: f32,
    pub estimated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rating {
    pub shown: f64,
    pub target: f64,
    pub reasons: [Option<Reason>; 3],
}

impl Default for Rating {
    fn default() -> Self {
        let neutral = f64::from(config::NEUTRAL_RATING);
        Self {
            shown: neutral,
            target: neutral,
            reasons: [None; 3],
        }
    }
}

impl Rating {
    pub(crate) fn allows(self, income: usize) -> bool {
        self.shown
            >= f64::from([0, config::MEDIUM_INCOME_RATING, config::HIGH_INCOME_RATING][income])
    }

    pub(super) fn weight(self) -> u64 {
        self.shown.round().max(1.0) as u64
    }
}

#[derive(Default)]
pub(super) struct Registry {
    weights: [[f64; 6]; INCOMES],
}

impl Registry {
    pub(super) fn new(assets: &[GrowthAsset]) -> Self {
        let jobs = assets
            .iter()
            .any(|asset| asset.workplaces() != [0; INCOMES]);
        let shops = assets.iter().any(|asset| asset.shop_places() > 0);
        let decor = assets.iter().any(|asset| asset.decor.is_some());
        let education = assets
            .iter()
            .any(|a| a.approved && a.study_level().is_some());
        let active = [jobs, jobs, shops, education, true, decor];
        let weights = std::array::from_fn(|income| {
            let raw: [f64; 6] = std::array::from_fn(|i| {
                if active[i] {
                    f64::from(config::RATING_WEIGHTS[i * INCOMES + income])
                } else {
                    0.0
                }
            });
            let sum: f64 = raw.iter().sum();
            raw.map(|weight| weight * 100.0 / sum)
        });
        Self { weights }
    }

    pub(super) fn update(
        &self,
        ratings: &mut [Rating; INCOMES],
        work: &BuildingWork,
        street: f64,
        decor: f64,
    ) {
        let step = f64::from(config::RATING_CHANGE_PER_DAY) / cycles_per_day() as f64;
        for (income, rating) in ratings.iter_mut().enumerate() {
            let mut target = 0.0;
            let mut reasons = [None; 3];
            let job = work.access[income];
            let shop = work.shopping;
            for (factor, weight) in REGISTRY.into_iter().zip(self.weights[income]) {
                if weight == 0.0 {
                    continue;
                }
                let (score, value, coverage, estimated) = match factor {
                    Factor::Commute => (
                        if job.share > 0.0 {
                            falloff(
                                job.minutes,
                                config::COMMUTE_FULL_MINUTES,
                                config::COMMUTE_ZERO_MINUTES,
                            )
                        } else {
                            0.0
                        },
                        job.minutes,
                        1.0,
                        job.estimated,
                    ),
                    Factor::Employment => (
                        job.share - work.simpler[income] * (1.0 - config::SIMPLER_JOB_FACTOR),
                        job.share,
                        1.0,
                        false,
                    ),
                    Factor::Shopping => (
                        shop.share
                            * falloff(
                                shop.minutes,
                                config::SHOPPING_FULL_MINUTES,
                                config::SHOPPING_ZERO_MINUTES,
                            ),
                        shop.minutes,
                        shop.share,
                        shop.estimated,
                    ),
                    Factor::Education => (
                        work.education.score,
                        work.education.minutes,
                        work.education.served,
                        work.education.estimated,
                    ),
                    Factor::Street => (street, street, 1.0, false),
                    Factor::Decor => (decor / f64::from(FILLER_BONUS_CAP), decor, 1.0, false),
                };
                target += score * weight;
                let loss = ((1.0 - score) * weight) as f32;
                let mut candidate = Some(Reason {
                    factor,
                    loss,
                    value: value as f32,
                    coverage: coverage as f32,
                    estimated,
                });
                for slot in &mut reasons {
                    if candidate
                        .is_some_and(|next| slot.is_none_or(|old: Reason| next.loss > old.loss))
                    {
                        std::mem::swap(slot, &mut candidate);
                    }
                }
            }
            rating.target = target.clamp(0.0, 100.0);
            rating.shown += (rating.target - rating.shown).clamp(-step, step);
            rating.reasons = reasons;
        }
    }
}

pub(super) fn falloff(minutes: f64, full: i32, zero: i32) -> f64 {
    ((f64::from(zero) - minutes) / f64::from(zero - full)).clamp(0.0, 1.0)
}

#[derive(Default)]
pub(super) struct Decorations {
    chunks: BTreeMap<Key, Vec<(Key, (i32, i32), Decor)>>,
}

impl Decorations {
    pub(super) fn replace(&mut self, chunk: Key, entries: Vec<(Key, (i32, i32), Decor)>) {
        if entries.is_empty() {
            self.chunks.remove(&chunk);
        } else {
            self.chunks.insert(chunk, entries);
        }
    }

    pub(super) fn bonus(&self, (x, z): Key, (w, h): Key) -> f64 {
        let r = config::DECOR_RADIUS_TILES;
        let mut sum = 0.0;
        for cx in (x - r - 1).div_euclid(super::SIDE)..=(x + w - 1 + r).div_euclid(super::SIDE) {
            for cz in (z - r - 1).div_euclid(super::SIDE)..=(z + h - 1 + r).div_euclid(super::SIDE)
            {
                let Some(entries) = self.chunks.get(&(cx, cz)) else {
                    continue;
                };
                for &((a, b), (u, v), effect) in entries {
                    let dx = (a - x - w + 1).max(x - a - u + 1).max(0);
                    let dz = (b - z - h + 1).max(z - b - v + 1).max(0);
                    if dx * dx + dz * dz <= effect.radius_tiles.clamp(0, r).pow(2) {
                        sum += effect.strength;
                    }
                }
            }
        }
        sum.clamp(0.0, f64::from(FILLER_BONUS_CAP))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_factors_are_absent_and_losses_are_ranked() {
        let mut assets = vec![GrowthAsset::default()];
        assets[0].trip_profile.jobs = 1;
        let mut ratings = [Rating::default(); INCOMES];
        let mut work = BuildingWork::default();
        for job in &mut work.access {
            job.share = 1.0;
        }
        let registry = Registry::new(&assets);
        registry.update(&mut ratings, &work, 1.0, 0.0);
        for (weights, rating) in registry.weights.iter().zip(ratings) {
            assert!((weights.iter().sum::<f64>() - 100.0).abs() < 1e-9);
            assert_eq!(weights[3], 0.0);
            assert!((rating.target - 100.0).abs() < 1e-9);
        }
        assets[0].category = "commercial/low".into();
        assets[0].trip_profile.visitors = 2;
        Registry::new(&assets).update(&mut ratings, &BuildingWork::default(), 1.0, 0.0);
        let reasons = ratings[0].reasons.map(Option::unwrap);
        assert_eq!(
            reasons.map(|r| r.factor),
            [Factor::Commute, Factor::Employment, Factor::Shopping]
        );
        assert_eq!(reasons[2].coverage, 0.0);
        assert!(reasons[1].loss > reasons[2].loss);
    }
}
