use map_core::generator::{preset_ids, Generator};
use map_core::normalizer::{normalize, NormalizeConfig, INPUT_SAMPLES};
use sim_core::terrain::TerrainChunk;
use sim_core::world_format::MapBounds;
use sim_core::world_format::{decode_chunk, encode_chunk, ChunkData};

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
