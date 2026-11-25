use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use world_format::constants::world_format as limits;
use world_format::{
    decode_chunk, decode_manifest, encode_chunk, encode_chunk_for_storage, encode_manifest,
    ChunkData, ChunkStorage, FormatError, MapBounds, MapSize, SourceKind, WorldKind, WorldManifest,
    WorldSource,
};

fn manifest(kind: SourceKind) -> WorldManifest {
    WorldManifest {
        version: limits::VERSION as u32,
        kind: WorldKind::Finite,
        size: Some(MapSize {
            width: 32,
            height: 16,
        }),
        bounds: None,
        seed: (kind == SourceKind::Generated).then_some(123456789),
        preset: (kind == SourceKind::Generated).then(|| "hills".to_owned()),
        sea_level: -2,
        source: WorldSource {
            kind,
            name: Some("example".to_owned()),
            url: Some("https://example.test/source".to_owned()),
        },
        attribution: Some("Example data, CC BY 4.0".to_owned()),
    }
}

fn populated_chunk() -> ChunkData {
    let mut chunk = ChunkData::default();
    for (index, height) in chunk.heights.iter_mut().enumerate() {
        *height = (index as i16).wrapping_mul(71);
    }
    chunk.heights[0] = i16::MIN;
    chunk.heights[1] = i16::MAX;
    for (index, value) in chunk.surface.iter_mut().enumerate() {
        *value = index as u8;
    }
    for (index, value) in chunk.edges.iter_mut().enumerate() {
        *value = (index as u8).wrapping_mul(3);
    }
    for (index, value) in chunk.water_mask.iter_mut().enumerate() {
        *value = (index as u8).wrapping_mul(7);
    }
    chunk.bed_overrides = vec![0, 1, 255, 17];
    chunk.roads = vec![1, 2, 3];
    chunk.buildings = vec![4, 5];
    chunk.props = vec![6, 7, 8, 9];
    chunk
}

fn payload_of(chunk: &[u8]) -> Vec<u8> {
    let mut payload = Vec::new();
    ZlibDecoder::new(&chunk[10..])
        .read_to_end(&mut payload)
        .unwrap();
    payload
}

fn file_with_payload(payload: &[u8]) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(payload).unwrap();
    let mut result = b"VGCH".to_vec();
    result.extend_from_slice(&(limits::VERSION as u16).to_le_bytes());
    result.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    result.extend_from_slice(&encoder.finish().unwrap());
    result
}

#[test]
fn manifest_roundtrips_metadata_and_finite_or_infinite_bounds() {
    let generated = manifest(SourceKind::Generated);
    let json = encode_manifest(&generated).unwrap();
    let text = std::str::from_utf8(&json).unwrap();
    assert!(text.contains("\"type\": \"finite\""));
    assert!(text.contains("\"sea_level\": -2"));
    assert!(text.contains("\"attribution\": \"Example data, CC BY 4.0\""));
    assert_eq!(decode_manifest(&json).unwrap(), generated);

    let mut imported = manifest(SourceKind::Imported);
    imported.size = None;
    imported.bounds = Some(MapBounds {
        min_x: -17,
        min_z: -1,
        max_x: 16,
        max_z: 0,
    });
    assert_eq!(
        decode_manifest(&encode_manifest(&imported).unwrap()).unwrap(),
        imported
    );
    let bounds = imported.chunk_bounds().unwrap().unwrap();
    assert_eq!((bounds.min_cx, bounds.max_cx), (-2, 1));
    assert_eq!((bounds.min_cz, bounds.max_cz), (-1, 0));
    assert!(imported.contains_chunk(-2, -1).unwrap());
    assert!(!imported.contains_chunk(-3, -1).unwrap());

    let mut infinite = generated;
    infinite.kind = WorldKind::Infinite;
    infinite.size = None;
    assert_eq!(
        decode_manifest(&encode_manifest(&infinite).unwrap()).unwrap(),
        infinite
    );
    assert!(infinite.chunk_bounds().unwrap().is_none());
    assert!(infinite.contains_chunk(-1, 1).unwrap());
    assert!(!infinite.contains_chunk(i32::MAX, 0).unwrap());
}

#[test]
fn rejects_invalid_manifest_combinations_and_unknown_fields() {
    let mut value = manifest(SourceKind::Generated);
    value.seed = None;
    assert!(matches!(
        encode_manifest(&value),
        Err(FormatError::InvalidManifest(_))
    ));
    value.seed = Some(1);
    value.bounds = Some(MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: 1,
        max_z: 1,
    });
    assert!(matches!(
        encode_manifest(&value),
        Err(FormatError::InvalidManifest(_))
    ));
    value.bounds = None;
    value.size.as_mut().unwrap().width = 0;
    assert!(matches!(
        encode_manifest(&value),
        Err(FormatError::InvalidManifest(_))
    ));
    assert!(matches!(
        value.contains_chunk(i32::MAX, 0),
        Err(FormatError::InvalidManifest(_))
    ));
    value.size.as_mut().unwrap().width = 32;
    value.version += 1;
    assert!(matches!(
        encode_manifest(&value),
        Err(FormatError::UnsupportedVersion(_))
    ));
    value.version -= 1;
    value.source.kind = SourceKind::Imported;
    assert!(matches!(
        encode_manifest(&value),
        Err(FormatError::InvalidManifest(_))
    ));

    let mut json: serde_json::Value =
        serde_json::from_slice(&encode_manifest(&manifest(SourceKind::Generated)).unwrap())
            .unwrap();
    json["unexpected"] = serde_json::json!(true);
    assert!(matches!(
        decode_manifest(&serde_json::to_vec(&json).unwrap()),
        Err(FormatError::Json(_))
    ));
}

#[test]
fn compressed_chunk_roundtrips_every_section_and_is_deterministic() {
    let original = populated_chunk();
    let encoded = encode_chunk(&original).unwrap();
    assert_eq!(encoded, encode_chunk(&original).unwrap());
    assert_eq!(decode_chunk(&encoded).unwrap(), original);

    let empty = ChunkData::default();
    assert_eq!(decode_chunk(&encode_chunk(&empty).unwrap()).unwrap(), empty);
}

#[test]
fn chunk_wire_sections_have_the_contract_sizes_and_order() {
    let original = populated_chunk();
    let encoded = encode_chunk(&original).unwrap();
    assert_eq!(&encoded[..4], b"VGCH");
    let payload = payload_of(&encoded);
    let sections = [
        (limits::SECTION_HEIGHTS, world_format::HEIGHT_COUNT * 2),
        (limits::SECTION_SURFACE, world_format::TILE_COUNT),
        (limits::SECTION_EDGES, world_format::TILE_COUNT),
        (
            limits::SECTION_WATER,
            world_format::WATER_MASK_BYTES + original.bed_overrides.len(),
        ),
        (limits::SECTION_ROADS, original.roads.len()),
        (limits::SECTION_BUILDINGS, original.buildings.len()),
        (limits::SECTION_PROPS, original.props.len()),
    ];
    let mut position = 0;
    for (id, expected_length) in sections {
        assert_eq!(payload[position], id as u8);
        let length = u32::from_le_bytes(payload[position + 1..position + 5].try_into().unwrap());
        assert_eq!(length as usize, expected_length);
        let body = &payload[position + 5..position + 5 + expected_length];
        match id {
            limits::SECTION_HEIGHTS => {
                assert_eq!(&body[..2], &i16::MIN.to_le_bytes());
                assert_eq!(&body[2..4], &i16::MAX.to_le_bytes());
            }
            limits::SECTION_SURFACE => assert_eq!(body, original.surface),
            limits::SECTION_EDGES => assert_eq!(body, original.edges),
            limits::SECTION_WATER => {
                assert_eq!(&body[..world_format::WATER_MASK_BYTES], original.water_mask);
                assert_eq!(
                    &body[world_format::WATER_MASK_BYTES..],
                    original.bed_overrides
                );
            }
            limits::SECTION_ROADS => assert_eq!(body, original.roads),
            limits::SECTION_BUILDINGS => assert_eq!(body, original.buildings),
            limits::SECTION_PROPS => assert_eq!(body, original.props),
            _ => unreachable!(),
        }
        position += 5 + expected_length;
    }
    assert_eq!(position, payload.len());
}

#[test]
fn larger_chunk_payload_roundtrips_without_truncation() {
    let chunk = ChunkData {
        props: (0..1_000_000).map(|value| (value * 37) as u8).collect(),
        ..ChunkData::default()
    };
    assert_eq!(decode_chunk(&encode_chunk(&chunk).unwrap()).unwrap(), chunk);
}

#[test]
fn rejects_corrupt_truncated_or_oversized_chunks() {
    let encoded = encode_chunk(&populated_chunk()).unwrap();
    for length in [0, 4, 9, encoded.len() - 1] {
        assert!(decode_chunk(&encoded[..length]).is_err());
    }
    let mut bad = encoded.clone();
    bad[4..6].copy_from_slice(&99u16.to_le_bytes());
    assert!(matches!(
        decode_chunk(&bad),
        Err(FormatError::UnsupportedVersion(99))
    ));
    bad = encoded.clone();
    bad[6..10].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(matches!(
        decode_chunk(&bad),
        Err(FormatError::DataTooLarge(_))
    ));
    bad = encoded.clone();
    *bad.last_mut().unwrap() ^= 1;
    assert!(decode_chunk(&bad).is_err());
    bad = encoded.clone();
    bad.push(0);
    assert!(decode_chunk(&bad).is_err());
    bad = encoded.clone();
    bad[6..10].copy_from_slice(&0u32.to_le_bytes());
    assert!(decode_chunk(&bad).is_err());

    let mut payload = payload_of(&encoded);
    payload[0] = 255;
    assert!(matches!(
        decode_chunk(&file_with_payload(&payload)),
        Err(FormatError::InvalidChunk("unknown section"))
    ));
    payload = payload_of(&encoded);
    payload[0] = limits::SECTION_SURFACE as u8;
    assert!(matches!(
        decode_chunk(&file_with_payload(&payload)),
        Err(FormatError::InvalidChunk("duplicate section"))
    ));
    payload = payload_of(&encoded);
    payload.drain(..5 + world_format::HEIGHT_COUNT * 2);
    assert!(matches!(
        decode_chunk(&file_with_payload(&payload)),
        Err(FormatError::InvalidChunk("missing section"))
    ));

    let huge = ChunkData {
        roads: vec![0; limits::MAX_CHUNK_DATA_BYTES as usize],
        ..ChunkData::default()
    };
    assert!(matches!(
        encode_chunk(&huge),
        Err(FormatError::DataTooLarge(_))
    ));
}

#[test]
fn persistence_policy_omits_only_untouched_generated_chunks() {
    let chunk = populated_chunk();
    let generated = manifest(SourceKind::Generated);
    assert!(
        encode_chunk_for_storage(&generated, &chunk, ChunkStorage::GeneratedUnchanged)
            .unwrap()
            .is_none()
    );
    assert!(
        encode_chunk_for_storage(&generated, &chunk, ChunkStorage::GeneratedModified)
            .unwrap()
            .is_some()
    );
    assert!(
        encode_chunk_for_storage(&generated, &chunk, ChunkStorage::Imported)
            .unwrap()
            .is_some()
    );

    let imported = manifest(SourceKind::Imported);
    assert!(
        encode_chunk_for_storage(&imported, &chunk, ChunkStorage::Imported)
            .unwrap()
            .is_some()
    );
    assert!(matches!(
        encode_chunk_for_storage(&imported, &chunk, ChunkStorage::GeneratedUnchanged),
        Err(FormatError::InvalidManifest(_))
    ));
}
