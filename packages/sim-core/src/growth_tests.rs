use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use super::*;
use crate::roads::RoadHeightMode;
use crate::world::{FlatSource, WorldBounds};

type World = ChunkWorld<FlatSource>;

fn bounds() -> WorldBounds {
    WorldBounds {
        min_x: 0,
        min_z: 0,
        max_x: 95,
        max_z: 95,
    }
}

fn asset(id: &str, category: &str, width: u8, depth: u8) -> GrowthAsset {
    GrowthAsset {
        id: id.to_owned(),
        category: category.to_owned(),
        footprint: [width, depth],
        growable: !category.starts_with("filler/"),
        approved: true,
        income: Vec::new(),
        residents: if category.starts_with("residential/") {
            4
        } else {
            0
        },
        jobs: 0,
        ..Default::default()
    }
}

fn house(width: u8, depth: u8) -> GrowthAsset {
    asset(
        &format!("b:house/{width}x{depth}"),
        "residential/low",
        width,
        depth,
    )
}

fn fillers() -> Vec<GrowthAsset> {
    vec![
        asset("f:yard/1x1", "filler/residential", 1, 1),
        asset("f:yard/1x2", "filler/residential", 1, 2),
    ]
}

fn catalog(houses: &[GrowthAsset]) -> Vec<GrowthAsset> {
    let mut assets = fillers();
    assets.extend_from_slice(houses);
    assets
}

/// Flat world with a street along z = 1 and the given catalog.
fn world(houses: &[GrowthAsset]) -> World {
    let mut world = ChunkWorld::new(bounds(), FlatSource::new().unwrap()).unwrap();
    world.set_growth_catalog(catalog(houses));
    world.set_growth_seed(7);
    world
        .build_road_path(&[(0, 1), (80, 1)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    world
}

fn zone(world: &mut World, min: (i32, i32), max: (i32, i32)) {
    world.set_zone(min, max, "residential", "low").unwrap();
}

/// Every building of the rectangle once, with the number of its tiles inside.
fn standing(world: &mut World, min: (i32, i32), max: (i32, i32)) -> Vec<(PlacedBuilding, usize)> {
    let mut found = BTreeMap::<(i32, i32), (PlacedBuilding, usize)>::new();
    for z in min.1..=max.1 {
        for x in min.0..=max.0 {
            if let Some(placed) = world.building_at(x, z).unwrap() {
                found.entry(placed.origin).or_insert((placed, 0)).1 += 1;
            }
        }
    }
    found.into_values().collect()
}

fn ids(buildings: &[(PlacedBuilding, usize)]) -> Vec<&str> {
    let mut ids: Vec<_> = buildings
        .iter()
        .map(|(placed, _)| placed.asset_id.as_str())
        .collect();
    ids.sort_unstable();
    ids
}

fn covered(buildings: &[(PlacedBuilding, usize)]) -> usize {
    buildings.iter().map(|(_, tiles)| tiles).sum()
}

fn zoned(world: &mut World, x: i32, z: i32) -> bool {
    let data = decode_chunk(world.get(x / SIDE, z / SIDE).unwrap()).unwrap();
    let ZoneSection::V1(codes) = decode_zones_section(&data.zones).unwrap() else {
        return false;
    };
    codes[((z % SIDE) * SIDE + x % SIDE) as usize] != 0
}

const LOT: ((i32, i32), (i32, i32)) = ((4, 2), (7, 4));

fn grown_lot(houses: &[GrowthAsset]) -> World {
    let mut world = world(houses);
    zone(&mut world, LOT.0, LOT.1);
    world.run_growth_steps(3).unwrap();
    world
}

#[test]
fn a_four_by_three_zone_gets_the_house_and_fillers_in_the_remainder() {
    let mut world = grown_lot(&[house(3, 3)]);
    let buildings = standing(&mut world, LOT.0, LOT.1);
    assert_eq!(covered(&buildings), 12, "{buildings:?}");
    assert_eq!(ids(&buildings), ["b:house/3x3", "f:yard/1x1", "f:yard/1x2"]);
    assert!(buildings.iter().all(|(placed, _)| is_auto(placed)));
    assert!(zoned(&mut world, 4, 2));
}

#[test]
fn a_new_asset_rearranges_fillers_of_an_old_save() {
    let mut world = grown_lot(&[house(3, 3)]);
    let old_hash = world.growth_catalog_hash();

    world.set_growth_catalog(catalog(&[house(3, 3), house(4, 3)]));
    world.restore_growth_catalog_hash(Some(&old_hash));
    assert_eq!(world.saved_growth_catalog_hash(), old_hash);
    while world.growth_work().unwrap() {}

    let buildings = standing(&mut world, LOT.0, LOT.1);
    assert_eq!(ids(&buildings), ["b:house/4x3"]);
    assert_eq!(covered(&buildings), 12);
    assert_eq!(
        world.saved_growth_catalog_hash(),
        world.growth_catalog_hash()
    );
    assert!(!world.has_growth_work());
}

#[test]
fn a_new_asset_may_merge_two_neighbouring_remainders() {
    let zone_max = (11, 4);
    let mut world = world(&[house(3, 3)]);
    zone(&mut world, (4, 2), zone_max);
    world.run_growth_steps(3).unwrap();
    let before = standing(&mut world, (4, 2), zone_max);
    assert_eq!(covered(&before), 24, "{before:?}");
    assert!(before.len() > 2);
    let old_hash = world.growth_catalog_hash();

    world.set_growth_catalog(catalog(&[house(3, 3), house(2, 3)]));
    world.restore_growth_catalog_hash(Some(&old_hash));
    while world.growth_work().unwrap() {}

    let after = standing(&mut world, (4, 2), zone_max);
    assert_eq!(
        ids(&after),
        ["b:house/2x3", "b:house/3x3", "b:house/3x3"],
        "{after:?}"
    );
}

#[test]
fn saves_without_a_catalog_hash_are_not_rearranged() {
    let mut world = grown_lot(&[house(3, 3)]);
    world.set_growth_catalog(catalog(&[house(3, 3), house(4, 3)]));
    world.restore_growth_catalog_hash(None);
    assert!(!world.has_growth_work());
}

#[test]
fn a_player_building_is_never_replaced() {
    let mut world = world(&[house(3, 3)]);
    zone(&mut world, LOT.0, LOT.1);
    world.get(0, 0).unwrap();
    world
        .place_building("core:building/manual", (2, 2), (4, 2), 0)
        .unwrap();
    world.run_growth_steps(40).unwrap();
    let manual = world.building_at(4, 2).unwrap().unwrap();
    assert_eq!(manual.asset_id, "core:building/manual");
    assert!(!is_auto(&manual));
}

#[test]
fn no_demand_means_neither_buildings_nor_fillers_on_usable_land() {
    let mut world = world(&[]);
    world.set_growth_catalog(vec![
        asset("b:office/3x3", "office/low", 3, 3),
        asset("f:office/1x1", "filler/office", 1, 1),
    ]);
    world.set_zone(LOT.0, LOT.1, "office", "low").unwrap();
    world.run_growth_steps(40).unwrap();
    assert!(standing(&mut world, LOT.0, LOT.1).is_empty());
}

#[test]
fn growth_respects_zone_density_as_a_ceiling() {
    let mut tall = house(3, 3);
    tall.category = "residential/high".to_owned();
    tall.id = "b:tower/3x3".to_owned();
    let mut world = grown_lot(&[tall]);
    assert!(standing(&mut world, LOT.0, LOT.1)
        .iter()
        .all(|(placed, _)| placed.asset_id.starts_with("f:")));
}

#[test]
fn player_road_takes_a_filler_and_history_stays_consistent() {
    let mut world = grown_lot(&[house(3, 3)]);
    let filler = standing(&mut world, LOT.0, LOT.1)
        .into_iter()
        .map(|(placed, _)| placed)
        .find(|placed| placed.asset_id.starts_with("f:"))
        .unwrap();
    let x = filler.origin.0;
    let house_x = if x == 4 { 5 } else { 4 };
    // Houses block roads, fillers do not.
    assert!(world
        .build_road_path(
            &[(house_x, 8), (house_x, 2)],
            "street",
            RoadHeightMode::Follow,
            0.0
        )
        .is_err());
    world
        .build_road_path(&[(x, 8), (x, 2)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    assert!(world.take_building_changes().contains(&(0, 0)));
    assert!(world.building_at(x, 3).unwrap().is_none());

    world.undo().unwrap();
    world.redo().unwrap();
    assert!(world.building_at(x, 3).unwrap().is_none());
    assert!(world.building_at(house_x, 3).unwrap().is_some());
}

#[test]
fn undoing_an_earlier_step_keeps_grown_buildings() {
    let mut world = grown_lot(&[house(3, 3)]);
    let grown = standing(&mut world, LOT.0, LOT.1);
    world.undo().unwrap();
    assert_eq!(standing(&mut world, LOT.0, LOT.1), grown);
    assert!(!zoned(&mut world, 4, 2));
    world.redo().unwrap();
    assert_eq!(standing(&mut world, LOT.0, LOT.1), grown);
}

#[test]
fn redoing_a_road_displaces_buildings_grown_meanwhile() {
    let mut world = world(&[house(3, 3)]);
    zone(&mut world, LOT.0, LOT.1);
    world
        .build_road_path(&[(5, 8), (5, 3)], "street", RoadHeightMode::Follow, 0.0)
        .unwrap();
    world.undo().unwrap();
    world.redo().unwrap();
    world.undo().unwrap();
    world.run_growth_steps(3).unwrap();
    assert!(world.building_at(5, 3).unwrap().is_some());
    world.redo().unwrap();
    assert!(world.building_at(5, 3).unwrap().is_none());
}

#[test]
fn a_demolished_building_returns_after_thirty_seconds() {
    let mut world = grown_lot(&[house(3, 3)]);
    let home = standing(&mut world, LOT.0, LOT.1)
        .into_iter()
        .map(|(placed, _)| placed)
        .find(|placed| placed.asset_id.starts_with("b:"))
        .unwrap();
    let (x, z) = home.origin;
    world.remove_building(x, z).unwrap();
    world.run_growth_steps(14).unwrap();
    assert!(world.building_at(x, z).unwrap().is_none());
    world.run_growth_steps(1).unwrap();
    assert!(world.building_at(x, z).unwrap().is_some());
}

#[test]
fn work_slicing_and_frame_length_do_not_change_the_result() {
    let houses = [house(2, 2), house(3, 3), house(2, 3)];
    let mut first = world(&houses);
    let mut second = world(&houses);
    for world in [&mut first, &mut second] {
        zone(world, (4, 2), (30, 4));
    }
    first.run_growth_steps(12).unwrap();
    for _ in 0..(12 * 120) {
        second.advance_growth(1.0 / 60.0);
        second.growth_work().unwrap();
    }
    while second.growth_work().unwrap() {}
    assert!(!standing(&mut first, (4, 2), (30, 4)).is_empty());
    assert_eq!(first.modified_chunks(), second.modified_chunks());
}

#[test]
fn a_saved_world_loads_and_keeps_growing() {
    let mut original = grown_lot(&[house(3, 3)]);
    let hash = original.saved_growth_catalog_hash();
    let mut loaded = ChunkWorld::new(bounds(), FlatSource::new().unwrap()).unwrap();
    for (cx, cz, data) in original.modified_chunks() {
        loaded.put(cx, cz, data).unwrap();
    }
    loaded.set_growth_catalog(catalog(&[house(3, 3)]));
    loaded.restore_growth_catalog_hash(Some(&hash));
    assert_eq!(
        standing(&mut loaded, LOT.0, LOT.1),
        standing(&mut original, LOT.0, LOT.1)
    );
    zone(&mut loaded, (12, 2), (14, 4));
    loaded.run_growth_steps(2).unwrap();
    assert_eq!(covered(&standing(&mut loaded, (12, 2), (14, 4))), 9);
}

/// `cargo test -p sim-core --release growth_budget -- --ignored --nocapture`
#[test]
#[ignore = "timing measurement"]
fn growth_budget_on_a_64_by_64_zone() {
    let houses = [house(2, 2), house(3, 3), house(2, 3), house(4, 4)];
    let mut world = world(&houses);
    for z in [10, 19, 28, 37, 46, 55] {
        world
            .build_road_path(&[(0, z), (70, z)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
    }
    zone(&mut world, (0, 0), (63, 63));
    let mut units = Vec::<Duration>::new();
    for _ in 0..100 {
        world.advance_growth(2.0);
        loop {
            let start = Instant::now();
            let more = world.growth_work().unwrap();
            units.push(start.elapsed());
            if !more {
                break;
            }
        }
    }
    units.sort_unstable();
    let total: Duration = units.iter().sum();
    println!(
        "units {} total {total:?} median {:?} p99 {:?} max {:?}",
        units.len(),
        units[units.len() / 2],
        units[units.len() * 99 / 100],
        units.last().unwrap()
    );
}

#[test]
fn clearing_a_zone_removes_its_development_in_one_undo_step() {
    let mut world = grown_lot(&[house(3, 3)]);
    let before = standing(&mut world, LOT.0, LOT.1);
    assert!(!before.is_empty());
    world.clear_zone(LOT.0, LOT.1).unwrap();
    assert!(standing(&mut world, LOT.0, LOT.1).is_empty());
    assert!(!zoned(&mut world, 4, 2));
    world.undo().unwrap();
    assert_eq!(standing(&mut world, LOT.0, LOT.1), before);
    assert!(zoned(&mut world, 4, 2));
}

#[test]
fn special_building_clears_zone_and_survives_zone_removal() {
    let mut world = world(&[asset("core:building/mine", "special", 1, 1)]);
    world.get(0, 0).unwrap();
    zone(&mut world, (4, 2), (5, 2));
    assert!(zoned(&mut world, 4, 2));
    world
        .place_building("core:building/mine", (1, 1), (4, 2), 0)
        .unwrap();
    assert!(!zoned(&mut world, 4, 2));
    assert!(zoned(&mut world, 5, 2));
    world.clear_zone((4, 2), (5, 2)).unwrap();
    assert!(world.building_at(4, 2).unwrap().is_some());
}

#[test]
fn zone_clear_keeps_services_but_removes_manually_zoned_homes() {
    let mut home = asset("core:building/manual", "residential/low", 1, 1);
    home.growable = false;
    let mut world = world(&[home, asset("core:building/school", "civic/school", 1, 1)]);
    world.get(0, 0).unwrap();
    zone(&mut world, (4, 2), (5, 2));
    for (x, id) in [
        (4, "core:building/manual"),
        (5, "core:building/school"),
        (6, "core:building/manual"),
    ] {
        world.place_building(id, (1, 1), (x, 2), 0).unwrap();
    }
    assert!(zoned(&mut world, 6, 2));
    assert!(!zoned(&mut world, 5, 2));
    world.clear_zone((4, 2), (6, 2)).unwrap();
    assert!(world.building_at(4, 2).unwrap().is_none());
    assert!(world.building_at(5, 2).unwrap().is_some());
    assert!(world.building_at(6, 2).unwrap().is_none());
}

#[test]
fn only_front_row_faces_the_street() {
    let mut world = grown_lot(&[house(1, 1)]);
    let buildings = standing(&mut world, LOT.0, LOT.1);
    assert_eq!(covered(&buildings), 12);
    let houses: Vec<_> = buildings
        .iter()
        .filter(|(b, _)| b.asset_id.starts_with("b:"))
        .collect();
    assert!(!houses.is_empty());
    assert!(houses
        .iter()
        .all(|(b, _)| b.origin.1 == 2 && b.rotation == 0));
}

#[test]
fn manual_zone_rejects_other_kinds_and_upgrades_only_on_growth() {
    let mut world = world(&[
        house(1, 1),
        asset("b:medium/1x1", "residential/medium", 1, 1),
    ]);
    world.get(0, 0).unwrap();
    let at = (4, 2);
    world.place_building("b:house/1x1", (1, 1), at, 0).unwrap();
    assert!(zoned(&mut world, 4, 2));
    assert!(matches!(
        world.set_zone((3, 2), at, "office", "low"),
        Err(WorldError::Building(
            crate::world::BuildingErrorCode::FootprintOccupied
        ))
    ));
    assert!(!zoned(&mut world, 3, 2));
    world.set_zone(at, at, "residential", "medium").unwrap();
    assert_eq!(
        world.building_at(4, 2).unwrap().unwrap().asset_id,
        "b:house/1x1"
    );
    world.run_growth_steps(1).unwrap();
    assert_eq!(
        world.building_at(4, 2).unwrap().unwrap().asset_id,
        "b:medium/1x1"
    );
}

#[test]
fn changing_kind_removes_only_incompatible_fillers() {
    let mut world = grown_lot(&[house(3, 3)]);
    let tile = standing(&mut world, LOT.0, LOT.1)
        .into_iter()
        .find(|(b, _)| b.asset_id.starts_with("f:"))
        .unwrap()
        .0
        .origin;
    world.set_zone(tile, tile, "office", "low").unwrap();
    assert!(world.building_at(tile.0, tile.1).unwrap().is_none());
}

#[test]
fn zero_demand_does_not_turn_an_office_into_decoration() {
    let mut world = world(&[
        asset("b:office/low", "office/low", 1, 1),
        asset("b:office/high", "office/high", 1, 1),
        asset("f:office/yard", "filler/office", 1, 1),
    ]);
    world.get(0, 0).unwrap();
    world
        .place_building("b:office/low", (1, 1), (4, 2), 0)
        .unwrap();
    world.set_zone((4, 2), (4, 2), "office", "high").unwrap();
    world.run_growth_steps(3).unwrap();
    assert_eq!(
        world.building_at(4, 2).unwrap().unwrap().asset_id,
        "b:office/low"
    );
}
