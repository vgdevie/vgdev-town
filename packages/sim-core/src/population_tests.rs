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
    place(&mut world, "factory", -8, -2);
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
    run(&mut world, cycles_per_day() as u32, 64, |(_, z)| z == 1);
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
    place(&mut world, "factory", -8, -2);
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

/// `city.bin` written by C-69: flats at `(-8, 1)`, a factory at `(8, 1)`, three cycles.
const C69_CITY: &str = concat!(
    // Magic, version, catalog hash and cycle.
    "56474354010000006362663239636534383432323233323503000000",
    "00000000",
    // Twelve empty pool counts and one record.
    "000000000000000000000000000000000000000000000000",
    "000000000000000000000000000000000000000000000000",
    "01000000",
    "f8ffffff01000000ac02000023030000a000000000000000aa000000f1020000",
    "34020000a000000000000000aa0000009c020000200300000000000000000000",
    // Empty demand summary and checksum.
    "0000f8210a1a7e7b1eca",
);

#[test]
fn a_city_saved_before_commutes_still_opens() {
    let saved: Vec<u8> = (0..C69_CITY.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&C69_CITY[at..at + 2], 16).unwrap())
        .collect();
    let mut world = town();
    place(&mut world, "flats", -8, 1);
    place(&mut world, "factory", 8, 1);
    assert!(world.enable_population(Some(&saved)).unwrap());
    assert_eq!(world.city_summary().unwrap().population, 19);
    run(&mut world, 1, 64, all);
    let factory = population(&world).work_at((8, 1)).unwrap();
    assert!(factory.occupied[1] > 0, "{factory:?}");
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
    world
        .population
        .as_mut()
        .unwrap()
        .buildings
        .get_mut(&(-8, 1))
        .unwrap()
        .ratings[1]
        .shown = 10.0;
    let patience = config::LEAVE_AFTER_DAYS as u32 * cycles_per_day() as u32;
    run(&mut world, patience, 64, |_| false);
    assert_eq!(residents(&world), before);
    run(&mut world, cycles_per_day() as u32, 64, |_| false);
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
    // Streets are useless for matching unless they form one network.
    for x in [-101, 101] {
        world
            .build_road_path(
                &[(x, -156), (x, 138)],
                "street",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
    }
    let started = Instant::now();
    world.enable_population(None).unwrap();
    println!("load of 5000 buildings: {:?}", started.elapsed());
    let graph = world.traffic_network(1, false).unwrap().graph;
    let mut transit = crate::traffic::TrafficSimulation::new(graph, 1, 16).unwrap();
    transit.configure_city_trips(world.traffic_network(1, false).unwrap().sites);

    let mut unit = |world: &mut ChunkWorld<FlatSource>| {
        let started = Instant::now();
        let pending = world.serve_population(&mut transit).unwrap();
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
    transit.build_route_trees();
    println!("cell times: {} bytes", transit.cell_time_bytes());

    // The traffic tick with matched commutes against the previous gravity choice.
    for matched in [false, true] {
        let network = world.traffic_network(1, false).unwrap();
        let mut sim = crate::traffic::TrafficSimulation::new(network.graph, 1, 800).unwrap();
        sim.configure_city_trips(network.sites);
        if matched {
            world.hand_commute_to(&mut sim);
            while world.serve_population(&mut sim).unwrap() {}
        }
        sim.build_route_trees();
        let mut ticks = Vec::new();
        for _ in 0..6000 {
            let started = Instant::now();
            sim.advance(0.1, [0.0; 3]).unwrap();
            ticks.push(started.elapsed());
        }
        let total: std::time::Duration = ticks.iter().sum();
        ticks.sort_unstable();
        println!(
            "matched {matched}: mean tick {:?}, p99 {:?}, {} vehicles, cell times {} bytes",
            total / 6000,
            ticks[ticks.len() * 99 / 100],
            sim.active_count(),
            sim.cell_time_bytes()
        );
    }
}

fn seeking_and_taken(world: &ChunkWorld<FlatSource>) -> (u32, u32, u32, u32) {
    let state = population(world);
    let mut totals = (0, 0, 0, 0);
    for (&key, building) in &state.buildings {
        let work = state.work_at(key).unwrap_or_default();
        totals.0 += work.workers;
        totals.1 += work.employed;
        totals.2 += building.jobs.iter().sum::<u32>();
        totals.3 += work.occupied.iter().sum::<u32>();
    }
    totals
}

#[test]
fn no_more_people_work_than_there_are_workers_or_jobs() {
    for (houses, factories) in [(12, 2), (2, 12)] {
        let mut world = town();
        for index in 0..houses {
            place(&mut world, "flats", -40 + index * 3, 1);
        }
        for index in 0..factories {
            place(&mut world, "factory", -40 + index * 3, -2);
        }
        world.enable_population(None).unwrap();
        run(&mut world, 1, 64, all);
        let (workers, employed, jobs, occupied) = seeking_and_taken(&world);
        assert!(employed > 0 && occupied > 0);
        assert!(employed <= jobs && employed <= workers);
        assert!(occupied <= jobs && occupied <= workers);
        for &key in population(&world).buildings.keys() {
            let work = world.building_work(key).unwrap();
            assert!(work.employed <= work.workers, "{work:?}");
            assert!(work.employed_share() <= 1.0);
        }
    }
}

#[test]
fn a_nearer_job_is_taken_first() {
    let mut world = ChunkWorld::new(
        WorldBounds {
            min_x: -640,
            min_z: -64,
            max_x: 639,
            max_z: 63,
        },
        FlatSource::new().unwrap(),
    )
    .unwrap();
    world.set_growth_catalog(assets());
    world
        .build_road_path(&[(-40, 0), (600, 0)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    place(&mut world, "flats", -38, 1);
    place(&mut world, "factory", -34, -2);
    place(&mut world, "factory", 590, -2);
    world.enable_population(None).unwrap();
    run(&mut world, 1, 64, all);
    let near = world.building_work((-34, -2)).unwrap().occupied[1];
    let far = world.building_work((590, -2)).unwrap().occupied[1];
    assert!(near > far, "near {near}, far {far}");
}

#[test]
fn a_workplace_short_of_workers_is_flagged_after_three_days() {
    let mut world = town();
    place(&mut world, "factory", -8, -2);
    world.enable_population(None).unwrap();
    let days = config::WORKER_SHORTAGE_DAYS as u32;
    run(&mut world, days * cycles_per_day() as u32 - 2, 64, all);
    let factory = |world: &ChunkWorld<FlatSource>| world.building_work((-8, -2)).unwrap();
    assert_eq!(factory(&world).short_of_workers, [false; INCOMES]);
    run(&mut world, 3, 64, all);
    assert_eq!(factory(&world).short_of_workers, [false, true, false]);
}

#[test]
fn the_matching_does_not_depend_on_the_portion_size() {
    let play = |limit: usize| {
        let mut world = town();
        for x in 0..20 {
            place(&mut world, "flats", -40 + x * 3, 1);
            place(&mut world, "factory", -40 + x * 3, -2);
        }
        world.enable_population(None).unwrap();
        run(&mut world, 5, limit, all);
        let keys: Vec<_> = population(&world).buildings.keys().copied().collect();
        keys.into_iter()
            .map(|key| world.building_work(key).unwrap())
            .collect::<Vec<_>>()
    };
    let whole = play(1000);
    assert_eq!(play(1), whole);
    assert_eq!(play(7), whole);
}

#[test]
fn a_better_house_gets_more_arrivals_but_not_all() {
    let mut world = town();
    world.enable_population(None).unwrap();
    for x in [-8, 8] {
        place(&mut world, "flats", x, 1);
    }
    world.sync_population().unwrap();
    let state = world.population.as_mut().unwrap();
    for rating in &mut state.buildings.get_mut(&(8, 1)).unwrap().ratings {
        rating.shown = 90.0;
    }
    run(&mut world, 1, 1, all);
    let better = &population(&world).buildings[&(8, 1)];
    let other = &population(&world).buildings[&(-8, 1)];
    assert!(better.total(1) > other.total(1) && other.total(1) > 0);
    assert!(better.total(2) > 0 && other.total(2) == 0);
    assert!(world.city_summary().unwrap().average_rating > config::NEUTRAL_RATING as u8);
}

#[test]
fn shopping_slots_are_shared_and_disappear_with_the_shop() {
    let mut world = town();
    let mut catalog = assets();
    let mut shop = catalog[2].clone();
    shop.id = "test:b/shop".into();
    shop.category = "commercial/low".into();
    shop.trip_profile.visitors = 4;
    catalog.push(shop);
    world.set_growth_catalog(catalog);
    place(&mut world, "house", -8, 1);
    place(&mut world, "house", 8, 1);
    place(&mut world, "shop", 0, 1);
    world.enable_population(None).unwrap();
    run(&mut world, 2, 1, all);
    let share = world.building_work((-8, 1)).unwrap().shopping.share;
    assert!(share > 0.0 && share < 0.5);
    assert_eq!(share, world.building_work((8, 1)).unwrap().shopping.share);
    world.remove_building(0, 1).unwrap();
    run(&mut world, 2, 1, all);
    assert_eq!(world.building_work((-8, 1)).unwrap().shopping.share, 0.0);
}

#[test]
fn nearby_decor_crosses_a_chunk_boundary_and_caps_at_the_lot() {
    use crate::{constants::zone_growth::FILLER_BONUS_CAP, growth::Decor};
    let mut decor = rating::Decorations::default();
    let effect = Decor {
        radius_tiles: 2,
        strength: 6.0,
    };
    decor.replace(
        (-1, 0),
        vec![((-2, 1), (2, 1), effect), ((-1, 2), (1, 1), effect)],
    );
    assert_eq!(decor.bonus((0, 1), (2, 2)), f64::from(FILLER_BONUS_CAP));
    assert_eq!(decor.bonus((2, 1), (2, 2)), 0.0);
    decor.replace((-1, 0), vec![]);
    assert_eq!(decor.bonus((0, 1), (2, 2)), 0.0);
}

#[test]
fn demand_counts_only_housing_that_newcomers_can_take() {
    let mut world = town();
    world.enable_population(None).unwrap();
    place(&mut world, "flats", -8, 1);
    place(&mut world, "flats", 8, 20);
    run(&mut world, 1, 1, |(_, z)| z == 1);
    let demand = world.city_summary().unwrap().demand;
    assert_eq!(demand.eligible, [8, 8, 0]);
    assert_eq!(demand.values[0], 92.0);

    let mut totals = Totals {
        residents: [200 * u64::from(UNIT), 0, 0],
        jobs: [165, 0, 0],
        free: [0, 0, 300 * u64::from(UNIT)],
        ..Totals::default()
    };
    let mut d = Demand::default();
    d.update(&totals, 50, true);
    assert!(
        d.values[0] > 5.0,
        "high income surplus cannot house low income arrivals"
    );
    totals.free.swap(0, 2);
    d.update(&totals, 50, true);
    assert!(d.values[0] < 0.0);
    totals.jobs = [0; 3];
    totals.free = [0; 3];
    d.active[0] = true;
    d.update(&totals, 50, true);
    assert!(!d.active[0]);
}

#[test]
fn signed_demand_formulas_smoothing_and_hysteresis() {
    let mut d = Demand::default();
    d.update(&Totals::default(), 50, true);
    assert_eq!(d.values, [100.0, 10.0, 0.0, 50.0, 0.0]);
    assert_eq!(d.value(ZoneKind::Mixed), 55.0);
    let totals = Totals {
        residents: [100, 200, 0].map(|n| n * u64::from(UNIT)),
        educated: 200 * u64::from(UNIT),
        shops: 200,
        offices: 110,
        industry: 200,
        freight: 200,
        logistics: 25,
        ..Totals::default()
    };
    d.update(&totals, 50, false);
    assert!(d.values[1] > 0.0 && d.values[1] < 10.0);
    d.update(&totals, 50, true);
    assert_eq!(d.values.map(|v| v.round() as i32), [-50, -30, 0, -100, 50]);
    d.active = [false; 6];
    for (value, expected) in [
        (5., false),
        (6., true),
        (0., true),
        (-1., false),
        (4., false),
    ] {
        d.values[0] = value;
        d.refresh_thresholds();
        assert_eq!(d.active[0], expected);
    }
}

#[test]
fn a_town_without_jobs_stops_growing_housing() {
    let mut world = town();
    let mut home = assets().remove(0);
    home.growable = true;
    home.approved = true;
    home.homes_by_income = Some([20, 0, 0]);
    world.set_growth_catalog(vec![home]);
    world.enable_population(None).unwrap();
    world
        .set_zone((-32, 1), (-1, 2), "residential", "low")
        .unwrap();
    for _ in 0..cycles_per_day() * 3 {
        world.run_growth_steps(1).unwrap();
        run(&mut world, 1, 64, all);
    }
    let before = population(&world).buildings.len();
    assert!(before > 0);
    world
        .set_zone((0, 1), (31, 2), "residential", "low")
        .unwrap();
    assert!(!world.city_summary().unwrap().demand.active[0]);
    world.run_growth_steps(20).unwrap();
    world.sync_population().unwrap();
    assert_eq!(population(&world).buildings.len(), before);
}

/// A real street on the test map. Run with --nocapture for chart data.
#[test]
fn demand_balance_thirty_days() {
    let mut world = town();
    let mut catalog = assets();
    let mut shop = catalog[2].clone();
    shop.id = "test:b/store".into();
    shop.category = "commercial/low".into();
    shop.trip_profile.visitors = 12;
    shop.trip_profile.freight = 4;
    catalog.push(shop);
    catalog[0].trip_profile.residents = 12;
    catalog[0].homes_by_income = Some([8, 4, 0]);
    catalog[2].jobs_by_income = Some([10, 0, 0]);
    catalog[2].trip_profile.freight = 8;
    for asset in &mut catalog {
        asset.growable = !asset.id.ends_with("hut") && !asset.id.ends_with("flats");
        asset.approved = true;
    }
    world.set_growth_catalog(catalog);
    world.enable_population(None).unwrap();
    world
        .set_zone((-32, 1), (31, 2), "residential", "low")
        .unwrap();
    world
        .set_zone((-32, -2), (-1, -1), "industrial", "low")
        .unwrap();
    world
        .set_zone((0, -2), (31, -1), "commercial", "low")
        .unwrap();
    let steps = config::CYCLE_SECONDS / crate::constants::zone_growth::STEP_SECONDS;
    let mut previous = world.city_summary().unwrap().demand.values;
    let mut first = 0;
    for day in 1..=30 {
        let mut crossings = [0; 5];
        for _ in 0..cycles_per_day() {
            world.run_growth_steps(steps as u32).unwrap();
            run(&mut world, 1, 64, all);
            let current = world.city_summary().unwrap().demand.values;
            for i in 0..5 {
                if current[i] * previous[i] < 0.0 {
                    crossings[i] += 1;
                }
            }
            previous = current;
        }
        let city = world.city_summary().unwrap();
        println!(
            "DAY {day} {} {:?}",
            city.population,
            city.demand.values.map(|v| v.round() as i32)
        );
        assert!(crossings.iter().all(|&n| n <= 1), "{crossings:?}");
        if day == 1 {
            first = city.population;
        }
    }
    assert!(first > 0 && world.city_summary().unwrap().population > first);
    for kind in [
        ZoneKind::Residential,
        ZoneKind::Commercial,
        ZoneKind::Industrial,
    ] {
        assert!(population(&world)
            .buildings
            .values()
            .any(|b| b.kind == Some(kind)));
    }
}

const GROWTH_DAY: u32 =
    (traffic::GAME_DAY_SECONDS / crate::constants::zone_growth::STEP_SECONDS) as u32;

fn density_town(lots: i32) -> ChunkWorld<FlatSource> {
    let mut world = town();
    let mut house = assets().remove(0);
    house.approved = true;
    house.growable = true;
    world.set_growth_catalog(vec![house]);
    world.enable_population(None).unwrap();
    world
        .set_zone((-2, 1), (2 * lots - 3, 2), "residential", "high")
        .unwrap();
    world.run_growth_steps(1).unwrap();
    world.sync_population().unwrap();
    assert_eq!(population(&world).buildings.len(), lots as usize);
    world
}

fn add_flats(world: &mut ChunkWorld<FlatSource>, width: u8, homes: [u32; 3]) {
    let mut flats = assets().remove(1);
    flats.footprint = [width, 2];
    flats.approved = true;
    flats.growable = true;
    flats.homes_by_income = Some(homes);
    let mut catalog = world.growth_assets().to_vec();
    catalog.retain(|a| a.id != flats.id);
    catalog.push(flats);
    world.set_growth_catalog(catalog);
}

fn score(world: &mut ChunkWorld<FlatSource>, value: f64) {
    for b in world.population.as_mut().unwrap().buildings.values_mut() {
        for rating in &mut b.ratings {
            rating.shown = value;
        }
    }
}

#[test]
fn density_merges_across_chunks_preserving_income_education_and_road_undo() {
    let mut world = density_town(2);
    for b in world.population.as_mut().unwrap().buildings.values_mut() {
        b.residents[1] = [123, 456, 789, 21];
    }
    world
        .build_road_path(&[(4, 4), (8, 4)], "street", RoadHeightMode::Follow, 0.)
        .unwrap();
    add_flats(&mut world, 4, [0, 24, 0]);
    world.run_growth_steps(2 * GROWTH_DAY - 1).unwrap();
    assert_eq!(population(&world).buildings.len(), 2);
    world.run_growth_steps(1).unwrap();
    let city = population(&world);
    assert_eq!(city.buildings.len(), 1);
    assert_eq!(city.buildings[&(-2, 1)].residents[1], [246, 912, 1578, 42]);
    assert!(city.pool_is_empty());
    world.undo().unwrap();
    assert_eq!(
        world.building_at(1, 2).unwrap().unwrap().asset_id,
        "test:b/flats"
    );
    world.sync_population().unwrap();
    assert_eq!(residents(&world), 2778);
}

#[test]
fn density_requires_continuous_rating_and_a_viable_replacement() {
    let mut world = density_town(1);
    let at = (-2, 1);
    world
        .population
        .as_mut()
        .unwrap()
        .buildings
        .get_mut(&at)
        .unwrap()
        .residents[1][0] = UNIT;
    add_flats(&mut world, 2, [0, 11, 0]); // less than 1.5 × 8
    world.run_growth_steps(2 * GROWTH_DAY).unwrap();
    assert_eq!(population(&world).buildings[&at].asset_id, "test:b/house");
    add_flats(&mut world, 2, [24, 0, 0]); // wrong income for existing residents
    world.run_growth_steps(1).unwrap();
    assert_eq!(population(&world).buildings[&at].asset_id, "test:b/house");
    score(&mut world, 44.);
    world.run_growth_steps(1).unwrap();
    add_flats(&mut world, 2, [0, 12, 0]);
    score(&mut world, 45.);
    world.run_growth_steps(GROWTH_DAY).unwrap();
    assert_eq!(population(&world).buildings[&at].asset_id, "test:b/house");
    world.run_growth_steps(1).unwrap();
    score(&mut world, 0.);
    world.run_growth_steps(1).unwrap();
    assert_eq!(population(&world).buildings[&at].asset_id, "test:b/flats");
    assert_eq!(residents(&world), u64::from(UNIT));
}

#[test]
fn density_thirty_days_limits_rebuilds_per_lot_and_per_step() {
    let mut world = density_town(2);
    add_flats(&mut world, 2, [0, 12, 0]);
    let mut tower = world.growth_assets()[0].clone();
    tower.id = "test:b/tower".into();
    tower.category = "residential/high".into();
    tower.homes_by_income = Some([0, 18, 0]);
    let mut catalog = world.growth_assets().to_vec();
    catalog.push(tower);
    world.set_growth_catalog(catalog);
    let mut last = BTreeMap::new();
    let mut changes = Vec::new();
    for step in 1..=30 * GROWTH_DAY {
        score(
            &mut world,
            if step <= 2 * GROWTH_DAY + 1 { 64. } else { 65. },
        );
        world.run_growth_steps(1).unwrap();
        let before = changes.len();
        for (&at, b) in &population(&world).buildings {
            let (time, id) = last.entry(at).or_insert((0, "test:b/house".to_owned()));
            if b.asset_id != *id {
                assert!(step - *time >= 2 * GROWTH_DAY);
                changes.push((step, at, b.asset_id.clone()));
                *time = step;
                *id = b.asset_id.clone();
            }
        }
        assert!(changes.len() - before <= 1);
    }
    println!("30 days: {changes:?}");
    assert_eq!(changes.len(), 4);
}

#[test]
fn density_empty_lot_uses_eligible_income_and_neighbour_ratings() {
    let mut world = density_town(1);
    let mut high = assets().remove(1);
    high.category = "residential/high".into();
    high.income = vec!["high".into()];
    high.approved = true;
    high.growable = true;
    let mut low = assets().remove(0);
    low.income = vec!["low".into()];
    low.approved = true;
    low.growable = true;
    world.set_growth_catalog(vec![high, low]);
    world
        .population
        .as_mut()
        .unwrap()
        .summary
        .demand
        .missing_homes = [10., 0., 20.];
    world
        .set_zone((0, 1), (1, 2), "residential", "high")
        .unwrap();
    world.run_growth_steps(1).unwrap();
    assert_eq!(
        world.building_at(0, 1).unwrap().unwrap().asset_id,
        "test:b/house"
    );
    world.sync_population().unwrap();
    score(&mut world, 65.);
    world
        .set_zone((2, 1), (3, 2), "residential", "high")
        .unwrap();
    world.run_growth_steps(1).unwrap();
    assert_eq!(
        world.building_at(2, 1).unwrap().unwrap().asset_id,
        "test:b/flats"
    );
}

#[test]
fn density_business_requires_positive_demand_and_eighty_percent_next_door() {
    let mut world = town();
    let mut factory = assets().remove(2);
    factory.jobs_by_income = Some([10, 0, 0]);
    let mut heavy = factory.clone();
    heavy.id = "test:b/heavy".into();
    heavy.growable = true;
    heavy.approved = true;
    heavy.category = "industrial/heavy".into();
    world.set_growth_catalog(vec![factory, heavy]);
    place(&mut world, "factory", 0, 1);
    world.enable_population(None).unwrap();
    world
        .set_zone((2, 1), (3, 2), "industrial", "high")
        .unwrap();
    let i = ZoneKind::Industrial as usize;
    for (occupied, demand, expected) in [(7, 10., false), (8, 0., false), (8, 10., true)] {
        let city = world.population.as_mut().unwrap();
        city.summary.demand.values[i] = demand;
        city.summary.demand.active[i] = true;
        city.work.entry((0, 1)).or_default().occupied = [occupied, 0, 0];
        world.run_growth_steps(1).unwrap();
        assert_eq!(world.building_at(2, 1).unwrap().is_some(), expected);
    }
}

#[test]
fn density_manual_requires_whole_player_rezoning_even_with_demand() {
    let mut world = town();
    place(&mut world, "house", 0, 1);
    world.enable_population(None).unwrap();
    add_flats(&mut world, 2, [0, 12, 0]);
    world
        .set_zone((0, 1), (0, 2), "residential", "medium")
        .unwrap();
    world.run_growth_steps(3 * GROWTH_DAY).unwrap();
    assert_eq!(
        world.building_at(0, 1).unwrap().unwrap().asset_id,
        "test:b/house"
    );
    world
        .set_zone((1, 1), (1, 2), "residential", "medium")
        .unwrap();
    world.run_growth_steps(1).unwrap();
    assert_eq!(
        world.building_at(0, 1).unwrap().unwrap().asset_id,
        "test:b/flats"
    );
}

#[test]
fn density_combines_four_lots_and_old_fillers_but_never_a_fifth_lot() {
    for fifth in [false, true] {
        let mut world = density_town(4);
        let mut catalog = world.growth_assets().to_vec();
        catalog.push(GrowthAsset {
            category: "filler/residential".into(),
            id: "test:b/yard".into(),
            approved: true,
            footprint: [1, 2],
            ..Default::default()
        });
        world.set_growth_catalog(catalog);
        world
            .set_zone(
                (6, 1),
                (if fifth { 7 } else { 6 }, 2),
                "residential",
                "high",
            )
            .unwrap();
        world.run_growth_steps(1).unwrap();
        let last = world.building_at(6, 1).unwrap().unwrap();
        assert_eq!(
            last.asset_id,
            if fifth { "test:b/house" } else { "test:b/yard" }
        );
        add_flats(&mut world, if fifth { 10 } else { 9 }, [0, 60, 0]);
        world.run_growth_steps(2 * GROWTH_DAY).unwrap();
        if fifth {
            assert_eq!(population(&world).buildings.len(), 5);
            assert_eq!(world.building_at(6, 1).unwrap().unwrap(), last);
        } else {
            assert_eq!(population(&world).buildings.len(), 1);
            assert_eq!(
                world.building_at(6, 1).unwrap().unwrap().asset_id,
                "test:b/flats"
            );
        }
    }
}

fn education_town(levels: usize, seats: u32) -> ChunkWorld<FlatSource> {
    let mut world = town();
    let mut catalog = assets();
    catalog[0].homes_by_income = Some([400, 120, 60]);
    catalog[0].trip_profile.residents = 580;
    catalog[2].jobs_by_income = Some([215, 90, 45]);
    let mut shop = catalog[2].clone();
    shop.id = "test:b/store".into();
    shop.category = "commercial/low".into();
    shop.trip_profile.visitors = 50;
    shop.decor = Some(crate::growth::Decor {
        radius_tiles: 1,
        strength: 1.0,
    });
    catalog.push(shop);
    catalog[2].trip_profile.jobs = 350;
    for (index, name) in ["school", "college", "university"].iter().enumerate() {
        catalog.push(GrowthAsset {
            id: format!("test:b/{name}"),
            category: format!("civic/education/{name}"),
            footprint: [2, 2],
            approved: index < levels,
            students: seats,
            ..GrowthAsset::default()
        });
    }
    world.set_growth_catalog(catalog);
    place(&mut world, "house", 0, 1);
    place(&mut world, "factory", 2, 1);
    world.enable_population(None).unwrap();
    let b = world
        .population
        .as_mut()
        .unwrap()
        .buildings
        .get_mut(&(0, 1))
        .unwrap();
    b.residents = Counts::default();
    b.residents[0][0] = 400 * UNIT;
    world
}

fn match_once(world: &mut ChunkWorld<FlatSource>) {
    world.sync_population().unwrap();
    let state = world.population.as_mut().unwrap();
    state.request_rematch();
    while state.has_work() {
        state.step(1, all);
    }
}

#[test]
fn card_and_layer_project_the_same_matching_and_limit_the_school_catchment() {
    let mut world = education_town(1, 30);
    place(&mut world, "school", 4, 1);
    place(&mut world, "school", 35, 1);
    match_once(&mut world);
    let home = world.card_data((0, 1)).unwrap();
    assert_eq!(home["residents"][0][0], 400 * UNIT);
    assert!(world.card_data((10, 10)).is_none());
    let school = world.card_data((4, 1)).unwrap();
    assert_eq!(school["school"], 0);
    assert_eq!(school["work"]["enrolled"], 30);
    assert_eq!(world.city_summary().unwrap().display.enrolled, [60, 0, 0]);
    let rows = world.layer_people((0, 0), Some((4, 1)));
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|row| row["residents"] == home["residents"]));
    assert!(world.layer_people((2, 0), Some((4, 1))).is_empty());
    assert_eq!(world.layer_people((2, 0), None).len(), 1);
}

#[test]
fn education_places_are_shared_distance_weighted_and_optional() {
    let mut world = education_town(1, 30);
    place(&mut world, "school", 4, 1);
    match_once(&mut world);
    let school = world.building_work((4, 1)).unwrap().education;
    assert_eq!((school.enrolled, school.waiting), (30, 30));
    let home = world.building_work((0, 1)).unwrap().education;
    assert!((home.coverage[0] - 0.5).abs() < 1e-9);
    assert!(
        (home.score - 0.5).abs() < 1e-9,
        "no penalty for unapproved levels"
    );
    assert_eq!(work::required([true, false, false], 4), 1);
    assert_eq!(work::required([true, true, true], 4), 2);
    world.remove_building(4, 1).unwrap();
    place(&mut world, "school", 35, 1);
    world.sync_population().unwrap();
    struct Slow;
    impl CityRoads for Slow {
        fn linked(&self, _: Key) -> bool {
            true
        }
        fn driving_seconds(&self, _: Key, _: Key) -> Option<f64> {
            Some(180.0)
        }
    }
    let state = world.population.as_mut().unwrap();
    state.request_rematch();
    while state.has_work() {
        state.step(8, Slow);
    }
    assert_eq!(
        world.building_work((0, 1)).unwrap().education.coverage,
        [0.0; 3]
    );
    assert_eq!(
        world.building_work((35, 1)).unwrap().education.minutes,
        45.0
    );
}

#[test]
fn education_changes_slowly_after_closure_and_preserves_all_units() {
    let mut world = education_town(3, 200);
    for (name, x) in [("school", 4), ("college", 6), ("university", 8)] {
        place(&mut world, name, x, 1);
    }
    match_once(&mut world);
    let day = cycles_per_day() as u32;
    run(&mut world, day, 3, all);
    let educated = |w: &ChunkWorld<FlatSource>| {
        population(w).buildings[&(0, 1)]
            .residents
            .iter()
            .map(|row| row[1..].iter().sum::<u32>())
            .sum::<u32>()
    };
    let before = educated(&world);
    assert!(before > 0);
    world.remove_building(4, 1).unwrap();
    match_once(&mut world);
    assert_eq!(educated(&world), before);
    assert_eq!(
        world.building_work((0, 1)).unwrap().education.coverage[0],
        0.0
    );
    let mut counts = [0, 0, 0, 400 * UNIT];
    mobility::renew(&mut counts, [0.0; 3]);
    assert_eq!(counts, [20 * UNIT, 0, 0, 380 * UNIT]);
    for _ in 0..60 {
        mobility::renew(&mut counts, [0.87, 0.43, 0.61]);
        assert_eq!(counts.iter().sum::<u32>(), 400 * UNIT);
    }
}

#[test]
fn education_balance_sixty_days() {
    for school in [false, true] {
        let mut world = education_town(3, 200);
        if school {
            for (name, x) in [("school", 4), ("college", 6), ("university", 8)] {
                place(&mut world, name, x, 1);
            }
        }
        match_once(&mut world);
        for day in 1..=60 {
            // Industrial overbuild: the second factory shares the same local workforce.
            if day == 31 {
                place(&mut world, "factory", 10, 1);
                place(&mut world, "factory", 12, 1);
            }
            run(&mut world, cycles_per_day() as u32, 8, all);
            if [1, 30, 60].contains(&day) {
                let b = &population(&world).buildings[&(0, 1)];
                let incomes = [0, 1, 2].map(|i| b.total(i) / UNIT);
                let degrees =
                    [0, 1, 2, 3].map(|i| b.residents.iter().map(|v| v[i]).sum::<u32>() / UNIT);
                let jobs = world.building_work((2, 1)).unwrap().occupied;
                println!("school={school}, day {day}: incomes={incomes:?} education={degrees:?} jobs={jobs:?}");
            }
        }
        let b = &population(&world).buildings[&(0, 1)];
        if school {
            assert!(b.total(2) > UNIT);
            assert!(world.building_work((2, 1)).unwrap().short_of_workers[0]);
        } else {
            assert!(b.total(0) > b.total(1) + b.total(2));
            assert_eq!(b.total(2), 0);
        }
    }
}

#[test]
fn education_income_changes_require_a_home_a_qualification_and_a_vacancy() {
    let mut world = education_town(3, 200);
    let state = world.population.as_mut().unwrap();
    let home = (0, 1);
    let levels = [true; 3];
    let w = BuildingWork::default();
    let b = state.buildings.get_mut(&home).unwrap();
    b.residents[0] = [100 * UNIT; 4];
    b.homes[1] = 0;
    let mut day = mobility::Day::default();
    day.gather(home, b, w, true, levels);
    day.gather(
        (2, 1),
        state.buildings.get_mut(&(2, 1)).unwrap(),
        w,
        true,
        levels,
    );
    while !day.apply(&mut state.buildings, &mut state.changed, 1) {}
    assert!(day.missing[1] > 0);
    assert_eq!(state.buildings[&home].total(0), 400 * UNIT);
    let b = state.buildings.get_mut(&home).unwrap();
    b.homes[1] = 120;
    let mut day = mobility::Day::default();
    day.gather(home, b, w, true, levels);
    let after_renewal = b.residents[0];
    day.gather(
        (2, 1),
        state.buildings.get_mut(&(2, 1)).unwrap(),
        w,
        true,
        levels,
    );
    while !day.apply(&mut state.buildings, &mut state.changed, 1) {}
    let b = &state.buildings[&home];
    assert_eq!(b.residents[1][0], 0);
    assert_eq!(
        b.residents[1][1],
        (f64::from(after_renewal[1]) * 0.03).floor() as u32
    );
    assert_eq!(
        b.residents[1][2],
        (f64::from(after_renewal[2]) * 0.05).floor() as u32
    );
    assert_eq!(b.occupants_units(), 400 * UNIT);
}

#[test]
fn education_qualified_workers_accept_simpler_work_at_half_score() {
    let mut world = education_town(3, 200);
    let state = world.population.as_mut().unwrap();
    let home = state.buildings.get_mut(&(0, 1)).unwrap();
    home.residents = Counts::default();
    home.residents[2][3] = 40 * UNIT;
    let jobs = state.buildings.get_mut(&(2, 1)).unwrap();
    jobs.jobs = [100, 0, 0];
    match_once(&mut world);
    let work = world.building_work((0, 1)).unwrap();
    assert_eq!(work.employed, 22);
    assert!((work.simpler[2] - 1.0).abs() < 1e-9);
    let mut ratings = [Rating::default(); 3];
    population(&world)
        .registry
        .update(&mut ratings, &work, 1.0, 1.0);
    assert!((ratings[2].target - 49.0).abs() < 1e-8, "{:?}", ratings[2]);
}

#[test]
fn education_demotion_waits_two_days_and_is_capped() {
    let mut world = education_town(3, 200);
    let state = world.population.as_mut().unwrap();
    let home = (0, 1);
    let b = state.buildings.get_mut(&home).unwrap();
    b.residents = Counts::default();
    b.residents[1][0] = 100 * UNIT;
    let mut w = BuildingWork::default();
    let threshold = (cycles_per_day() * config::UNEMPLOYMENT_DAYS as u64) as u16;
    for (age, expected) in [(threshold, 0), (threshold + 1, 3)] {
        let mut day = mobility::Day::default();
        w.unemployed_cycles[1] = age;
        day.gather(
            home,
            state.buildings.get_mut(&home).unwrap(),
            w,
            true,
            [true; 3],
        );
        while !day.apply(&mut state.buildings, &mut state.changed, 1) {}
        assert_eq!(state.buildings[&home].total(0), expected * UNIT);
        assert_eq!(state.buildings[&home].occupants_units(), 100 * UNIT);
    }
}

#[test]
fn education_office_demand_follows_degrees_not_income() {
    let mut totals = Totals {
        residents: [100 * u64::from(UNIT), 0, 0],
        ..Totals::default()
    };
    let mut demand = Demand::default();
    demand.update(&totals, 50, true);
    assert_eq!(demand.needed[2], 0.0);
    totals.educated = totals.residents[0];
    demand.update(&totals, 50, true);
    assert!((demand.needed[2] - 55.0).abs() < 1e-9);
    assert_eq!(demand.needed[3], f64::from(config::EXTERNAL_INDUSTRY_JOBS));
}

#[test]
fn school_forecast_matches_assignment_without_mutating_the_city() {
    let mut world = education_town(1, 900);
    let forecast = world.population.as_ref().unwrap().forecast(
        world.growth_asset("test:b/school").unwrap(),
        (4, 1),
        &all,
    );
    assert_eq!(forecast["homes"], serde_json::json!([[0, 1]]));
    assert!(world.building_at(4, 1).unwrap().is_none());
    place(&mut world, "school", 4, 1);
    match_once(&mut world);
    let enrolled = world.building_work((4, 1)).unwrap().education.enrolled;
    assert!(enrolled > 0);
    assert!((forecast["students"].as_u64().unwrap() as u32).abs_diff(enrolled) * 10 <= enrolled);
}

#[test]
fn placement_forecasts_use_road_times_and_distinguish_unrouted_estimates() {
    struct SlowRoad;
    impl CityRoads for SlowRoad {
        fn linked(&self, _: Key) -> bool {
            true
        }
        fn driving_seconds(&self, _: Key, _: Key) -> Option<f64> {
            Some(180.0)
        }
    }
    let mut world = education_town(1, 900);
    match_once(&mut world);
    let city = population(&world);
    let school = world.growth_asset("test:b/school").unwrap();
    let far = city.forecast(school, (35, 1), &SlowRoad);
    assert_eq!(far["students"], 0);
    assert_eq!(far["homes"], serde_json::json!([]));
    let home = world.growth_asset("test:b/house").unwrap();
    let job = city.forecast(home, (35, 1), &SlowRoad);
    assert_eq!(job["minutes"], 45);
    assert_eq!(job["estimated"], false);
    assert_eq!(city.forecast(home, (35, 1), &all)["estimated"], true);
    let factory = world.growth_asset("test:b/factory").unwrap();
    assert_eq!(city.forecast(factory, (35, 1), &SlowRoad)["workers"], 0);
}
