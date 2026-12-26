use std::collections::{BTreeMap, BTreeSet, VecDeque};

use map_core::constants::{grid, map_generator};
use map_core::generator::{preset_ids, preset_json, GenerateError, Generator};
use map_core::normalizer::{validate_chunk, validate_seam, Direction, EdgeKind, CHUNK_SIDE};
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
    let chunk = Generator::new_with_fog_ring(u64::MAX, bounds, "mountains", 0)
        .unwrap()
        .generate_chunk(-1, -1)
        .unwrap();
    let bytes = encode_chunk(&ChunkData::from(&chunk)).unwrap();
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
    });
    assert_eq!(hash, 0x93a105508cea572c);
}

#[test]
fn all_presets_and_seeds_are_valid_deterministic_and_seamless() {
    let ids: Vec<_> = preset_ids().collect();
    assert_eq!(ids.len(), 6);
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
        if id != "bench_plateau" {
            assert_eq!(seed_results.len(), 3, "seeds must affect {id}");
        }
    }
}

#[test]
fn fog_ring_chunks_regenerate_byte_for_byte_for_supported_presets() {
    let ring = map_generator::FOG_RING_CHUNKS * grid::TILES_PER_CHUNK_EDGE;
    let playable_side = map_generator::REFERENCE_MAP_SIDE_TILES;
    let last_playable_chunk = playable_side / grid::TILES_PER_CHUNK_EDGE;
    let middle_chunk = last_playable_chunk / 2;
    let bounds = MapBounds {
        min_x: -ring,
        min_z: -ring,
        max_x: playable_side - 1 + ring,
        max_z: playable_side - 1 + ring,
    };
    let edge_chunks = [
        (-1, -1),
        (last_playable_chunk, -1),
        (-1, last_playable_chunk),
        (last_playable_chunk, last_playable_chunk),
        (-1, middle_chunk),
        (last_playable_chunk, middle_chunk),
        (middle_chunk, -1),
        (middle_chunk, last_playable_chunk),
    ];
    for id in [
        "plain",
        "coast",
        "river-valley",
        "mountains",
        "bench_plateau",
    ] {
        for seed in [0, 42, u64::MAX] {
            let generator = Generator::new(seed, bounds, id, 0).unwrap();
            for (cx, cz) in edge_chunks {
                let first =
                    encode_chunk(&ChunkData::from(&generator.generate_chunk(cx, cz).unwrap()))
                        .unwrap();
                let second =
                    encode_chunk(&ChunkData::from(&generator.generate_chunk(cx, cz).unwrap()))
                        .unwrap();
                assert_eq!(first, second, "{id}, seed {seed}, chunk ({cx}, {cz})");
            }
        }
    }
}

#[test]
fn benchmark_plateau_is_flat_and_dry_at_the_playable_boundary() {
    let side = map_generator::REGIONAL_HIGHWAYS_SECOND_COUNT_MIN_MAP_SIDE_TILES;
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: side - 1,
        max_z: side - 1,
    };
    let last_chunk = side / grid::TILES_PER_CHUNK_EDGE - 1;
    let mut height = None;
    for seed in [0, 42, u64::MAX] {
        let generator = Generator::new_with_fog_ring(seed, bounds, "bench_plateau", 0).unwrap();
        assert_eq!(generator.regional_highway_count_for_bounds(bounds), 0);
        for (cx, cz) in [
            (-1, -1),
            (0, 0),
            (last_chunk, last_chunk),
            (last_chunk + 1, 0),
        ] {
            let chunk = generator.generate_chunk(cx, cz).unwrap();
            let height = *height.get_or_insert(chunk.tiles[0].corners[0]);
            assert!(height > 0);
            assert!(chunk.tiles.iter().all(|tile| tile.corners == [height; 4]));
            assert!(chunk.water_mask.iter().all(|&byte| byte == 0));
        }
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
        assert!(average(&coast, 0, 4) <= 0.0);
        assert!(average(&coast, 7, 4) > 0.0);
        let islands = Generator::new(seed, bounds, "islands", 0).unwrap();
        assert!(average(&islands, 0, 0) <= 0.0);
        assert!(average(&islands, 4, 5) > 0.0);
        let valley = Generator::new(seed, bounds, "river-valley", 0).unwrap();
        assert!(average(&valley, 4, 4) < average(&valley, 4, 0));
        let plain = Generator::new(seed, bounds, "plain", 0).unwrap();
        let mountains = Generator::new(seed, bounds, "mountains", 0).unwrap();
        assert!(average(&mountains, 4, 4) > average(&plain, 4, 4));
    }
}

#[test]
fn generated_water_mask_is_preserved_in_world_format() {
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 127,
        max_z: 127,
    };
    let generator = Generator::new(42, bounds, "coast", 0).unwrap();
    let wet = generator.generate_chunk(0, 0).unwrap();
    let mixed = generator.generate_chunk(2, 0).unwrap();
    assert!(wet.water_mask.iter().all(|byte| *byte == u8::MAX));
    assert!(mixed.water_mask.iter().any(|byte| *byte != 0));
    assert!(mixed.water_mask.iter().any(|byte| *byte != u8::MAX));
    for chunk in [&wet, &mixed] {
        let encoded = encode_chunk(&ChunkData::from(chunk)).unwrap();
        assert_eq!(decode_chunk(&encoded).unwrap().water_mask, chunk.water_mask);
    }
    let interior = wet.tiles.iter().enumerate().find(|(index, tile)| {
        let x = index % 16;
        let z = index / 16;
        if !(x >= 3 && x + 3 < 16 && z >= 3 && z + 3 < 16) {
            return false;
        }
        [
            z * 16 + x - 1,
            z * 16 + x + 1,
            (z - 1) * 16 + x,
            (z + 1) * 16 + x,
        ]
        .into_iter()
        .all(|neighbor| wet.water_mask[neighbor / 8] & (1 << (neighbor % 8)) != 0)
            && tile.corners == [0; 4]
            && tile.edge_flags == 0
    });
    assert!(interior.is_some(), "coastal water needs an interior tile");
}

#[test]
fn generated_water_is_flat_at_shores_and_chunk_boundaries() {
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 127,
        max_z: 127,
    };
    for id in preset_ids() {
        for seed in [0, 42, u64::MAX] {
            for erosion in [false, true] {
                let mut generator = Generator::new(seed, bounds, id, 7).unwrap();
                generator.set_erosion_enabled(erosion);
                for cz in 0..8 {
                    for cx in 0..8 {
                        let chunk = generator.generate_chunk(cx, cz).unwrap();
                        for (index, tile) in chunk.tiles.iter().enumerate() {
                            if chunk.water_mask[index / 8] & (1 << (index % 8)) == 0 {
                                continue;
                            }
                            let context = format!(
                                "{id} seed={seed} erosion={erosion} chunk=({cx},{cz}) tile={index}"
                            );
                            if erosion {
                                // Rivers follow the terrain: never below the sea, at most one step of slope.
                                let low = *tile.corners.iter().min().unwrap();
                                let high = *tile.corners.iter().max().unwrap();
                                assert!(
                                    low >= 7 && high - low <= 1,
                                    "{context}: {:?}",
                                    tile.corners
                                );
                            } else {
                                assert_eq!(tile.corners, [7; 4], "{context}");
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn river_water_edges_do_not_form_artificial_cliffs() {
    let size = CHUNK_SIDE * 8;
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: size as i32 - 1,
        max_z: size as i32 - 1,
    };
    let generator = Generator::new(42, bounds, "river-valley", 0).unwrap();
    let mut water = vec![false; size * size];
    let mut tiles = vec![None; size * size];
    for cz in 0..size / CHUNK_SIDE {
        for cx in 0..size / CHUNK_SIDE {
            let chunk = generator.generate_chunk(cx as i32, cz as i32).unwrap();
            for z in 0..CHUNK_SIDE {
                for x in 0..CHUNK_SIDE {
                    let chunk_index = z * CHUNK_SIDE + x;
                    let map_index = (cz * CHUNK_SIDE + z) * size + cx * CHUNK_SIDE + x;
                    water[map_index] = chunk.water_mask[chunk_index / u8::BITS as usize]
                        & (1 << (chunk_index % u8::BITS as usize))
                        != 0;
                    tiles[map_index] = Some(chunk.tiles[chunk_index]);
                }
            }
        }
    }

    let mut checked_bank_edges = 0;
    for z in 0..size {
        for x in 0..size {
            let index = z * size + x;
            for (dx, dz, direction, opposite) in [
                (0isize, 1isize, Direction::North, Direction::South),
                (1, 0, Direction::East, Direction::West),
                (0, -1, Direction::South, Direction::North),
                (-1, 0, Direction::West, Direction::East),
            ] {
                let nx = x as isize + dx;
                let nz = z as isize + dz;
                if nx < 0 || nz < 0 || nx >= size as isize || nz >= size as isize {
                    continue;
                }
                let neighbor = nz as usize * size + nx as usize;
                if water[index] == water[neighbor] {
                    continue;
                }
                let own_edge = tiles[index].unwrap().edge(direction);
                let neighbor_edge = tiles[neighbor].unwrap().edge(opposite);
                assert_ne!(own_edge, Some(EdgeKind::Cliff), "tile=({x},{z})");
                assert_ne!(neighbor_edge, Some(EdgeKind::Cliff), "tile=({nx},{nz})");
                checked_bank_edges += 1;
            }
        }
    }
    assert!(checked_bank_edges > 0);
}

#[test]
fn mountains_have_sloped_high_ground_instead_of_flat_terraces() {
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 127,
        max_z: 127,
    };
    for seed in [0, 42, u64::MAX] {
        let generator = Generator::new(seed, bounds, "mountains", 0).unwrap();
        let mut high = 0;
        let mut slopes = 0;
        for cz in 0..8 {
            for cx in 0..8 {
                let chunk = generator.generate_chunk(cx, cz).unwrap();
                for tile in chunk.tiles {
                    if tile.corners.iter().all(|height| *height >= 10) {
                        high += 1;
                        if tile.corners.iter().any(|height| *height != tile.corners[0]) {
                            slopes += 1;
                        }
                    }
                }
            }
        }
        assert!(
            high > 0 && slopes * 4 > high,
            "seed={seed}: {slopes}/{high}"
        );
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
    assert_eq!(low.water_mask, high.water_mask);
}

#[test]
fn city_metrics_cover_every_preset_seed_and_size() {
    let side = map_core::normalizer::CHUNK_SIDE;
    for size in [128usize, 1024] {
        let bounds = MapBounds {
            min_x: 0,
            min_z: 0,
            max_x: size as i32 - 1,
            max_z: size as i32 - 1,
        };
        for id in preset_ids() {
            let preset: serde_json::Value = serde_json::from_str(preset_json(id).unwrap()).unwrap();
            for seed in [0, 42, u64::MAX] {
                let generator = Generator::new(seed, bounds, id, 0).unwrap();
                let mut water = vec![false; size * size];
                let mut buildable = 0usize;
                let mut water_count = 0usize;
                let mut cliffs = 0usize;
                for cz in 0..size / side {
                    for cx in 0..size / side {
                        let chunk = generator.generate_chunk(cx as i32, cz as i32).unwrap();
                        for z in 0..side {
                            for x in 0..side {
                                let i = z * side + x;
                                let wet = chunk.water_mask[i / 8] & (1 << (i % 8)) != 0;
                                water[(cz * side + z) * size + cx * side + x] = wet;
                                water_count += usize::from(wet);
                                let tile = &chunk.tiles[i];
                                if wet {
                                    let low = *tile.corners.iter().min().unwrap();
                                    let high = *tile.corners.iter().max().unwrap();
                                    assert!(
                                        low >= 0 && high - low <= 1,
                                        "{id} {seed} {size}: steep water near {}, {}: {:?}",
                                        cx * side + x,
                                        cz * side + z,
                                        tile.corners
                                    );
                                }
                                if !wet
                                    && [
                                        Direction::North,
                                        Direction::East,
                                        Direction::South,
                                        Direction::West,
                                    ]
                                    .into_iter()
                                    .any(|d| tile.edge(d) == Some(EdgeKind::Cliff))
                                {
                                    cliffs += 1;
                                }
                                if !wet
                                    && tile.corners.iter().all(|h| *h == tile.corners[0])
                                    && tile.edge_flags == 0
                                {
                                    buildable += 1;
                                }
                            }
                        }
                    }
                }
                let components = |target: bool| {
                    let mut seen = vec![false; water.len()];
                    let mut sizes = Vec::new();
                    for start in 0..water.len() {
                        if seen[start] || water[start] != target {
                            continue;
                        }
                        let mut queue = VecDeque::from([start]);
                        seen[start] = true;
                        let mut count = 0;
                        while let Some(i) = queue.pop_front() {
                            count += 1;
                            let x = i % size;
                            let z = i / size;
                            for neighbor in [
                                (x > 0).then(|| i - 1),
                                (x + 1 < size).then(|| i + 1),
                                (z > 0).then(|| i - size),
                                (z + 1 < size).then(|| i + size),
                            ]
                            .into_iter()
                            .flatten()
                            {
                                if !seen[neighbor] && water[neighbor] == target {
                                    seen[neighbor] = true;
                                    queue.push_back(neighbor);
                                }
                            }
                        }
                        sizes.push(count);
                    }
                    sizes
                };
                let water_components = components(true);
                let land_components = components(false);
                let water_fraction = water_count as f64 / water.len() as f64;
                let buildable_fraction = buildable as f64 / (water.len() - water_count) as f64;
                let largest_water = water_components
                    .iter()
                    .max()
                    .map_or(0.0, |&largest| largest as f64 / water_count as f64);
                eprintln!("{id} {seed} {size}: buildable={buildable_fraction:.3} water={water_fraction:.3} largest={largest_water:.3} cliffs={cliffs}");
                // B-14: the slope-limited relief leaves no natural cliffs on dry land.
                assert_eq!(cliffs, 0, "{id} {seed} {size}: dry tiles with cliffs");
                assert!(
                    buildable_fraction >= preset["min_buildable_fraction"].as_f64().unwrap(),
                    "{id} {seed} {size}: {buildable_fraction}"
                );
                assert!(
                    (preset["min_water_fraction"].as_f64().unwrap()
                        ..=preset["max_water_fraction"].as_f64().unwrap())
                        .contains(&water_fraction),
                    "{id} {seed} {size}: {water_fraction}"
                );
                assert!(
                    largest_water >= preset["min_largest_water_fraction"].as_f64().unwrap(),
                    "{id} {seed} {size}: {largest_water}"
                );
                assert!(
                    water_components
                        .iter()
                        .all(|n| *n
                            >= preset["min_water_component_tiles"].as_u64().unwrap() as usize),
                    "{id} {seed} {size}: water {water_components:?}"
                );
                assert!(
                    land_components.iter().all(
                        |n| *n >= preset["min_land_component_tiles"].as_u64().unwrap() as usize
                    ),
                    "{id} {seed} {size}: land {land_components:?}"
                );
            }
        }
    }
}

#[test]
fn erosion_toggle_preserves_b06_and_creates_contiguous_river() {
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 127,
        max_z: 127,
    };
    let side = (i64::from(bounds.max_x) - i64::from(bounds.min_x) + 1) as usize;
    let min_chunk_x = bounds.min_x.div_euclid(CHUNK_SIDE as i32);
    let min_chunk_z = bounds.min_z.div_euclid(CHUNK_SIDE as i32);
    let max_chunk_x = bounds.max_x.div_euclid(CHUNK_SIDE as i32);
    let max_chunk_z = bounds.max_z.div_euclid(CHUNK_SIDE as i32);
    let enabled = Generator::new(42, bounds, "river-valley", 0).unwrap();
    let mut disabled = enabled.clone();
    disabled.set_erosion_enabled(false);

    let mut enabled_water_tiles = 0;
    let mut disabled_water_tiles = 0;
    let mut enabled_water = vec![false; side * side];
    let mut disabled_water = vec![false; side * side];
    let mut eroded_dry_tiles = 0;
    for cz in min_chunk_z..=max_chunk_z {
        for cx in min_chunk_x..=max_chunk_x {
            let enabled_chunk = enabled.generate_chunk(cx, cz).unwrap();
            let disabled_chunk = disabled.generate_chunk(cx, cz).unwrap();
            for z in 0..CHUNK_SIDE {
                for x in 0..CHUNK_SIDE {
                    let chunk_index = z * CHUNK_SIDE + x;
                    let map_index = (((cz - min_chunk_z) as usize * CHUNK_SIDE + z) * side)
                        + (cx - min_chunk_x) as usize * CHUNK_SIDE
                        + x;
                    let enabled_wet = enabled_chunk.water_mask[chunk_index / u8::BITS as usize]
                        & (1 << (chunk_index % u8::BITS as usize))
                        != 0;
                    let disabled_wet = disabled_chunk.water_mask[chunk_index / u8::BITS as usize]
                        & (1 << (chunk_index % u8::BITS as usize))
                        != 0;
                    enabled_water[map_index] = enabled_wet;
                    disabled_water[map_index] = disabled_wet;
                    if !enabled_wet
                        && !disabled_wet
                        && enabled_chunk.tiles[chunk_index].corners
                            != disabled_chunk.tiles[chunk_index].corners
                    {
                        eroded_dry_tiles += 1;
                    }
                }
            }
            enabled_water_tiles += enabled_chunk
                .water_mask
                .iter()
                .map(|byte| byte.count_ones())
                .sum::<u32>();
            disabled_water_tiles += disabled_chunk
                .water_mask
                .iter()
                .map(|byte| byte.count_ones())
                .sum::<u32>();
        }
    }
    assert!(enabled_water_tiles > disabled_water_tiles);
    assert!(
        eroded_dry_tiles > 0,
        "erosion must alter dry channel terrain"
    );
    let river_crosses_chunk_seam = (0..side).any(|z| {
        (CHUNK_SIDE - 1..side - 1).step_by(CHUNK_SIDE).any(|x| {
            let left = z * side + x;
            let right = left + 1;
            enabled_water[left]
                && enabled_water[right]
                && (enabled_water[left] != disabled_water[left]
                    || enabled_water[right] != disabled_water[right])
        })
    }) || (CHUNK_SIDE - 1..side - 1).step_by(CHUNK_SIDE).any(|z| {
        (0..side).any(|x| {
            let top = z * side + x;
            let bottom = top + side;
            enabled_water[top]
                && enabled_water[bottom]
                && (enabled_water[top] != disabled_water[top]
                    || enabled_water[bottom] != disabled_water[bottom])
        })
    });
    assert!(
        river_crosses_chunk_seam,
        "generated rivers must cross chunk seams"
    );

    let mut reached = vec![false; enabled_water.len()];
    let mut queue = VecDeque::new();
    for (index, water) in disabled_water.iter().enumerate() {
        if *water {
            reached[index] = true;
            queue.push_back(index);
        }
    }
    while let Some(index) = queue.pop_front() {
        let x = index % side;
        let z = index / side;
        for neighbor in [
            x.checked_sub(1).map(|nx| z * side + nx),
            (x + 1 < side).then_some(index + 1),
            z.checked_sub(1).map(|nz| nz * side + x),
            (z + 1 < side).then_some(index + side),
        ]
        .into_iter()
        .flatten()
        {
            if enabled_water[neighbor] && !reached[neighbor] {
                reached[neighbor] = true;
                queue.push_back(neighbor);
            }
        }
    }
    assert!(
        enabled_water
            .iter()
            .zip(disabled_water.iter())
            .zip(reached.iter())
            .all(|((enabled, base), reached)| !enabled || *base || *reached),
        "every added river tile must connect to an existing water body"
    );
}
