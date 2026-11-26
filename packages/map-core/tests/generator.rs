use std::collections::{BTreeMap, BTreeSet};

use map_core::generator::{preset_ids, preset_json, GenerateError, Generator};
use map_core::normalizer::{validate_chunk, validate_seam, Direction};
use world_format::{decode_chunk, encode_chunk, ChunkData, MapBounds};

const BOUNDS: MapBounds = MapBounds {
    min_x: -32,
    min_z: -32,
    max_x: 31,
    max_z: 31,
};

#[test]
fn generated_chunk_matches_wasm_golden() {
    let bounds = MapBounds {
        min_x: -16,
        min_z: -16,
        max_x: 15,
        max_z: 15,
    };
    let chunk = Generator::new(u64::MAX, bounds, "mountains", 0)
        .unwrap()
        .generate_chunk(-1, -1)
        .unwrap();
    let bytes = encode_chunk(&ChunkData::from(&chunk)).unwrap();
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
    });
    assert_eq!(hash, 0x3e2d659b30942829);
}

#[test]
fn all_presets_and_seeds_are_valid_deterministic_and_seamless() {
    let ids: Vec<_> = preset_ids().collect();
    assert_eq!(ids.len(), 5);
    for id in ids {
        let json: serde_json::Value = serde_json::from_str(preset_json(id).unwrap()).unwrap();
        assert_eq!(json["id"], id);
        let mut seed_results = BTreeSet::new();
        for seed in [0, 42, u64::MAX] {
            let generator = Generator::new(seed, BOUNDS, id, 0).unwrap();
            let positions: Vec<_> = (-2..=1)
                .flat_map(|z| (-2..=1).map(move |x| (x, z)))
                .collect();
            let mut chunks = BTreeMap::new();
            for &(cx, cz) in &positions {
                let chunk = generator.generate_chunk(cx, cz).unwrap();
                validate_chunk(&chunk).unwrap();
                let data = ChunkData::from(&chunk);
                assert_eq!(decode_chunk(&encode_chunk(&data).unwrap()).unwrap(), data);
                chunks.insert((cx, cz), chunk);
            }
            for (&(cx, cz), chunk) in &chunks {
                if let Some(east) = chunks.get(&(cx + 1, cz)) {
                    validate_seam(chunk, east, Direction::East).unwrap();
                    validate_seam(east, chunk, Direction::West).unwrap();
                }
                if let Some(north) = chunks.get(&(cx, cz + 1)) {
                    validate_seam(chunk, north, Direction::North).unwrap();
                    validate_seam(north, chunk, Direction::South).unwrap();
                }
            }
            for mut state in [1u64, 29, 1001] {
                let mut shuffled = positions.clone();
                for index in (1..shuffled.len()).rev() {
                    state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
                    shuffled.swap(index, (state % (index as u64 + 1)) as usize);
                }
                for (cx, cz) in shuffled {
                    assert_eq!(generator.generate_chunk(cx, cz).unwrap(), chunks[&(cx, cz)]);
                }
            }

            seed_results.insert(encode_chunk(&ChunkData::from(&chunks[&(0, 0)])).unwrap());
        }
        assert_eq!(seed_results.len(), 3, "seeds must affect {id}");
    }
}

#[test]
fn presets_produce_distinct_terrain_profiles() {
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 127,
        max_z: 127,
    };
    let average = |generator: &Generator, cx, cz| {
        let chunk = generator.generate_chunk(cx, cz).unwrap();
        let heights: Vec<_> = chunk.tiles.iter().flat_map(|tile| tile.corners).collect();
        heights.iter().map(|height| i64::from(*height)).sum::<i64>() as f64 / heights.len() as f64
    };
    for seed in [0, 42, u64::MAX] {
        let coast = Generator::new(seed, bounds, "coast", 0).unwrap();
        assert!(average(&coast, 0, 4) < 0.0);
        assert!(average(&coast, 7, 4) > 0.0);
        let islands = Generator::new(seed, bounds, "islands", 0).unwrap();
        assert!(average(&islands, 0, 0) < 0.0);
        assert!(average(&islands, 4, 4) > 0.0);
        let valley = Generator::new(seed, bounds, "river-valley", 0).unwrap();
        assert!(average(&valley, 4, 4) < average(&valley, 4, 0));
        let plain = Generator::new(seed, bounds, "plain", 0).unwrap();
        let mountains = Generator::new(seed, bounds, "mountains", 0).unwrap();
        assert!(average(&mountains, 4, 4) > average(&plain, 4, 4));
    }
}

#[test]
fn extreme_sea_levels_do_not_overflow() {
    for sea in [i16::MIN, i16::MAX] {
        let generator = Generator::new(0, BOUNDS, "mountains", sea).unwrap();
        let west = generator.generate_chunk(0, 0).unwrap();
        let east = generator.generate_chunk(1, 0).unwrap();
        validate_chunk(&west).unwrap();
        validate_seam(&west, &east, Direction::East).unwrap();
    }
}

#[test]
fn finite_bounds_partial_chunks_and_extreme_coordinates_are_supported() {
    let bounds = MapBounds {
        min_x: i32::MIN,
        min_z: -1,
        max_x: i32::MIN + 17,
        max_z: 0,
    };
    let generator = Generator::new(u64::MAX, bounds, "coast", 12).unwrap();
    let left = i32::MIN.div_euclid(map_core::normalizer::CHUNK_SIDE as i32);
    let first = generator.generate_chunk(left, -1).unwrap();
    let second = generator.generate_chunk(left + 1, -1).unwrap();
    validate_seam(&first, &second, Direction::East).unwrap();
    assert!(matches!(
        generator.generate_chunk(left + 2, -1),
        Err(GenerateError::ChunkOutsideBounds { .. })
    ));
    assert!(matches!(
        Generator::new(0, BOUNDS, "missing", 0),
        Err(GenerateError::UnknownPreset(_))
    ));
    assert!(matches!(
        Generator::new(
            0,
            MapBounds {
                min_x: 1,
                max_x: 0,
                ..BOUNDS
            },
            "plain",
            0
        ),
        Err(GenerateError::InvalidBounds)
    ));
}

#[test]
fn sea_level_shifts_terrain_in_steps() {
    let low = Generator::new(5, BOUNDS, "plain", 0)
        .unwrap()
        .generate_chunk(0, 0)
        .unwrap();
    let high = Generator::new(5, BOUNDS, "plain", 10)
        .unwrap()
        .generate_chunk(0, 0)
        .unwrap();
    for (a, b) in low.tiles.iter().zip(high.tiles.iter()) {
        for (x, y) in a.corners.iter().zip(b.corners) {
            assert_eq!(i32::from(y) - i32::from(*x), 10);
        }
        assert_eq!(a.surface, b.surface);
        assert_eq!(a.edge_flags, b.edge_flags);
    }
}
