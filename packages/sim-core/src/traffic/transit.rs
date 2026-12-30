//! Through traffic between regional highway gates at an hourly demand rate.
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

/// One gate that external workers can arrive through and leave by.
#[derive(Clone, Copy)]
pub(super) struct ExternalGate {
    pub(super) entry: usize,
    pub(super) exit: usize,
    pub(super) attractiveness: f64,
}

/// Regional highways have two ends each, so a map never has more gates.
pub(super) const MAX_EXTERNAL_GATES: usize =
    2 * crate::constants::map_generator::REGIONAL_HIGHWAYS_MAX_COUNT as usize;

#[derive(Default)]
pub(super) struct TransitDemand {
    routes: Vec<TransitRoute>,
    next_route: usize,
    /// Gates joined with the city streets in both directions.
    pub(super) external: Vec<ExternalGate>,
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
    fn transit_trip_rate(&self) -> f64 {
        use traffic_constants::transit::*;
        f64::from(LANE_CAPACITY_VPH)
            * f64::from(CAPACITY_SHARE)
            * f64::from(INTENSITY)
            * self.trip_intensity
            * daily_factor(&DAILY_CURVE, self.game_time_seconds)
            / SECONDS_PER_HOUR
    }

    pub(super) fn warm_start_transit(&mut self, regions: &BTreeSet<[i32; 2]>) {
        let rate = self.transit_trip_rate();
        if regions.is_empty() || rate == 0.0 {
            return;
        }
        for index in 0..self.transit.routes.len() {
            let path = self.transit.routes[index].lanes.clone();
            let finish = self.lanes[*path.last().expect("transit exit") as usize].length_meters;
            for (step, position) in self.warm_route_positions(&path, 0.0, finish, rate, regions) {
                let vehicle = vehicle_from_mix(
                    &traffic_constants::transit::EXTERNAL_VEHICLE_MIX,
                    self.random_unit(),
                );
                self.spawn_warm_agent(vehicle, &path, step, position);
            }
        }
    }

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
                        let Some(path) =
                            self.route_planner
                                .find_route(entry, exit, VehicleType::CarA, 0.0)
                        else {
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
        let external = self.external_gates(gates.iter().zip(&gate_lanes).map(
            |(gate, (entries, exits))| (entries.as_slice(), exits.as_slice(), gate.attractiveness),
        ));
        self.transit = TransitDemand {
            routes,
            next_route: 0,
            external,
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
        let credit = self.transit_trip_rate() * traffic_constants::SIMULATION_STEP_SECONDS;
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
            self.speed[slot] = self.desired_speed(slot);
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
        let crate::roads::TrafficNetwork { graph, gates, .. } =
            world.traffic_network(42, false).unwrap();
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
                world.traffic_network(42, false).unwrap();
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
            assert!(
                departures >= 80,
                "morning transit should use the increased base demand"
            );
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
    fn new_active_regions_start_with_seeded_moving_transit_along_real_routes() {
        let world = regional_world();
        let run = || {
            let crate::roads::TrafficNetwork { graph, gates, .. } =
                world.traffic_network(42, false).unwrap();
            let mut sim = TrafficSimulation::new(graph, 42, 256).unwrap();
            sim.set_active_regions([]).unwrap();
            sim.configure_transit(&gates, world.bounds()).unwrap();
            let time = sim.game_time_seconds();
            sim.set_time_scale(0).unwrap();
            sim.set_transit_regions([[0, -1]]).unwrap();
            assert!(sim.active_count() >= 4);
            assert_eq!(sim.game_time_seconds(), time);
            let mut points = Vec::new();
            for slot in 0..sim.capacity {
                if sim.active[slot] {
                    let lane = &sim.lanes[sim.lane_id[slot] as usize];
                    assert_eq!(lane.region, [0, -1]);
                    assert!(sim.speed[slot] > 0.0);
                    assert!(sim.scheduled_trip[slot]);
                    let leader = sim.leader_of_agent[slot];
                    let ahead = if leader == NO_AGENT {
                        sim.across_lane_boundary(
                            sim.lane_id[slot] as usize,
                            lane.length_meters - sim.pos_on_lane[slot],
                            true,
                        )
                    } else {
                        Some((leader, sim.pos_on_lane[leader] - sim.pos_on_lane[slot]))
                    };
                    if let Some((leader, separation)) = ahead {
                        let occupied = (sim.vehicle_type[slot].length_meters()
                            + sim.vehicle_type[leader].length_meters())
                            * 0.5;
                        assert!(
                            separation - occupied
                                >= f64::from(traffic_constants::idm::MINIMUM_GAP_METERS),
                            "warm agents must not overlap across lane boundaries"
                        );
                    }
                    let destination = sim.destination_lane[slot];
                    assert_eq!(sim.routes[slot].last(), Some(&destination));
                    points.push(sample_lane(lane, sim.pos_on_lane[slot]).0);
                }
            }
            assert!(points
                .iter()
                .any(|a| points.iter().any(|b| (a.x - b.x).hypot(a.z - b.z) > 200.0)));
            let ids = sim.next_vehicle_id;
            let frame = sim.interpolated_frame().unwrap();
            sim.set_transit_regions([[0, -1]]).unwrap();
            assert_eq!(
                sim.next_vehicle_id, ids,
                "unchanged view must not repopulate"
            );
            assert_eq!(sim.interpolated_frame().unwrap(), frame);
            let all_regions: BTreeSet<_> = sim.lanes.iter().map(|lane| lane.region).collect();
            sim.set_transit_regions(all_regions).unwrap();
            assert!(
                sim.next_vehicle_id > ids,
                "new regions must be populated too"
            );
            sim.set_active_regions([]).unwrap();
            assert_eq!(sim.active_count(), 0);
            assert_eq!(sim.flow_balance(), [0; 4]);
            sim.set_trip_intensity(0.0).unwrap();
            sim.set_transit_regions([[0, -1]]).unwrap();
            assert_eq!(sim.active_count(), 0);
            frame
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn dense_highway_transit_keeps_flowing_through_diagonals_and_bridges() {
        let world = regional_world();
        let crate::roads::TrafficNetwork { graph, gates, .. } =
            world.traffic_network(42, false).unwrap();
        assert!(graph
            .lanes
            .iter()
            .any(|lane| lane.id.contains("highway/diag")));
        let mut sim = TrafficSimulation::new(graph, 42, 2048).unwrap();
        sim.configure_transit(&gates, world.bounds()).unwrap();
        sim.set_transit_regions((-2..=1).flat_map(|x| (-2..=1).map(move |z| [x, z])))
            .unwrap();
        let mut previous = vec![(0, 0.0); sim.capacity];
        for tick in 0..3000 {
            sim.tick().unwrap();
            for slot in (0..sim.capacity).filter(|&slot| sim.active[slot]) {
                let lane = &sim.lanes[sim.lane_id[slot] as usize].id;
                if let Some((_, gap)) = sim.find_leader(slot) {
                    assert!(gap >= 0.0, "overlap on {lane} at tick {tick}: gap={gap}");
                }
                let (id, speed) = previous[slot];
                assert!(
                    id != sim.vehicle_ids[slot] || speed < 2.0 || sim.speed[slot] >= 2.0,
                    "free-flowing highway vehicle stopped on {lane} at tick {tick}"
                );
                previous[slot] = (sim.vehicle_ids[slot], sim.speed[slot]);
            }
        }
        assert!(sim.active_count() > 50);
    }

    #[test]
    fn free_highway_traffic_crosses_bridges_without_braking() {
        let world = regional_world();
        let crate::roads::TrafficNetwork { graph, gates, .. } =
            world.traffic_network(42, false).unwrap();
        let mut routes = TrafficSimulation::new(graph.clone(), 42, 1).unwrap();
        routes.configure_transit(&gates, world.bounds()).unwrap();
        for route in &routes.transit.routes {
            let mut sim = TrafficSimulation::new(graph.clone(), 42, 1).unwrap();
            sim.set_trip_intensity(0.0).unwrap();
            let path = &route.lanes;
            assert!(
                path.iter().any(|&lane| {
                    sim.lanes[lane as usize]
                        .points
                        .windows(2)
                        .any(|p| p[0].y != p[1].y)
                }),
                "fixture must cross a bridge ramp"
            );
            let slot = sim.initialize_agent(
                VehicleType::CarA,
                path[0] as usize,
                0.0,
                *path.last().unwrap(),
                true,
            );
            sim.routes[slot].extend_from_slice(&path[1..]);
            sim.register_agent_on_lane(slot, path[0] as usize);
            let speed = sim.desired_speed(slot);
            sim.speed[slot] = speed;
            for _ in 0..2000 {
                sim.tick().unwrap();
                if !sim.active[slot] {
                    break;
                }
                assert!(
                    sim.speed[slot] >= speed * 0.99,
                    "unobstructed highway slowed on {}: speed={}, desired={}, maneuvers={}",
                    sim.lanes[sim.lane_id[slot] as usize].id,
                    sim.speed[slot],
                    sim.desired_speed(slot),
                    sim.lane_maneuvers[sim.lane_id[slot] as usize].len(),
                );
            }
            assert!(!sim.active[slot], "vehicle must reach the opposite gate");
        }
    }

    #[test]
    fn external_stream_is_four_times_the_old_base_and_seventy_percent_trucks() {
        let run = |intensity| {
            let graph = LaneGraph {
                lanes: (0..4)
                    .map(|index| GraphLane {
                        id: format!("through-{index}"),
                        road_id: format!("through-{index}"),
                        profile: "highway".into(),
                        lane_type: RoadLaneType::Drive,
                        speed_kmh: 110.0,
                        priority: 3,
                        points: vec![
                            GraphPoint {
                                x: 0.0,
                                y: 0.0,
                                z: f64::from(index) * 4.0,
                            },
                            GraphPoint {
                                x: 10_000.0,
                                y: 0.0,
                                z: f64::from(index) * 4.0,
                            },
                        ],
                        kink45: false,
                        closed: false,
                        region: [0, 0],
                    })
                    .collect(),
                ..LaneGraph::default()
            };
            let mut sim = TrafficSimulation::new(graph, 42, 512).unwrap();
            sim.transit.routes = (0..4)
                .map(|lane| TransitRoute {
                    lanes: vec![lane],
                    entry: Some(0),
                    credit: 0.0,
                })
                .collect();
            sim.set_trip_intensity(intensity).unwrap();
            let mut seen = BTreeSet::new();
            let mut trucks = 0;
            for _ in 0..1800 {
                sim.tick().unwrap();
                for slot in 0..sim.capacity {
                    if sim.active[slot] && seen.insert(sim.vehicle_ids[slot]) {
                        trucks += usize::from(sim.vehicle_type[slot] == VehicleType::Truck);
                    }
                }
            }
            (seen.len(), trucks)
        };
        let (old, _) = run(0.25);
        let (current, trucks) = run(1.0);
        assert!(
            current.abs_diff(4 * old) <= 16,
            "old={old}, current={current}"
        );
        let share = trucks as f64 / current as f64;
        assert!((0.63..=0.77).contains(&share), "truck share={share}");
    }

    #[test]
    fn intensity_scales_transit_departures_and_zero_stops_new_trips_only() {
        let world = regional_world();
        let run = |intensity| {
            let crate::roads::TrafficNetwork { graph, gates, .. } =
                world.traffic_network(42, false).unwrap();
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
        let lower = run(0.25);
        let higher = run(0.5);
        assert!(higher.abs_diff(2 * lower) <= 8);
    }

    #[test]
    fn cutting_a_highway_keeps_its_gates_but_stops_unreachable_departures() {
        let mut world = regional_world();
        let cut: Vec<_> = (-64..64)
            .map(|z| (0, z))
            .chain((-64..64).map(|x| (x, 0)))
            .collect();
        assert!(!world.remove_roads(&cut).unwrap().is_empty());
        let crate::roads::TrafficNetwork { graph, gates, .. } =
            world.traffic_network(42, false).unwrap();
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
