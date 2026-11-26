use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use map_core::constants::terrain;
use map_core::normalizer::{
    normalize, validate_chunk, validate_seam, Direction, EdgeKind, NormalizeConfig, NormalizeError,
    NormalizedChunk, Surface, ValidationError, CHUNK_SIDE, HALO_TILES, INPUT_SAMPLES, INPUT_SIDE,
};

fn samples_for(cx: i32, cz: i32, height: impl Fn(i32, i32) -> f64) -> Vec<f64> {
    let mut samples = Vec::with_capacity(INPUT_SAMPLES);
    for z in 0..INPUT_SIDE {
        for x in 0..INPUT_SIDE {
            let world_x = cx * CHUNK_SIDE as i32 + x as i32 - HALO_TILES as i32;
            let world_z = cz * CHUNK_SIDE as i32 + z as i32 - HALO_TILES as i32;
            samples.push(height(world_x, world_z));
        }
    }
    samples
}

fn hash(chunk: &NormalizedChunk) -> u64 {
    let mut state = DefaultHasher::new();
    chunk.hash(&mut state);
    state.finish()
}

fn shuffled(mut positions: Vec<(i32, i32)>, mut state: u64) -> Vec<(i32, i32)> {
    for index in (1..positions.len()).rev() {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
        positions.swap(index, (state as usize) % (index + 1));
    }
    positions
}

fn noise(x: i32, z: i32) -> f64 {
    let mut value =
        (x as u64).wrapping_mul(0x9e3779b97f4a7c15) ^ (z as u64).wrapping_mul(0xbf58476d1ce4e5b9);
    value ^= value >> 30;
    value = value.wrapping_mul(0xbf58476d1ce4e5b9);
    value ^= value >> 27;
    ((value % 81) as i32 - 40) as f64 * terrain::HEIGHT_STEP_METERS
}

#[test]
fn chunk_order_does_not_change_hashes_or_seams() {
    let positions: Vec<_> = (-1..=1)
        .flat_map(|z| (-1..=1).map(move |x| (x, z)))
        .collect();
    let fields: [fn(i32, i32) -> f64; 3] = [
        |_, _| 10.0 * terrain::HEIGHT_STEP_METERS,
        |x, _| if x < CHUNK_SIDE as i32 { 0.0 } else { 200.0 },
        noise,
    ];
    for field in fields {
        let mut baseline = BTreeMap::new();
        for &(x, z) in &positions {
            let chunk = normalize(&samples_for(x, z, field), &NormalizeConfig::default()).unwrap();
            validate_chunk(&chunk).unwrap();
            baseline.insert((x, z), chunk);
        }
        for (&(x, z), chunk) in &baseline {
            if let Some(east) = baseline.get(&(x + 1, z)) {
                validate_seam(chunk, east, Direction::East).unwrap();
                validate_seam(east, chunk, Direction::West).unwrap();
            }
            if let Some(north) = baseline.get(&(x, z + 1)) {
                validate_seam(chunk, north, Direction::North).unwrap();
                validate_seam(north, chunk, Direction::South).unwrap();
            }
        }
        let expected: BTreeMap<_, _> = baseline
            .iter()
            .map(|(&position, chunk)| (position, hash(chunk)))
            .collect();
        for seed in 1..=12 {
            let mut actual = BTreeMap::new();
            for (x, z) in shuffled(positions.clone(), seed) {
                let chunk =
                    normalize(&samples_for(x, z, field), &NormalizeConfig::default()).unwrap();
                actual.insert((x, z), hash(&chunk));
            }
            assert_eq!(actual, expected);
        }
    }
}

#[test]
fn smooths_small_spikes_but_preserves_a_sharp_cliff() {
    let step = terrain::HEIGHT_STEP_METERS;
    let bump = samples_for(0, 0, |x, z| if x == 8 && z == 8 { 2.0 * step } else { 0.0 });
    let chunk = normalize(&bump, &NormalizeConfig::default()).unwrap();
    assert!(chunk.tiles.iter().all(|tile| {
        tile.corners == [0; 4]
            && [
                Direction::North,
                Direction::East,
                Direction::South,
                Direction::West,
            ]
            .into_iter()
            .all(|direction| tile.edge(direction) == Some(EdgeKind::None))
    }));

    let wall = samples_for(0, 0, |x, _| if x < 8 { 0.0 } else { 20.0 * step });
    let chunk = normalize(&wall, &NormalizeConfig::default()).unwrap();
    assert!(chunk.tiles.iter().any(|tile| {
        [
            Direction::North,
            Direction::East,
            Direction::South,
            Direction::West,
        ]
        .into_iter()
        .any(|direction| tile.edge(direction) == Some(EdgeKind::Cliff))
    }));
    assert_eq!(chunk.tile(2, 2).unwrap().corners, [0; 4]);
    assert_eq!(chunk.tile(12, 2).unwrap().corners, [20; 4]);
}

#[test]
fn natural_terrain_has_only_flush_edges_or_cliffs() {
    const NW: usize = 0;
    const NE: usize = 1;
    const SE: usize = 2;
    const SW: usize = 3;
    let fields: [fn(i32, i32) -> f64; 3] = [
        noise,
        |x, z| (x + z) as f64 * 1.3 * terrain::HEIGHT_STEP_METERS,
        |x, z| ((x * 7 + z * 3) % 11) as f64 * 0.8 * terrain::HEIGHT_STEP_METERS,
    ];
    let directions = [
        Direction::North,
        Direction::East,
        Direction::South,
        Direction::West,
    ];
    for field in fields {
        for (cx, cz) in [(0, 0), (-1, 2)] {
            let chunk =
                normalize(&samples_for(cx, cz, field), &NormalizeConfig::default()).unwrap();
            validate_chunk(&chunk).unwrap();
            for tile in &chunk.tiles {
                for direction in directions {
                    assert_ne!(tile.edge(direction), Some(EdgeKind::RetainingWall));
                }
            }
            let pairs = |a: usize, b: usize, x: usize, z: usize| {
                let (Some(own), Some(other)) = (chunk.tile(x, z), chunk.tile(a, b)) else {
                    return Vec::new();
                };
                let joined: [(usize, usize); 2] = if a > x {
                    [(NE, NW), (SE, SW)]
                } else {
                    [(NW, SW), (NE, SE)]
                };
                joined
                    .into_iter()
                    .map(|(o, n)| (i32::from(own.corners[o]) - i32::from(other.corners[n])).abs())
                    .collect()
            };
            for z in 0..CHUNK_SIDE {
                for x in 0..CHUNK_SIDE {
                    for gap in pairs(x + 1, z, x, z)
                        .into_iter()
                        .chain(pairs(x, z + 1, x, z))
                    {
                        assert!(
                            gap == 0 || gap >= terrain::NATURAL_CLIFF_MIN_STEPS,
                            "tile {x},{z}: corner gap {gap}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn assigns_surfaces_from_height_and_slope() {
    let step = terrain::HEIGHT_STEP_METERS;
    for (height, expected) in [
        (0.0, Surface::Sand),
        (10.0 * step, Surface::Grass),
        (40.0 * step, Surface::Grass),
    ] {
        let chunk = normalize(&vec![height; INPUT_SAMPLES], &NormalizeConfig::default()).unwrap();
        assert!(chunk
            .tiles
            .iter()
            .all(|tile| tile.surface == expected as u8));
    }
    let cliff = samples_for(0, 0, |x, _| if x < 8 { 10.0 } else { 40.0 } * step);
    let chunk = normalize(&cliff, &NormalizeConfig::default()).unwrap();
    let directions = [
        Direction::North,
        Direction::East,
        Direction::South,
        Direction::West,
    ];
    assert!(chunk
        .tiles
        .iter()
        .any(|tile| tile.surface == Surface::Rock as u8));
    for tile in &chunk.tiles {
        let at_cliff = directions
            .into_iter()
            .any(|direction| tile.edge(direction) == Some(EdgeKind::Cliff));
        let expected = if at_cliff {
            Surface::Rock
        } else {
            Surface::Grass
        };
        assert_eq!(tile.surface, expected as u8);
    }
    for field in [
        |x: i32, _: i32| (x.div_euclid(4) + 10) as f64 * terrain::HEIGHT_STEP_METERS,
        |x: i32, _: i32| (x + 10) as f64 * terrain::HEIGHT_STEP_METERS,
    ] {
        let chunk = normalize(&samples_for(0, 0, field), &NormalizeConfig::default()).unwrap();
        assert!(chunk
            .tiles
            .iter()
            .any(|tile| tile.corners.iter().min() != tile.corners.iter().max()));
        assert!(chunk
            .tiles
            .iter()
            .all(|tile| tile.surface == Surface::Grass as u8));
    }

    let slope = samples_for(0, 0, |x, _| (x + 10) as f64 * step);
    let chunk = normalize(&slope, &NormalizeConfig::default()).unwrap();
    assert!(chunk.tiles.iter().all(|tile| {
        [
            Direction::North,
            Direction::East,
            Direction::South,
            Direction::West,
        ]
        .into_iter()
        .all(|direction| tile.edge(direction) == Some(EdgeKind::None))
    }));
}

#[test]
fn scales_compresses_and_clamps_finite_extremes() {
    let step = terrain::HEIGHT_STEP_METERS;
    let config = NormalizeConfig {
        vertical_scale: 2.0,
        peak_start_meters: 2.0 * step,
        peak_compression: 0.5,
        min_height_steps: -10,
        max_height_steps: 10,
        ..NormalizeConfig::default()
    };
    for (height, expected) in [(5.0 * step, 6), (f64::MAX, 10), (-f64::MAX, -10)] {
        let chunk = normalize(&vec![height; INPUT_SAMPLES], &config).unwrap();
        assert!(chunk.tiles.iter().all(|tile| tile.corners == [expected; 4]));
    }
    let extremes = samples_for(0, 0, |x, _| if x < 8 { -f64::MAX } else { f64::MAX });
    validate_chunk(&normalize(&extremes, &config).unwrap()).unwrap();

    let tiny_compression = NormalizeConfig {
        peak_start_meters: 0.0,
        peak_compression: 1e-308,
        ..config
    };
    let chunk = normalize(&vec![f64::MAX; INPUT_SAMPLES], &tiny_compression).unwrap();
    assert!(chunk.tiles.iter().all(|tile| tile.corners == [1; 4]));
}

#[test]
fn rejects_invalid_inputs_and_detects_broken_edges() {
    let config = NormalizeConfig::default();
    assert!(matches!(
        normalize(&[], &config),
        Err(NormalizeError::InvalidSampleCount { .. })
    ));
    let mut samples = vec![0.0; INPUT_SAMPLES];
    samples[3] = f64::NAN;
    assert_eq!(
        normalize(&samples, &config),
        Err(NormalizeError::NonFiniteSample { index: 3 })
    );
    samples[3] = 0.0;
    assert_eq!(
        normalize(
            &samples,
            &NormalizeConfig {
                vertical_scale: 0.0,
                ..config
            }
        ),
        Err(NormalizeError::InvalidVerticalScale)
    );
    assert_eq!(
        normalize(
            &samples,
            &NormalizeConfig {
                peak_compression: 0.0,
                ..config
            }
        ),
        Err(NormalizeError::InvalidPeakCompression)
    );
    assert_eq!(
        normalize(
            &samples,
            &NormalizeConfig {
                min_height_steps: 1,
                max_height_steps: 0,
                ..config
            }
        ),
        Err(NormalizeError::InvalidHeightRange)
    );

    let mut chunk = normalize(&samples, &config).unwrap();
    chunk.tiles[0].edge_flags = EdgeKind::Cliff as u8;
    assert!(matches!(
        validate_chunk(&chunk),
        Err(ValidationError::MismatchedEdge { .. })
    ));
    let neighbor = normalize(&samples, &config).unwrap();
    chunk.tiles[CHUNK_SIDE - 1].edge_flags = (EdgeKind::Cliff as u8) << 2;
    assert!(matches!(
        validate_seam(&chunk, &neighbor, Direction::East),
        Err(ValidationError::MismatchedEdge { .. })
    ));
}
