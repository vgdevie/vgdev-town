//! Matched commutes against a real road graph.
use super::*;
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
