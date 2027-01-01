//! Local density gates and atomic lot replacement (spec 18, "Рост плотности").
use super::*;
use crate::constants::{population, traffic};
use crate::population::Rating;

const DAY: u64 = (traffic::GAME_DAY_SECONDS / zone_growth::STEP_SECONDS) as u64;

#[derive(Clone, Copy, Default)]
pub(crate) struct Site {
    pub ratings: Option<[f64; 3]>,
    pub occupied: u32,
    pub jobs: u32,
    pub residents: [u64; 3],
}

pub(crate) struct Replacement {
    pub from: Vec<Tile>,
    pub to: Tile,
    pub capacity: [u32; 3],
}

pub(super) fn accepts(asset: &GrowthAsset, income: usize) -> bool {
    asset.income.is_empty()
        || asset
            .income
            .iter()
            .any(|i| i == ["low", "medium", "high"][income])
}

fn capacity(asset: &GrowthAsset, kind: ZoneKind) -> u64 {
    if kind == ZoneKind::Residential {
        asset
            .homes()
            .into_iter()
            .map(u64::from)
            .sum::<u64>()
            .max(asset.residents.into())
    } else {
        asset
            .workplaces()
            .into_iter()
            .map(u64::from)
            .sum::<u64>()
            .max(asset.jobs.into())
    }
}

impl Plan {
    fn positive(&self, kind: ZoneKind) -> bool {
        self.balance
            .city
            .map_or_else(|| self.balance.demand(kind), |city| city.value(kind))
            > 0.
    }

    /// Sample only a bounded neighbourhood. Count a neighbouring building once,
    /// regardless of its footprint; the centre's own jobs are not neighbours.
    pub(super) fn location(&self, planner: &Planner, at: Tile, kind: ZoneKind) -> Site {
        let mut site = self.grid.sites.get(&at).copied().unwrap_or_default();
        if self.balance.city.is_none() || (site.ratings.is_some() && kind == ZoneKind::Residential)
        {
            return site;
        }
        site.jobs = 0;
        site.occupied = 0;
        let mut sum = [0.; 3];
        let mut count = 0;
        let radius = zone_growth::DENSITY_RADIUS_TILES;
        for dz in -radius..=radius {
            for dx in -radius..=radius {
                if dx * dx + dz * dz > radius * radius || (dx, dz) == (0, 0) {
                    continue;
                }
                let key = (at.0 + dx, at.1 + dz);
                let Some(other) = self.grid.sites.get(&key) else {
                    continue;
                };
                if let Some(ratings) = other.ratings {
                    for (total, rating) in sum.iter_mut().zip(ratings) {
                        *total += rating;
                    }
                    count += 1;
                }
                if other.jobs > 0
                    && self
                        .grid
                        .occupant(key)
                        .and_then(|o| planner.asset(&o.placed.asset_id))
                        .and_then(GrowthAsset::category_zone)
                        .is_some_and(|z| z.0 == kind)
                {
                    site.jobs += other.jobs;
                    site.occupied += other.occupied;
                }
            }
        }
        if count > 0 && site.ratings.is_none() {
            site.ratings = Some(sum.map(|value| value / f64::from(count)));
        }
        site
    }

    pub(super) fn income(&self, site: Site) -> usize {
        let missing = self.balance.city.map_or([0.; 3], |city| city.missing_homes);
        let ratings = site.ratings.unwrap_or([Rating::default().shown; 3]);
        // Prefer medium on ties, including the flexible starter population.
        [2, 0, 1]
            .into_iter()
            .filter(|&i| {
                Rating {
                    shown: ratings[i],
                    ..Rating::default()
                }
                .allows(i)
            })
            .max_by(|&a, &b| missing[a].total_cmp(&missing[b]))
            .unwrap_or(0)
    }

    pub(super) fn permitted(&self, site: Site, kind: ZoneKind, level: u8, income: usize) -> bool {
        if level == 0 || self.balance.city.is_none() {
            return true;
        }
        if kind == ZoneKind::Residential {
            let threshold = if level == 1 {
                zone_growth::MEDIUM_DENSITY_RATING
            } else {
                zone_growth::HIGH_DENSITY_RATING
            };
            site.ratings.unwrap_or([Rating::default().shown; 3])[income] >= f64::from(threshold)
        } else {
            self.positive(kind)
                && site.jobs > 0
                && f64::from(site.occupied)
                    >= f64::from(site.jobs) * zone_growth::HIGH_DENSITY_EMPLOYMENT
        }
    }

    /// A painted ceiling is not an upgrade order. Only a subsequent player edit
    /// of the entire existing footprint bypasses the automatic growth timers.
    fn explicit(&self, planner: &Planner, o: &Occupant, code: u8) -> bool {
        footprint(&o.placed).all(|tile| {
            self.grid.cells.get(&tile).is_some_and(|c| c.code == code)
                && (!o.auto || planner.rezoned.get(&tile) == Some(&code))
        })
    }

    pub(super) fn assess(&mut self, planner: &Planner, at: Tile) {
        let Some(o) = self.grid.occupant(at) else {
            return;
        };
        if o.placed.origin != at || o.filler {
            return;
        }
        let Some((kind, old)) = planner
            .asset(&o.placed.asset_id)
            .and_then(GrowthAsset::category_zone)
        else {
            return;
        };
        let code = self.grid.cells[&at].code;
        let Some((own, ceiling)) = zone_of(code) else {
            return;
        };
        if own != kind || ceiling == old || !self.positive(kind) {
            return;
        }
        if self.explicit(planner, o, code) {
            self.since.insert((at, ceiling), 0);
            return;
        }
        if !o.auto || ceiling < old || self.balance.city.is_none() {
            return;
        }
        let site = self.location(planner, at, kind);
        for level in old + 1..=ceiling {
            if self.permitted(site, kind, level, self.income(site)) {
                let start = planner
                    .since
                    .get(&(at, level))
                    .copied()
                    .filter(|&step| step != 0)
                    .unwrap_or(planner.step);
                self.since.insert((at, level), start);
            }
        }
    }

    fn ready(&self, planner: &Planner, at: Tile, level: u8) -> bool {
        self.since.get(&(at, level)).is_some_and(|&start| {
            start == 0
                || (planner.step - start >= DAY * zone_growth::DENSITY_HOLD_DAYS as u64
                    && planner.step - planner.born.get(&at).copied().unwrap_or_default()
                        >= DAY * zone_growth::DENSITY_MIN_AGE_DAYS as u64)
        })
    }

    /// Validate the whole footprint before removing even a single filler.
    fn merge(
        &self,
        planner: &Planner,
        rect: Rect,
        kind: ZoneKind,
        level: u8,
        asset: &GrowthAsset,
    ) -> Option<Replacement> {
        let (x, z, w, d) = rect;
        let mut low = i16::MAX;
        let mut high = i16::MIN;
        let mut from = BTreeSet::new();
        let mut old_capacity = 0;
        let mut residents = [0_u64; 3];
        let mut automatic = false;
        for tz in z..z + d {
            for tx in x..x + w {
                let tile = (tx, tz);
                let cell = self.grid.cells.get(&tile)?;
                let (own, ceiling) = zone_of(cell.code)?;
                if own != kind || ceiling < level || cell.blocked || self.cooling(planner, tile) {
                    return None;
                }
                low = low.min(cell.low);
                high = high.max(cell.high);
                let Some(o) = self.grid.occupant(tile) else {
                    continue;
                };
                if o.filler {
                    if !self.free(planner, tile, true) {
                        return None;
                    }
                    continue;
                }
                let at = o.placed.origin;
                if !from.insert(at) {
                    continue;
                }
                if from.len() > zone_growth::DENSITY_MAX_LOTS as usize
                    || !self.ready(planner, at, level)
                    || !footprint(&o.placed)
                        .all(|(a, b)| (x..x + w).contains(&a) && (z..z + d).contains(&b))
                {
                    return None;
                }
                automatic |= self.since[&(at, level)] != 0;
                old_capacity += capacity(planner.asset(&o.placed.asset_id)?, kind);
                if let Some(site) = self.grid.sites.get(&at) {
                    for (total, n) in residents.iter_mut().zip(site.residents) {
                        *total += n;
                    }
                }
            }
        }
        let homes = asset.homes();
        if !self.buildable(rect, low, high)
            || (automatic
                && (capacity(asset, kind) as f64)
                    < old_capacity as f64 * zone_growth::DENSITY_CAPACITY_RATIO)
            || residents
                .into_iter()
                .zip(homes)
                .any(|(n, c)| n > u64::from(c) * population::FIXED_POINT_SCALE as u64)
        {
            return None;
        }
        Some(Replacement {
            from: from.into_iter().collect(),
            to: (x, z),
            capacity: homes,
        })
    }

    pub(super) fn upgrade(&mut self, planner: &Planner, at: Tile) -> bool {
        if !(0..=2).any(|level| self.ready(planner, at, level)) {
            return false;
        }
        let (kind, _) = zone_of(self.grid.cells[&at].code).expect("assessed zone");
        let income = self.income(self.location(planner, at, kind));
        for (index, asset) in planner.assets.iter().enumerate() {
            let Some((own, level)) = asset.building_zone() else {
                continue;
            };
            if own != kind || !self.ready(planner, at, level) || !accepts(asset, income) {
                continue;
            }
            for rotation in 0..4 {
                let (w, d) = asset.oriented(rotation);
                for dz in 0..d {
                    for dx in 0..w {
                        let rect = (at.0 - dx, at.1 - dz, w, d);
                        if !self.access(rect, rotation) {
                            continue;
                        }
                        if let Some(change) = self.merge(planner, rect, kind, level, asset) {
                            self.replacement = Some(change);
                            self.place(planner, index, rect, rotation, false);
                            return true;
                        }
                    }
                }
            }
        }
        true
    }
}
