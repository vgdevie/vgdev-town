use std::fs;
use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use world_format::constants::world_format as limits;
use world_format::directory::{SaveOutcome, WorldDirectory};
use world_format::{
    decode_chunk, decode_manifest, decode_roads_section, encode_chunk, encode_chunk_for_storage,
    encode_manifest, encode_roads_section, ChunkData, ChunkStorage, FormatError, MapBounds,
    MapSize, RoadPieceInstance, RoadSection, SourceKind, WorldKind, WorldManifest, WorldSource,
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
    chunk.roads = encode_roads_section(&RoadSection {
        ids: vec!["core:local_2/straight".to_owned()],
        pieces: vec![RoadPieceInstance {
            id_index: 0,
            x: 2,
            z: 3,
            rot_mirror: 0xff,
            base_height: -3,
            flags: 0xf8,
            regional_id: 42,
            overrides_index: 0,
        }],
        overrides: vec![r#"{"control":"auto"}"#.to_owned()],
    })
    .unwrap();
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
fn roads_section_roundtrips_empty_and_maximum_values() {
    let empty = RoadSection::default();
    assert!(encode_roads_section(&empty).unwrap().is_empty());
    assert_eq!(decode_roads_section(&[]).unwrap(), empty);

    let maximum_override = format!("\"{}\"", "x".repeat(u16::MAX as usize - 2));
    let overrides = std::iter::repeat_n(maximum_override, 16)
        .chain(std::iter::once("\"12345678901234\"".to_owned()))
        .collect();
    let section = RoadSection {
        ids: vec!["i".repeat(limits::MAX_ROAD_ID_BYTES as usize)],
        pieces: (0..limits::MAX_ROAD_PIECES_PER_CHUNK)
            .map(|index| RoadPieceInstance {
                id_index: 0,
                x: (index % world_format::CHUNK_SIDE as i32) as u8,
                z: (index % world_format::CHUNK_SIDE as i32) as u8,
                rot_mirror: u8::MAX,
                base_height: i16::MIN,
                flags: u8::MAX,
                regional_id: u16::MAX,
                overrides_index: if index == 0 {
                    0
                } else {
                    limits::NO_ROAD_OVERRIDES_INDEX as u16
                },
            })
            .collect(),
        overrides,
    };
    let encoded = encode_roads_section(&section).unwrap();
    assert_eq!(decode_roads_section(&encoded).unwrap(), section);
}

#[test]
fn rejects_road_limits() {
    let mut too_many_pieces = RoadSection {
        ids: vec!["core:test/piece".to_owned()],
        ..RoadSection::default()
    };
    too_many_pieces.pieces = (0..=limits::MAX_ROAD_PIECES_PER_CHUNK)
        .map(|_| RoadPieceInstance {
            id_index: 0,
            x: 0,
            z: 0,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: limits::NO_ROAD_OVERRIDES_INDEX as u16,
        })
        .collect();
    assert!(matches!(
        encode_roads_section(&too_many_pieces),
        Err(FormatError::InvalidRoads("too many pieces"))
    ));

    let too_long_id = RoadSection {
        ids: vec!["i".repeat(limits::MAX_ROAD_ID_BYTES as usize + 1)],
        ..RoadSection::default()
    };
    assert!(matches!(
        encode_roads_section(&too_long_id),
        Err(FormatError::InvalidRoads("piece id length is out of range"))
    ));

    let invalid_json = RoadSection {
        overrides: vec!["not-json".to_owned()],
        ..RoadSection::default()
    };
    assert!(matches!(
        encode_roads_section(&invalid_json),
        Err(FormatError::InvalidRoads("override is not valid JSON"))
    ));

    let dangling_id = RoadSection {
        pieces: vec![RoadPieceInstance {
            id_index: 0,
            x: 0,
            z: 0,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: limits::NO_ROAD_OVERRIDES_INDEX as u16,
        }],
        ..RoadSection::default()
    };
    assert!(matches!(
        encode_roads_section(&dangling_id),
        Err(FormatError::InvalidRoads("piece id index is out of range"))
    ));

    let too_large_overrides = RoadSection {
        overrides: vec![format!(
            "\"{}\"",
            "x".repeat(limits::MAX_ROAD_OVERRIDES_BYTES as usize - 1)
        )],
        ..RoadSection::default()
    };
    assert!(matches!(
        encode_roads_section(&too_large_overrides),
        Err(FormatError::InvalidRoads("overrides are too large"))
    ));
}

#[test]
fn legacy_world_with_empty_roads_resaves_unchanged_chunks_byte_for_byte() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path();
    let fixture = legacy_empty_roads_chunk_fixture();
    fs::write(
        root.join("world.json"),
        encode_manifest(&manifest(SourceKind::Generated)).unwrap(),
    )
    .unwrap();
    fs::create_dir(root.join("chunks")).unwrap();
    let path = root.join("chunks").join("c_0_0.bin");
    fs::write(&path, &fixture).unwrap();
    let world = WorldDirectory::open(root).unwrap();
    let chunk = world.load_chunk(0, 0).unwrap().unwrap();
    assert!(chunk.roads.is_empty());
    assert_eq!(
        world
            .save_chunk(0, 0, &chunk, ChunkStorage::GeneratedModified)
            .unwrap(),
        SaveOutcome::Written
    );
    assert_eq!(fs::read(path).unwrap(), fixture);
}

fn legacy_empty_roads_chunk_fixture() -> Vec<u8> {
    let mut payload = Vec::new();
    let sections = [
        (
            limits::SECTION_HEIGHTS,
            vec![0; world_format::HEIGHT_COUNT * 2],
        ),
        (limits::SECTION_SURFACE, vec![0; world_format::TILE_COUNT]),
        (limits::SECTION_EDGES, vec![0; world_format::TILE_COUNT]),
        (
            limits::SECTION_WATER,
            vec![0; world_format::WATER_MASK_BYTES],
        ),
        (limits::SECTION_ROADS, Vec::new()),
        (limits::SECTION_BUILDINGS, Vec::new()),
        (limits::SECTION_PROPS, Vec::new()),
    ];
    for (id, body) in sections {
        payload.push(id as u8);
        payload.extend_from_slice(&(body.len() as u32).to_le_bytes());
        payload.extend_from_slice(&body);
    }
    file_with_payload(&payload)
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
