use map_core::generator::{preset_ids, Generator};
use map_core::normalizer::{normalize, NormalizeConfig, INPUT_SAMPLES};
use sim_core::terrain::TerrainChunk;
use sim_core::terrain_edit::{TerrainEditOperation, TileArea};
use sim_core::world::{ChunkWorld, FlatSource, WorldBounds};
use sim_core::world_format::MapBounds;
use sim_core::world_format::{
    decode_chunk, encode_chunk, ChunkData, EdgeOverride, EdgeSide, EdgeWallType,
};

#[test]
fn normalized_map_chunk_roundtrips_through_the_simulation_format() {
    let normalized = normalize(&vec![31.25; INPUT_SAMPLES], &NormalizeConfig::default()).unwrap();
    let original = ChunkData::from(&normalized);
    let loaded = decode_chunk(&encode_chunk(&original).unwrap()).unwrap();
    assert_eq!(loaded, original);
    for (index, tile) in normalized.tiles.iter().enumerate() {
        assert_eq!(&loaded.heights[index * 4..index * 4 + 4], &tile.corners);
        assert_eq!(loaded.surface[index], tile.surface);
        assert_eq!(loaded.edges[index], tile.edge_flags);
    }
}

#[test]
fn generated_presets_are_accepted_by_simulation_terrain() {
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 31,
        max_z: 31,
    };
    for preset in preset_ids() {
        for seed in [0, 42, u64::MAX] {
            let generator = Generator::new(seed, bounds, preset, 0).unwrap();
            for cz in 0..=1 {
                for cx in 0..=1 {
                    let chunk = generator.generate_chunk(cx, cz).unwrap();
                    let encoded = encode_chunk(&ChunkData::from(&chunk)).unwrap();
                    let data = decode_chunk(&encoded).unwrap();
                    TerrainChunk::from_chunk_data(data).unwrap();
                }
            }
        }
    }
}

#[test]
fn edge_overrides_survive_edits_unloading_and_world_export() {
    let bounds = WorldBounds {
        min_x: 0,
        min_z: 0,
        max_x: 15,
        max_z: 15,
    };
    let mut source_data = ChunkData::default();
    source_data.edges[0] = (sim_core::constants::terrain::EDGE_RETAINING_WALL as u8)
        << (sim_core::constants::edge::NORTH as usize
            * sim_core::constants::terrain::EDGE_BITS_PER_SIDE as usize);
    source_data.edge_overrides.push(EdgeOverride {
        tile_index: 0,
        side: EdgeSide::North,
        wall_type: EdgeWallType::Quay,
    });

    let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
    world
        .put(0, 0, encode_chunk(&source_data).unwrap())
        .unwrap();
    world.release(0, 0);
    assert_eq!(
        decode_chunk(world.get(0, 0).unwrap())
            .unwrap()
            .edge_overrides,
        source_data.edge_overrides
    );

    world.paint_water(&[(1, 1)], true).unwrap();
    world
        .edit_terrain(TerrainEditOperation::Raise, TileArea::tile(10, 10), 1, true)
        .unwrap();
    let edited = decode_chunk(world.get(0, 0).unwrap()).unwrap();
    assert_eq!(edited.edge_overrides, source_data.edge_overrides);

    world.release(0, 0);
    let exported = world.modified_chunks();
    assert_eq!(exported.len(), 1);
    let (_, _, bytes) = &exported[0];
    assert_eq!(
        decode_chunk(bytes).unwrap().edge_overrides,
        source_data.edge_overrides
    );

    let mut restored = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
    restored.put(0, 0, bytes.clone()).unwrap();
    restored.release(0, 0);
    assert_eq!(
        decode_chunk(restored.get(0, 0).unwrap())
            .unwrap()
            .edge_overrides,
        source_data.edge_overrides
    );
}

#[test]
fn edge_override_commands_canonicalize_and_participate_in_history() {
    let bounds = WorldBounds {
        min_x: 0,
        min_z: 0,
        max_x: 31,
        max_z: 31,
    };
    let mut source_data = ChunkData::default();
    source_data.edges[1] = (sim_core::constants::terrain::EDGE_RETAINING_WALL as u8)
        << (sim_core::constants::edge::NORTH as usize
            * sim_core::constants::terrain::EDGE_BITS_PER_SIDE as usize);
    let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
    world
        .put(0, 0, encode_chunk(&source_data).unwrap())
        .unwrap();

    assert_eq!(
        world
            .set_edge_override(1, 1, EdgeSide::South, Some(EdgeWallType::Quay))
            .unwrap(),
        vec![(0, 0)]
    );
    let overridden = decode_chunk(world.get(0, 0).unwrap()).unwrap();
    assert_eq!(
        overridden.edge_overrides,
        vec![EdgeOverride {
            tile_index: 1,
            side: EdgeSide::North,
            wall_type: EdgeWallType::Quay,
        }]
    );
    assert!(world
        .set_edge_override(1, 1, EdgeSide::South, Some(EdgeWallType::Quay))
        .unwrap()
        .is_empty());

    world.undo().unwrap();
    assert!(decode_chunk(world.get(0, 0).unwrap())
        .unwrap()
        .edge_overrides
        .is_empty());
    world.redo().unwrap();
    assert_eq!(
        decode_chunk(world.get(0, 0).unwrap())
            .unwrap()
            .edge_overrides,
        overridden.edge_overrides
    );
    world
        .set_edge_override(1, 1, EdgeSide::South, None)
        .unwrap();
    assert!(decode_chunk(world.get(0, 0).unwrap())
        .unwrap()
        .edge_overrides
        .is_empty());
}
