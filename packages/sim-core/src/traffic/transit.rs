use super::*;
use crate::constants::grid;
use crate::regional_highways::RegionalGate;
use crate::roads::lane_id_prefix;
use crate::world::WorldBounds;

const SECONDS_PER_HOUR: f64 = 60.0 * 60.0;

struct TransitRoute {
    lanes: Vec<u32>,
    entry: Option<usize>,
    credit: f64,
}

#[derive(Default)]
pub(super) struct TransitDemand {
    routes: Vec<TransitRoute>,
    next_route: usize,
}

impl TransitDemand {
    pub(super) fn update_entries(&mut self, active: &BTreeSet<[i32; 2]>, lanes: &[SimLane]) {
        for route in &mut self.routes {
            route.entry = route
                .lanes
                .iter()
                .position(|&lane| active.contains(&lanes[lane as usize].region));
        }
    }
}

impl TrafficSimulation {
    pub(crate) fn configure_transit(
        &mut self,
        gates: &[RegionalGate],
        bounds: WorldBounds,
    ) -> Result<Vec<u16>, TrafficError> {
        let tile = f64::from(grid::METERS_PER_TILE);
        let at_border = |point: &GraphPoint| {
            point.x <= f64::from(bounds.min_x) * tile
                || point.x >= (f64::from(bounds.max_x) + 1.0) * tile
                || point.z <= f64::from(bounds.min_z) * tile
                || point.z >= (f64::from(bounds.max_z) + 1.0) * tile
        };
        let lane_ids: BTreeMap<_, _> = self
            .lanes
            .iter()
            .enumerate()
            .filter(|(_, lane)| lane.drivable && !lane.closed)
            .map(|(index, lane)| (lane.id.as_str(), index))
            .collect();
        let indices = |gate: &RegionalGate| {
            let mut entries = Vec::new();
            let mut exits = Vec::new();
            for road in &gate.roads {
                let prefix = lane_id_prefix(road);
                for (_, &index) in lane_ids
                    .range(prefix.as_str()..)
                    .take_while(|(id, _)| id.starts_with(&prefix))
                {
                    let lane = &self.lanes[index];
                    if at_border(&lane.points[0]) {
                        entries.push(index);
                    }

                    if at_border(lane.points.last().expect("validated lane geometry")) {
                        exits.push(index);
                    }
                }
            }
            (entries, exits)
        };
        let gate_lanes: Vec<_> = gates.iter().map(indices).collect();
        let mut routes = Vec::new();
        let mut disconnected = BTreeSet::new();
        for (index, gate) in gates.iter().enumerate() {
            let mut disconnected_entry = gate_lanes[index].0.is_empty();
            for &entry in &gate_lanes[index].0 {
                let mut best: Option<(f64, Vec<u32>)> = None;
                for (target, other) in gates.iter().enumerate() {
                    if index == target || gate.regional_id != other.regional_id {
                        continue;
                    }
                    for &exit in &gate_lanes[target].1 {
                        let Some(path) = self.route_planner.find_route(
                            &self.lanes,
                            &self.next_lanes,
                            &self.lateral_lanes,
                            &self.lane_maneuvers,
                            &self.maneuvers,
                            entry,
                            exit,
                            VehicleType::CarA,
                            0.0,
                        ) else {
                            continue;
                        };
                        let cost = self.route_planner.path_cost(
                            &self.lanes,
                            &self.next_lanes,
                            &self.lateral_lanes,
                            &self.lane_maneuvers,
                            &self.maneuvers,
                            &path,
                            VehicleType::CarA,
                            0.0,
                        );
                        if best.as_ref().is_none_or(|(previous, _)| cost < *previous) {
                            best = Some((cost, path));
                        }
                    }
                }
                if let Some((_, lanes)) = best {
                    routes.push(TransitRoute {
                        lanes,
                        entry: None,
                        credit: 0.0,
                    });
                } else {
                    disconnected_entry = true;
                }
            }
            if disconnected_entry {
                disconnected.insert(gate.regional_id);
            }
        }
        self.transit = TransitDemand {
            routes,
            next_route: 0,
        };
        self.transit
            .update_entries(&self.active_regions, &self.lanes);
        Ok(disconnected.into_iter().collect())
    }

    pub(super) fn spawn_transit_trips(&mut self, budget: &mut i32) {
        use traffic_constants::transit::*;
        let count = self.transit.routes.len();
        if self.trip_intensity == 0.0 {
            for route in &mut self.transit.routes {
                route.credit = 0.0;
            }
            return;
        }
        if count == 0 || self.free_slots.is_empty() {
            return;
        }
        let daily_factor = daily_factor(&DAILY_CURVE, self.game_time_seconds);
        let credit = f64::from(LANE_CAPACITY_VPH)
            * CAPACITY_SHARE
            * f64::from(INTENSITY)
            * self.trip_intensity
            * daily_factor
            * traffic_constants::SIMULATION_STEP_SECONDS
            / SECONDS_PER_HOUR;
        for route in &mut self.transit.routes {
            if route.entry.is_some() {
                // Keep at most one waiting departure per lane, not a burst after a jam.
                route.credit = (route.credit + credit).min(1.0);
            }
        }
        for _ in 0..count {
            let index = self.transit.next_route;
            self.transit.next_route = (index + 1) % count;
            let route = &self.transit.routes[index];
            let Some(entry) = route.entry.filter(|_| route.credit >= 1.0) else {
                continue;
            };
            let lane = route.lanes[entry] as usize;
            if !self.lane_available(lane as u32) || !self.has_spawn_gap(lane, 0.0) {
                continue;
            }
            let destination = *route.lanes.last().expect("transit route contains its exit");
            let vehicle = vehicle_from_mix(&EXTERNAL_VEHICLE_MIX, self.random_unit());
            let slot = self.initialize_agent(vehicle, lane, 0.0, destination, true);
            self.routes[slot].clear();
            self.routes[slot].extend_from_slice(&self.transit.routes[index].lanes[entry..]);
            self.register_agent_on_lane(slot, lane);
            self.transit.routes[index].credit = 0.0;
            *budget -= 1;
            if *budget == 0 || self.free_slots.is_empty() {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{ChunkWorld, GeneratedSource};

    fn regional_world() -> ChunkWorld<GeneratedSource> {
        let playable = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let bounds = playable.with_fog_ring().unwrap();
        let source = GeneratedSource::new(42, bounds, "river-valley", 0).unwrap();
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        crate::regional_highways::generate(&mut world, 42, 1, playable, 0).unwrap();
        world.set_editable_bounds(playable);
        world
    }

    #[test]
    fn regional_gate_departures_are_bidirectional_bounded_and_seeded() {
        let world = regional_world();
        let crate::roads::TrafficNetwork { graph, gates, .. } = world.traffic_network(42).unwrap();
        assert_eq!(gates.len(), 2);
        let mut sim = TrafficSimulation::new(graph, 42, 128).unwrap();
        assert!(sim
            .configure_transit(&gates, world.bounds())
            .unwrap()
            .is_empty());
        let routes = &sim.transit.routes;
        assert_eq!(routes.len(), 4);
        let start = |route: &TransitRoute| &sim.lanes[route.lanes[0] as usize].id;
        let end = |route: &TransitRoute| &sim.lanes[*route.lanes.last().unwrap() as usize].id;
        for (from, to) in [(&gates[0], &gates[1]), (&gates[1], &gates[0])] {
            assert_eq!(
                routes
                    .iter()
                    .filter(|route| {
                        from.roads
                            .iter()
                            .any(|road| start(route).starts_with(&lane_id_prefix(road)))
                            && to
                                .roads
                                .iter()
                                .any(|road| end(route).starts_with(&lane_id_prefix(road)))
                    })
                    .count(),
                2,
            );
        }
        let run = |seed| {
            let crate::roads::TrafficNetwork { graph, gates, .. } =
                world.traffic_network(42).unwrap();
            let mut sim = TrafficSimulation::new(graph, seed, 128).unwrap();
            sim.configure_transit(&gates, world.bounds()).unwrap();
            sim.set_active_regions([[0, -1]]).unwrap();
            assert!(sim
                .transit
                .routes
                .iter()
                .all(|route| route.entry.is_some_and(|entry| entry > 0)));
            sim.advance(60.0, [0.0; 3]).unwrap();
            let departures = sim.next_vehicle_id - 1;
            // At midnight each lane starts at 180 vehicles/hour, falling to 157.5 by 01:00.
            assert_eq!(departures, 8);
            assert!(sim.active_count() > 0);
            let frame = sim.frame(1.0).unwrap();
            sim.set_active_regions([]).unwrap();
            sim.advance(60.0, [0.0; 3]).unwrap();
            assert_eq!(sim.active_count(), 0);
            assert_eq!(sim.next_vehicle_id - 1, departures);
            assert!(sim.flow_balance().iter().all(|&balance| balance == 0));
            frame
        };
        assert_eq!(run(42), run(42));
    }

    #[test]
    fn intensity_scales_transit_departures_and_zero_stops_new_trips_only() {
        let world = regional_world();
        let run = |intensity| {
            let crate::roads::TrafficNetwork { graph, gates, .. } =
                world.traffic_network(42).unwrap();
            let mut sim = TrafficSimulation::new(graph, 42, 256).unwrap();
            sim.configure_transit(&gates, world.bounds()).unwrap();
            sim.set_trip_intensity(intensity).unwrap();
            sim.advance(60.0, [0.0; 3]).unwrap();
            let departures = sim.next_vehicle_id - 1;
            sim.set_trip_intensity(0.0).unwrap();
            let active = sim.active_count();
            sim.tick().unwrap();
            assert_eq!(sim.next_vehicle_id - 1, departures);
            assert!(sim.active_count() <= active);
            departures
        };
        assert_eq!(run(0.0), 0);
        assert!(run(2.0) >= 2 * run(1.0));
    }

    #[test]
    fn cutting_a_highway_keeps_its_gates_but_stops_unreachable_departures() {
        let mut world = regional_world();
        let cut: Vec<_> = (-64..64)
            .map(|z| (0, z))
            .chain((-64..64).map(|x| (x, 0)))
            .collect();
        assert!(!world.remove_roads(&cut).unwrap().is_empty());
        let crate::roads::TrafficNetwork { graph, gates, .. } = world.traffic_network(42).unwrap();
        assert_eq!(gates.len(), 2);
        let mut sim = TrafficSimulation::new(graph, 42, 128).unwrap();
        assert_eq!(
            sim.configure_transit(&gates, world.bounds()).unwrap(),
            vec![1]
        );
        sim.advance(60.0, [0.0; 3]).unwrap();
        assert_eq!(sim.active_count(), 0);
    }
}
