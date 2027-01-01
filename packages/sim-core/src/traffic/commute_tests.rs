//! Matched commutes against a real road graph.
use super::*;
use crate::constants::grid;
use crate::growth::GrowthAsset;
use crate::roads::{RoadHeightMode, TrafficNetwork};
use crate::world::{ChunkWorld, FlatSource, WorldBounds};

/// Flats on the west of a long street and a factory far to the east.
fn town() -> ChunkWorld<FlatSource> {
    let mut world = ChunkWorld::new(
        WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        },
        FlatSource::new().unwrap(),
    )
    .unwrap();
    let assets: Vec<GrowthAsset> = serde_json::from_str(
        r#"[
            {"id":"test:b/flats","category":"residential/medium","footprint":[2,2],
             "tripProfile":{"residents":8},"homesByIncome":[0,8,0]},
            {"id":"test:b/factory","category":"industrial/light","footprint":[2,2],
             "tripProfile":{"jobs":24},"jobsByIncome":[0,24,0]}
        ]"#,
    )
    .unwrap();
    world.set_growth_catalog(assets);
    world
        .build_road_path(&[(-40, 0), (40, 0)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    for (name, x) in [
        ("flats", -38),
        ("flats", -35),
        ("flats", -32),
        ("factory", 30_i32),
    ] {
        for (dx, dz) in [(-1, -1), (2, 2)] {
            world
                .get((x + dx).div_euclid(16), i32::div_euclid(1 + dz, 16))
                .unwrap();
        }
        world
            .place_building(&format!("test:b/{name}"), (2, 2), (x, 1), 0)
            .unwrap();
    }
    world.enable_population(None).unwrap();
    world
}

fn simulation(world: &ChunkWorld<FlatSource>) -> TrafficSimulation {
    let TrafficNetwork { graph, sites, .. } = world.traffic_network(7, false).unwrap();
    let mut sim = TrafficSimulation::new(graph, 7, 128).unwrap();
    sim.set_active_regions([]).unwrap();
    sim.configure_city_trips(sites);
    sim
}

fn match_workers(world: &mut ChunkWorld<FlatSource>, sim: &mut TrafficSimulation) {
    while world.serve_population(sim).unwrap() {}
}

fn rematch(world: &mut ChunkWorld<FlatSource>, sim: &mut TrafficSimulation) {
    world.hand_commute_to(sim);
    match_workers(world, sim);
}

const FACTORY: (i32, i32) = (30, 1);
const HOME: (i32, i32) = (-38, 1);

#[test]
fn a_jam_lengthens_the_way_to_work() {
    let mut world = town();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    // No tree has been built yet: the distance gives an estimate.
    assert!(world.building_work(HOME).unwrap().estimated);
    sim.build_route_trees();
    rematch(&mut world, &mut sim);
    let free = world.building_work(HOME).unwrap();
    assert!(!free.estimated && free.commute_seconds > 0.0, "{free:?}");

    for lane in &mut sim.lanes {
        lane.congestion_speed_ratio = 0.2;
    }
    assert!(sim.route_planner.update_weights(&sim.lanes));
    sim.build_route_trees();
    rematch(&mut world, &mut sim);
    let jammed = world.building_work(HOME).unwrap();
    assert!(
        jammed.commute_seconds > free.commute_seconds * 1.5,
        "{free:?} {jammed:?}"
    );
}

#[test]
fn a_broken_road_frees_the_jobs_behind_it() {
    let mut world = town();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    assert!(world.building_work(FACTORY).unwrap().occupied[1] > 0);

    world.remove_roads(&[(10, 0)]).unwrap();
    let mut sim = simulation(&world);
    rematch(&mut world, &mut sim);
    assert_eq!(world.building_work(FACTORY).unwrap().occupied, [0; 3]);
    assert_eq!(world.building_work(HOME).unwrap().employed, 0);
}

#[test]
fn a_day_of_commutes_matches_the_matching() {
    let mut world = town();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    let employed: u64 = [-38, -35, -32]
        .iter()
        .map(|&x| u64::from(world.building_work((x, 1)).unwrap().employed))
        .sum();
    assert!(employed >= 5, "{employed}");
    let taken = world.building_work(FACTORY).unwrap().occupied[1];
    assert!(taken > 0);

    sim.game_time_seconds = 0.0;
    let day = f64::from(traffic_constants::GAME_DAY_SECONDS);
    let mut left = 0.0;
    while left < day {
        sim.advance(1.0, [0.0; 3]).unwrap();
        left += 1.0;
    }
    let (mut out, mut back) = (0, 0);
    for zone in &sim.city.zones {
        if zone.capacity.residents > 0 {
            out += zone.departed;
        } else {
            back += zone.departed;
        }
    }
    let slack = (employed as f64 * 0.05).ceil() as u64;
    assert!(out.abs_diff(employed) <= slack, "{out} of {employed}");
    assert!(back.abs_diff(out) <= slack, "{back} back of {out}");
}

#[test]
fn close_neighbours_walk_without_a_vehicle() {
    let mut world = town();
    world.remove_building(FACTORY.0, FACTORY.1).unwrap();
    world
        .place_building("test:b/factory", (2, 2), (-28, 1), 0)
        .unwrap();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    sim.game_time_seconds = 0.0;
    for _ in 0..traffic_constants::GAME_DAY_SECONDS {
        sim.advance(1.0, [0.0; 3]).unwrap();
        assert_eq!(sim.active_count(), 0);
    }
    assert!(sim.city.walked > 0);
}

/// A gate at one end of the street: into the city and out of it.
fn gate_at(sim: &TrafficSimulation, x: f64) -> ExternalGate {
    let off = |point: &GraphPoint| (point.x - x * f64::from(grid::METERS_PER_TILE)).abs();
    let closest = |entry: bool| {
        (0..sim.lanes.len())
            .filter(|&lane| sim.lanes[lane].drivable)
            .min_by(|&a, &b| {
                let distance = |lane: usize| {
                    let points = &sim.lanes[lane].points;
                    off(&points[if entry { 0 } else { points.len() - 1 }])
                };
                distance(a).total_cmp(&distance(b))
            })
            .expect("lane")
    };
    ExternalGate {
        entry: closest(true),
        exit: closest(false),
        attractiveness: 1.0,
    }
}

/// Runs a day in which outsiders may use both ends of the street; returns the
/// most of them there ever were in the city.
fn day_of_outsiders(sim: &mut TrafficSimulation) -> u32 {
    let mut most = 0;
    sim.game_time_seconds = 0.0;
    for _ in 0..traffic_constants::GAME_DAY_SECONDS {
        sim.advance(1.0, [0.0; 3]).unwrap();
        most = most.max(sim.city.external_total);
        for (slot, trip) in sim.city.in_flight.iter().enumerate() {
            if let Some(trip) = trip.filter(|trip| trip.purpose == Purpose::ExternalBack) {
                let gate = sim.transit.external[usize::from(trip.gate)];
                assert_eq!(sim.destination_lane[slot] as usize, gate.exit);
            }
        }
    }
    most
}

fn outsiders(taken: u32, gates: bool) -> (TrafficSimulation, u32) {
    let mut world = town();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    if gates {
        sim.transit.external = vec![gate_at(&sim, -40.0), gate_at(&sim, 40.0)];
    }
    // The factory has 24 jobs: at most 7 of them may go to outsiders.
    sim.set_work_plan(FACTORY, 0, taken);
    let sites = world.current_trip_sites().unwrap();
    sim.configure_city_trips(sites);
    let most = day_of_outsiders(&mut sim);
    (sim, most)
}

#[test]
fn outsiders_take_the_jobs_that_residents_leave() {
    let (sim, most) = outsiders(21, true);
    assert_eq!(most, 3);
    assert_eq!(sim.city.external_total, 0, "everyone went home");
    let factory = sim.city.building_zone(FACTORY).unwrap();
    assert_eq!(sim.city.zones[factory].external_present(), 0);
}

#[test]
fn outsiders_stay_below_their_share_of_all_jobs() {
    assert_eq!(outsiders(0, true).1, 7);
}

#[test]
fn outsiders_go_home_after_residents_take_the_jobs_back() {
    let mut world = town();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    sim.transit.external = vec![gate_at(&sim, -40.0)];
    sim.set_work_plan(FACTORY, 0, 0);
    sim.configure_city_trips(world.current_trip_sites().unwrap());
    sim.game_time_seconds = 0.0;
    for _ in 0..traffic_constants::GAME_DAY_SECONDS / 2 {
        sim.advance(1.0, [0.0; 3]).unwrap();
    }
    assert!(sim.city.external_total > 0);
    sim.set_work_plan(FACTORY, 0, 24);
    for _ in 0..traffic_constants::GAME_DAY_SECONDS / 2 {
        sim.advance(1.0, [0.0; 3]).unwrap();
    }
    assert_eq!(sim.city.external_total, 0);
}

#[test]
fn without_a_gate_nobody_comes_from_outside() {
    let (sim, most) = outsiders(0, false);
    assert_eq!(most, 0);
    assert!(sim
        .city
        .departures
        .iter()
        .all(|departure| !departure.purpose.is_external()));
}

#[test]
fn gates_need_streets_in_both_directions() {
    let world = town();
    let sim = simulation(&world);
    let near = gate_at(&sim, -40.0);
    let found = sim.external_gates(std::iter::once((&[near.entry][..], &[near.exit][..], 1.0)));
    assert_eq!(found.len(), 1);
    assert!(sim
        .external_gates(std::iter::once((&[near.entry][..], &[][..], 1.0)))
        .is_empty());
}

#[test]
fn outsiders_leave_with_their_demolished_workplace() {
    let mut world = town();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    sim.transit.external = vec![gate_at(&sim, -40.0)];
    sim.set_work_plan(FACTORY, 0, 0);
    sim.configure_city_trips(world.current_trip_sites().unwrap());
    sim.game_time_seconds = 0.0;
    for _ in 0..traffic_constants::GAME_DAY_SECONDS / 2 {
        sim.advance(1.0, [0.0; 3]).unwrap();
    }
    assert!(sim.city.external_total > 0);
    world.remove_building(FACTORY.0, FACTORY.1).unwrap();
    sim.configure_city_trips(world.current_trip_sites().unwrap());
    for _ in 0..traffic_constants::GAME_DAY_SECONDS / 2 {
        sim.advance(1.0, [0.0; 3]).unwrap();
    }
    assert_eq!(sim.city.external_total, 0);
}

#[test]
fn a_new_shortcut_improves_satisfaction_within_two_days() {
    use crate::constants::population::CYCLE_SECONDS;
    let mut world = town();
    world.remove_roads(&[(0, 0)]).unwrap();
    for edge in [
        [(-20, 0), (-20, -50)],
        [(-20, -50), (20, -50)],
        [(20, -50), (20, 0)],
    ] {
        world
            .build_road_path(&edge, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
    }
    let observe = |world: &mut ChunkWorld<FlatSource>| {
        let mut sim = simulation(world);
        sim.build_route_trees();
        rematch(world, &mut sim);
        let work = world.building_work(HOME).unwrap();
        assert!(!work.estimated && work.employed > 0, "{work:?}");
        let initial = world.building_ratings(HOME).unwrap()[1].shown;
        for _ in 0..2 * traffic_constants::GAME_DAY_SECONDS / CYCLE_SECONDS {
            world.advance_population(f64::from(CYCLE_SECONDS));
            match_workers(world, &mut sim);
        }
        let rating = world.building_ratings(HOME).unwrap()[1].shown;
        assert!((rating - initial).abs() <= 40.0 + 1e-8);
        (work.commute_seconds, rating)
    };
    let before = observe(&mut world);
    world
        .build_road_path(&[(-1, 0), (1, 0)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    let after = observe(&mut world);
    assert!(
        after.0 < before.0 && after.1 > before.1,
        "{before:?} {after:?}"
    );
}

#[test]
fn education_uses_assignments_not_visitor_capacity_and_returns_in_the_afternoon() {
    let mut world = town();
    world.remove_building(FACTORY.0, FACTORY.1).unwrap();
    let mut assets = world.growth_assets().to_vec();
    let mut school = GrowthAsset {
        id: "test:b/school".into(),
        category: "civic/education/school".into(),
        approved: true,
        students: 3,
        footprint: [2, 2],
        ..GrowthAsset::default()
    };
    school.trip_profile.visitors = 900;
    assets.push(school);
    world.set_growth_catalog(assets);
    world
        .place_building("test:b/school", (2, 2), (-28, 1), 0)
        .unwrap();
    world.enable_population(None).unwrap();
    let mut sim = simulation(&world);
    match_workers(&mut world, &mut sim);
    let at = sim.city.building_zone((-28, 1)).unwrap();
    assert_eq!(sim.city.zones[at].capacity.visitors, 0);
    assert_eq!(sim.city.zones[at].enrolled, 3);
    sim.game_time_seconds = 0.0;
    for _ in 0..traffic_constants::GAME_DAY_SECONDS / 2 {
        sim.advance(1.0, [0.0; 3]).unwrap();
    }
    assert_eq!(sim.city.zones[at].at_study, 3);
    for _ in 0..traffic_constants::GAME_DAY_SECONDS / 2 {
        sim.advance(1.0, [0.0; 3]).unwrap();
    }
    assert_eq!(sim.city.zones[at].at_study, 0);
    assert_eq!(sim.city.walked, 6);
    assert!(sim.city.zones.iter().all(|z| z.studying == 0));
}
