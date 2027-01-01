//! A temporary trip destination, never inserted into the city or its history.
use super::*;
use crate::{growth::GrowthAsset, traffic::cell_of};
use serde_json::{json, Value};

struct PreviewRoads<'a> {
    traffic: &'a TrafficSimulation,
    origin: Key,
    lane: Option<usize>,
}
impl CityRoads for PreviewRoads<'_> {
    fn linked(&self, key: Key) -> bool {
        key == self.origin || self.traffic.home_linked(key)
    }
    fn driving_seconds(&self, home: Key, job: Key) -> Option<f64> {
        if job == self.origin {
            self.traffic.forecast_seconds(home, self.lane?)
        } else {
            self.traffic.driving_seconds(home, job)
        }
    }
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub(crate) fn placement_forecast(
        &self,
        id: &str,
        origin: Key,
        rotation: u8,
        traffic: Option<&TrafficSimulation>,
    ) -> Result<Value, WorldError> {
        let Some(asset) = self.growth_asset(id) else {
            return Ok(Value::Null);
        };
        let site = self.forecast_site(origin, asset.oriented(rotation), id)?;
        if site.road.is_none() {
            return Ok(json!({"kind":"noRoad"}));
        }
        let (Some(traffic), Some(population)) = (traffic, self.population.as_ref()) else {
            return Ok(Value::Null);
        };
        // A road may already exist before the first trip builds the lane graph.
        let lane = traffic.forecast_lane(&site);
        Ok(population.forecast(
            asset,
            origin,
            &PreviewRoads {
                traffic,
                origin,
                lane,
            },
        ))
    }
}

impl Population {
    pub(super) fn forecast<R: CityRoads>(
        &self,
        asset: &GrowthAsset,
        origin: Key,
        roads: &R,
    ) -> Value {
        // First applicable provider wins: a school is also an employer.
        type Provider<R> = fn(&Population, &GrowthAsset, Key, &R) -> Option<Value>;
        let providers: [Provider<R>; 3] = [
            |city, asset, origin, roads| {
                asset
                    .study_level()
                    .map(|level| city.forecast_study(origin, level, asset.students, roads))
            },
            |city, asset, origin, roads| {
                (asset.homes() != [0; 3]).then(|| city.forecast_job(origin, roads))
            },
            |city, asset, origin, roads| {
                (asset.workplaces() != [0; 3]).then(|| city.forecast_workers(origin, roads))
            },
        ];
        providers
            .iter()
            .find_map(|predict| predict(self, asset, origin, roads))
            .unwrap_or(Value::Null)
    }

    fn forecast_job(&self, origin: Key, roads: &impl CityRoads) -> Value {
        let best = self
            .buildings
            .iter()
            .filter_map(|(&key, b)| {
                let occupied = self.work_at(key)?.occupied;
                if !b
                    .jobs
                    .iter()
                    .zip(occupied)
                    .any(|(&jobs, taken)| jobs > taken)
                    || !roads.linked(key)
                {
                    return None;
                }
                let (seconds, estimated) = work::travel(roads, origin, key);
                Some((commute_minutes(seconds).round() as u32, estimated))
            })
            .min();
        best.map_or(
            Value::Null,
            |(minutes, estimated)| json!({"kind":"job","minutes":minutes,"estimated":estimated}),
        )
    }
    fn forecast_workers(&self, origin: Key, roads: &impl CityRoads) -> Value {
        let mut estimated = false;
        let mut workers = 0u64;
        for (&key, b) in &self.buildings {
            if !b.is_house() || !roads.linked(key) {
                continue;
            }
            let Some(w) = self.work_at(key) else { continue };
            let free = w.workers.saturating_sub(w.employed);
            if free == 0 {
                continue;
            }
            let (seconds, estimate) = work::travel(roads, key, origin);
            if commute_minutes(seconds) <= f64::from(config::COMMUTE_FULL_MINUTES) {
                workers += u64::from(free);
                estimated |= estimate;
            }
        }
        json!({"kind":"workers","workers":workers,"estimated":estimated})
    }

    fn forecast_study(
        &self,
        origin: Key,
        level: usize,
        capacity: u32,
        roads: &impl CityRoads,
    ) -> Value {
        let mut active = self.levels;
        active[level] = true;
        let mut study = study::Study::new(active);
        let mut homes = BTreeMap::new();
        let mut added = false;
        for (&key, b) in &self.buildings {
            if !roads.linked(key) {
                continue;
            }
            if !added && key > origin {
                study.add_seats(origin, level, capacity);
                added = true;
            }
            if b.is_house() {
                homes.entry(cell_of(key)).or_insert(key);
            }
            study.gather(key, b);
        }
        if !added {
            study.add_seats(origin, level, capacity);
        }
        let mut routes = study::Routes::default();
        for _ in 0..config::MATCH_ROUNDS {
            for &home in homes.values() {
                study.round(home, roads, None, false);
            }
            for &home in homes.values() {
                study.round(home, roads, Some(&mut routes), false);
            }
            study.finish_round();
        }
        let mut estimated = false;
        let mut count = 0.0;
        let mut served = std::collections::BTreeSet::new();
        if let Some(flows) = routes.reverse.get(&(cell_of(origin), level)) {
            for &(cell, _, students) in flows {
                let (seconds, estimate) = work::travel(roads, homes[&cell], origin);
                estimated |= estimate;
                if students > 0.0
                    && commute_minutes(seconds) <= f64::from(config::STUDY_FULL_MINUTES)
                {
                    count += students;
                    served.insert(cell);
                }
            }
        }
        let origins: Vec<_> = self
            .buildings
            .iter()
            .filter_map(|(&key, b)| {
                (b.is_house()
                    && b.occupants_units() > 0
                    && served.contains(&cell_of(key))
                    && roads.linked(key))
                .then_some(key)
            })
            .collect();
        json!({"kind":"study","students":(count*study.share(origin,level,capacity)).round() as u32,"estimated":estimated,"homes":origins})
    }
}
