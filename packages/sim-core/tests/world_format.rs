use map_core::normalizer::{normalize, NormalizeConfig, INPUT_SAMPLES};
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
