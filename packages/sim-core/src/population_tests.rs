use super::*;
use crate::growth::GrowthAsset;
use crate::roads::{RoadHeightMode, TripSourceId};
use crate::world::{FlatSource, WorldBounds};

const HOUSE_UNITS: u32 = 8 * UNIT;

fn assets() -> Vec<GrowthAsset> {
    serde_json::from_str(
        r#"[
            {"id":"test:b/house","category":"residential/low","footprint":[2,2],
             "tripProfile":{"residents":8}},
            {"id":"test:b/flats","category":"residential/medium","footprint":[2,2],
             "tripProfile":{"residents":8},"homesByIncome":[8,8,8]},
            {"id":"test:b/factory","category":"industrial/light","footprint":[2,2],
             "tripProfile":{"jobs":6},"jobsByIncome":[0,6,0]},
            {"id":"test:b/hut","category":"residential/low","footprint":[1,1],
             "tripProfile":{"residents":1}}
        ]"#,
    )
    .unwrap()
}

/// A street along `z = 0`.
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
    world.set_growth_catalog(assets());
    world
        .build_road_path(&[(-40, 0), (40, 0)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    world
}

fn place(world: &mut ChunkWorld<FlatSource>, name: &str, x: i32, z: i32) {
    let size = if name == "hut" { (1, 1) } else { (2, 2) };
    for (dx, dz) in [(-1, -1), (-1, 2), (2, -1), (2, 2)] {
        world
            .get((x + dx).div_euclid(16), (z + dz).div_euclid(16))
            .unwrap();
    }
    world
        .place_building(&format!("test:b/{name}"), size, (x, z), 0)
        .unwrap();
}

fn population(world: &ChunkWorld<FlatSource>) -> &Population {
    world.population.as_ref().unwrap()
}

fn units(world: &ChunkWorld<FlatSource>, income: usize) -> u64 {
    let state = population(world);
    state
        .buildings
        .values()
        .map(|building| u64::from(building.total(income)))
        .sum::<u64>()
        + state.pool[income]
            .iter()
            .map(|&count| u64::from(count))
            .sum::<u64>()
}

fn residents(world: &ChunkWorld<FlatSource>) -> u64 {
    (0..INCOMES).map(|income| units(world, income)).sum()
}

/// Runs `cycles` cycles in portions of `limit` buildings.
fn run(world: &mut ChunkWorld<FlatSource>, cycles: u32, limit: usize, linked: fn(Key) -> bool) {
    world.sync_population().unwrap();
    let state = world.population.as_mut().unwrap();
    for _ in 0..cycles {
        state.advance(f64::from(config::CYCLE_SECONDS));
        while state.has_work() {
            state.step(limit, linked);
        }
    }
}

fn all(_: Key) -> bool {
    true
}

#[test]
fn people_arrive_gradually_until_the_starter_homes_are_full() {
    let mut world = town();
    assert!(world.enable_population(None).unwrap());
    place(&mut world, "house", -8, 1);
    run(&mut world, 1, 64, all);
    let first = residents(&world);
    assert!(first > 0 && first < u64::from(UNIT), "{first}");
    run(&mut world, cycles_per_day() as u32, 64, all);
    let day = residents(&world);
    assert!(day > first && day < u64::from(HOUSE_UNITS), "{day}");
    run(&mut world, 60 * cycles_per_day() as u32, 64, all);
    assert_eq!(residents(&world), u64::from(HOUSE_UNITS));
    assert_eq!(world.city_summary().unwrap().population, 8);
    assert_eq!(world.city_summary().unwrap().free_housing, [0; 3]);
}

#[test]
fn houses_without_a_road_stay_empty_and_the_rich_wait_for_a_better_rating() {
    let mut world = town();
    world.enable_population(None).unwrap();
    place(&mut world, "flats", -8, 1);
    place(&mut world, "flats", 8, 20);
    run(&mut world, 5 * cycles_per_day() as u32, 64, |(_, z)| z == 1);
    let state = population(&world);
    assert_eq!(state.occupants((8, 20), "test:b/flats"), 0);
    assert!(units(&world, 0) > 0 && units(&world, 1) > 0);
    assert_eq!(units(&world, 2), 0);
}

#[test]
fn past_the_starter_population_only_free_jobs_bring_people() {
    let arrivals = |factories: i32| {
        let mut world = town();
        world.enable_population(None).unwrap();
        for index in 0..30 {
            place(&mut world, "house", -40 + index * 2, 1);
        }
        for index in 0..factories {
            place(&mut world, "factory", -40 + index * 2, -2);
        }
        world.sync_population().unwrap();
        let state = world.population.as_mut().unwrap();
        for building in state.buildings.values_mut().filter(|b| b.is_house()) {
            building.residents[1][0] = 7 * UNIT;
        }
        let before = residents(&world);
        run(&mut world, cycles_per_day() as u32, 64, all);
        residents(&world) - before
    };
    assert_eq!(arrivals(0), 0);
    assert!(arrivals(25) > 0);
}

#[test]
fn the_result_does_not_depend_on_the_portion_size() {
    let play = |limit: usize| {
        let mut world = town();
        world.enable_population(None).unwrap();
        for x in 0..20 {
            place(&mut world, "flats", -40 + x * 3, 1);
            place(&mut world, "factory", -40 + x * 3, -2);
        }
        run(&mut world, 3 * cycles_per_day() as u32, limit, all);
        world.remove_building(-40, 1).unwrap();
        world.remove_building(-34, 1).unwrap();
        run(&mut world, 100, limit, all);
        world.export_population().unwrap().unwrap()
    };
    let whole = play(1000);
    assert_eq!(play(1), whole);
    assert_eq!(play(7), whole);
}

#[test]
fn fractions_add_up_to_the_last_resident_of_a_hut() {
    let mut world = town();
    world.enable_population(None).unwrap();
    place(&mut world, "hut", -8, 1);
    run(&mut world, 1, 64, all);
    let first = residents(&world);
    assert!(first > 0 && first < u64::from(UNIT / 2), "{first}");
    assert_eq!(population(&world).occupants((-8, 1), "test:b/hut"), 0);
    run(&mut world, 30 * cycles_per_day() as u32, 64, all);
    assert_eq!(residents(&world), u64::from(UNIT));
    assert_eq!(population(&world).occupants((-8, 1), "test:b/hut"), 1);
}

#[test]
fn demolition_moves_residents_to_free_housing_and_the_rest_leave() {
    let mut world = town();
    for x in [-20, -8, 8] {
        place(&mut world, "house", x, 1);
    }
    world.enable_population(None).unwrap();
    let each = (f64::from(HOUSE_UNITS) * config::LEGACY_OCCUPANCY).floor() as u64;
    assert_eq!(residents(&world), 3 * each);
    let free = 2 * (u64::from(HOUSE_UNITS) - each);
    world.remove_building(-20, 1).unwrap();
    world.sync_population().unwrap();
    assert_eq!(residents(&world), 3 * each);
    let state = world.population.as_mut().unwrap();
    while !state.pool_is_empty() {
        state.step(1, all);
    }
    assert_eq!(residents(&world), 2 * each + free.min(each));
    assert!(!world.take_population_changes().is_empty());
}

#[test]
fn the_saved_city_comes_back_and_a_demolished_house_is_skipped() {
    let mut world = town();
    world.enable_population(None).unwrap();
    place(&mut world, "flats", -8, 1);
    place(&mut world, "house", 8, 1);
    run(&mut world, 200, 64, all);
    let saved = world.export_population().unwrap().unwrap();
    let before = residents(&world);
    assert!(world.enable_population(Some(&saved)).unwrap());
    assert_eq!(residents(&world), before);
    assert_eq!(world.export_population().unwrap().unwrap(), saved);

    world.remove_building(8, 1).unwrap();
    assert!(world.enable_population(Some(&saved)).unwrap());
    assert!(residents(&world) < before);
}

#[test]
fn an_older_city_starts_four_fifths_full() {
    let mut world = town();
    place(&mut world, "house", -8, 1);
    assert!(world.enable_population(None).unwrap());
    let summary = world.city_summary().unwrap();
    assert_eq!(summary.population, 6);
    assert_eq!(summary.free_housing, [0, 2, 0]);
}

#[test]
fn a_damaged_or_unknown_file_falls_back_to_the_older_city_rule() {
    let mut world = town();
    place(&mut world, "house", -8, 1);
    world.enable_population(None).unwrap();
    let saved = world.export_population().unwrap().unwrap();

    let mut damaged = saved.clone();
    damaged[40] ^= 1;
    let mut unknown = saved[..saved.len() - 8].to_vec();
    unknown[4] = 2;
    unknown.extend_from_slice(&checksum(&unknown).to_le_bytes());
    for bytes in [&damaged[..], &unknown, &saved[..10], &[]] {
        assert!(!world.enable_population(Some(bytes)).unwrap());
        assert_eq!(world.city_summary().unwrap().population, 6);
    }
}

#[test]
fn a_poor_rating_empties_houses_only_after_two_days() {
    let mut world = town();
    place(&mut world, "house", -8, 1);
    world.enable_population(None).unwrap();
    let before = residents(&world);
    world.population.as_mut().unwrap().rating = 10;
    let patience = config::LEAVE_AFTER_DAYS as u32 * cycles_per_day() as u32;
    run(&mut world, patience, 64, all);
    assert_eq!(residents(&world), before);
    run(&mut world, cycles_per_day() as u32, 64, all);
    let after = residents(&world);
    assert!(after < before && after > before / 2, "{after} of {before}");
}

#[test]
fn a_slow_device_skips_cycles_instead_of_queueing_them() {
    let mut state = Population::default();
    state.advance(1000.0 * f64::from(config::CYCLE_SECONDS));
    assert_eq!(state.due, config::MAX_PENDING_CYCLES as u32);
}

#[test]
fn only_residents_who_moved_in_make_trips() {
    let mut world = town();
    place(&mut world, "house", -8, 1);
    let home = |world: &ChunkWorld<FlatSource>| {
        let sites = world.traffic_network(1, false).unwrap().sites;
        let site = sites
            .into_iter()
            .find(|site| matches!(site.id, TripSourceId::Building { .. }))
            .expect("house");
        (site.capacity.residents, site.resident_slots)
    };
    // Without population simulation a house is full, as before.
    assert_eq!(home(&world), (8, 8));
    world.enable_population(None).unwrap();
    assert_eq!(home(&world), (6, 8));
}

/// `cargo test --release -p sim-core population_work_on_five_thousand -- --ignored --nocapture`
#[test]
#[ignore = "timing report, run by hand in release"]
fn population_work_on_five_thousand_buildings() {
    use std::time::Instant;
    let mut world = ChunkWorld::new(
        WorldBounds {
            min_x: -256,
            min_z: -256,
            max_x: 255,
            max_z: 255,
        },
        FlatSource::new().unwrap(),
    )
    .unwrap();
    world.set_growth_catalog(assets());
    for row in 0..50 {
        let z = -156 + row * 6;
        world
            .build_road_path(
                &[(-101, z), (101, z)],
                "street",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        for column in 0..100 {
            let name = if column % 4 == 0 { "factory" } else { "flats" };
            place(&mut world, name, -100 + column * 2, z + 1);
        }
    }
    let started = Instant::now();
    world.enable_population(None).unwrap();
    println!("load of 5000 buildings: {:?}", started.elapsed());
    let graph = world.traffic_network(1, false).unwrap().graph;
    let mut transit = crate::traffic::TrafficSimulation::new(graph, 1, 16).unwrap();
    transit.configure_city_trips(world.traffic_network(1, false).unwrap().sites);

    let mut unit = |world: &mut ChunkWorld<FlatSource>| {
        let started = Instant::now();
        let pending = world
            .population_work(|origin| transit.home_linked(origin))
            .unwrap();
        for (origin, residents) in world.take_population_changes() {
            transit.set_home_residents(origin, residents);
        }
        (pending, started.elapsed())
    };
    let mut durations = Vec::new();
    for _ in 0..cycles_per_day() {
        world.advance_population(f64::from(config::CYCLE_SECONDS));
        loop {
            let (pending, elapsed) = unit(&mut world);
            durations.push(elapsed);
            if !pending {
                break;
            }
        }
    }
    durations.sort_unstable();
    let count = durations.len();
    println!(
        "{count} cycle units: median {:?}, p99 {:?}, p99.9 {:?}, worst {:?}",
        durations[count / 2],
        durations[count * 99 / 100],
        durations[count * 999 / 1000],
        durations[count - 1]
    );
    for round in 0..3 {
        world.remove_building(-98 + round * 8, -155).unwrap();
        let (mut pending, sync) = unit(&mut world);
        let mut relocation = std::time::Duration::ZERO;
        while pending {
            let (more, elapsed) = unit(&mut world);
            relocation = relocation.max(elapsed);
            pending = more;
        }
        println!("after demolition: sync {sync:?}, worst relocation unit {relocation:?}");
    }
    let started = Instant::now();
    let bytes = world.export_population().unwrap().unwrap();
    println!("export: {:?}, {} bytes", started.elapsed(), bytes.len());
}
