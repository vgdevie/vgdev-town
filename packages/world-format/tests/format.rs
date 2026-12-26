use std::fs;
use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use world_format::constants::{edge, world_format as limits};
use world_format::directory::{SaveOutcome, WorldDirectory};
use world_format::{
    decode_buildings_section, decode_chunk, decode_manifest, decode_manual_props,
    decode_roads_section, decode_zones_section, encode_buildings_section, encode_chunk,
    encode_chunk_for_storage, encode_manifest, encode_manual_props, encode_roads_section,
    encode_zones_section, BuildingInstance, BuildingSection, ChunkData, ChunkStorage, EdgeOverride,
    EdgeSide, EdgeWallType, FormatError, ManualProp, ManualProps, MapBounds, MapSize,
    RoadPieceInstance, RoadSection, SourceKind, TripMarker, TripMarkerKind, WorldDebug, WorldKind,
    WorldManifest, WorldSource, ZoneSection,
};

fn manifest(kind: SourceKind) -> WorldManifest {
    WorldManifest {
        version: limits::MANIFEST_VERSION as u32,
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
        regional_locked: false,
        debug: None,
    }
}

#[test]
fn legacy_manifest_defaults_regional_lock_to_unlocked() {
    let json = br#"{
        "version": 1,
        "type": "finite",
        "size": { "width": 32, "height": 16 },
        "seed": 123456789,
        "preset": "hills",
        "sea_level": -2,
        "source": { "kind": "generated" }
    }"#;
    let manifest = decode_manifest(json).unwrap();
    assert!(!manifest.regional_locked);
    assert!(String::from_utf8(encode_manifest(&manifest).unwrap())
        .unwrap()
        .contains("\"regional_locked\": false"));
}

#[test]
fn manual_props_roundtrip_and_validate_without_interpreting_unknown_versions() {
    let prop = ManualProp {
        asset_id: "core:prop/tree".into(),
        x: 15,
        z: 0,
        cell_x: 3,
        cell_z: 0,
        rotation: 3,
    };
    let value = ManualProps::V1(vec![prop.clone()]);
    let bytes = encode_manual_props(&value).unwrap();
    assert_eq!(decode_manual_props(&bytes).unwrap(), value);
    let mut chunk = populated_chunk();
    chunk.manual_props = bytes.clone();
    assert_eq!(decode_chunk(&encode_chunk(&chunk).unwrap()).unwrap(), chunk);
    let unchanged = ChunkData {
        manual_props: bytes.clone(),
        ..ChunkData::default()
    };
    assert!(encode_chunk_for_storage(
        &manifest(SourceKind::Generated),
        &unchanged,
        ChunkStorage::GeneratedUnchanged
    )
    .unwrap()
    .is_some());
    for len in 1..bytes.len() {
        assert!(decode_manual_props(&bytes[..len]).is_err());
    }
    let unknown = ManualProps::Unknown(vec![99, 1, 2]);
    assert_eq!(
        decode_manual_props(&encode_manual_props(&unknown).unwrap()).unwrap(),
        unknown
    );
    let mut invalid = prop.clone();
    invalid.cell_x = 4;
    assert!(encode_manual_props(&ManualProps::V1(vec![invalid])).is_err());
    let mut invalid = prop.clone();
    invalid.rotation = 4;
    assert!(encode_manual_props(&ManualProps::V1(vec![invalid])).is_err());
    assert!(encode_manual_props(&ManualProps::V1(vec![
        prop;
        limits::MAX_MANUAL_PROPS_PER_CHUNK
            as usize
            + 1
    ]))
    .is_err());
}

#[test]
fn trip_markers_roundtrip_and_old_manifests_remain_readable() {
    let old = manifest(SourceKind::Generated);
    let old_json = encode_manifest(&old).unwrap();
    assert!(!String::from_utf8_lossy(&old_json).contains("\"debug\""));
    assert_eq!(decode_manifest(&old_json).unwrap(), old);

    let mut value = old;
    value.debug = Some(WorldDebug {
        trip_markers: [
            TripMarkerKind::Home,
            TripMarkerKind::Work,
            TripMarkerKind::Shop,
            TripMarkerKind::Depot,
        ]
        .into_iter()
        .enumerate()
        .map(|(index, kind)| TripMarker {
            x: -(index as i32),
            z: index as i32,
            kind,
            size: index as u8 + 1,
        })
        .collect(),
    });
    let bytes = encode_manifest(&value).unwrap();
    assert_eq!(decode_manifest(&bytes).unwrap(), value);
}

#[test]
fn trip_markers_enforce_size_and_count_limits() {
    let mut value = manifest(SourceKind::Generated);
    let marker = TripMarker {
        x: 0,
        z: 0,
        kind: TripMarkerKind::Home,
        size: limits::MIN_TRIP_MARKER_SIZE as u8,
    };
    value.debug = Some(WorldDebug {
        trip_markers: vec![marker; limits::MAX_TRIP_MARKERS as usize],
    });
    assert_eq!(
        decode_manifest(&encode_manifest(&value).unwrap()).unwrap(),
        value
    );
    let debug = value.debug.as_mut().unwrap();
    debug.trip_markers.push(debug.trip_markers[0].clone());
    assert!(matches!(
        encode_manifest(&value),
        Err(FormatError::InvalidManifest(_))
    ));
    let debug = value.debug.as_mut().unwrap();
    debug.trip_markers.pop();
    for size in [0, (limits::MAX_TRIP_MARKER_SIZE + 1) as u8] {
        value.debug.as_mut().unwrap().trip_markers[0].size = size;
        assert!(matches!(
            encode_manifest(&value),
            Err(FormatError::InvalidManifest(_))
        ));
    }

    let mut json: serde_json::Value =
        serde_json::from_slice(&encode_manifest(&manifest(SourceKind::Generated)).unwrap())
            .unwrap();
    json["debug"] = serde_json::json!({
        "trip_markers": [{ "x": 0, "z": 0, "kind": "unknown", "size": 1 }]
    });
    assert!(decode_manifest(&serde_json::to_vec(&json).unwrap()).is_err());
}

#[test]
fn buildings_roundtrip_empty_maximum_and_unknown_versions() {
    let empty = BuildingSection::V1 {
        ids: vec![],
        instances: vec![],
    };
    assert_eq!(decode_buildings_section(&[]).unwrap(), empty);
    assert!(encode_buildings_section(&empty).unwrap().is_empty());
    let ids = vec![format!("core:building/{}", "a".repeat(82))];
    let instances = (0..256)
        .map(|index| BuildingInstance {
            id_index: 0,
            x: (index % 16) as u8,
            z: (index / 16) as u8,
            width: 8,
            depth: 8,
            rotation: (index % 4) as u8,
            base_height: i16::MIN,
            flags: u8::MAX,
        })
        .collect();
    let section = BuildingSection::V1 { ids, instances };
    let bytes = encode_buildings_section(&section).unwrap();
    assert_eq!(decode_buildings_section(&bytes).unwrap(), section);
    let BuildingSection::V1 { ids, mut instances } = section else {
        unreachable!()
    };
    instances.push(instances[0].clone());
    assert!(matches!(
        encode_buildings_section(&BuildingSection::V1 { ids, instances }),
        Err(FormatError::InvalidBuildings("too many buildings"))
    ));

    let unknown = BuildingSection::Unknown(vec![2, 0, 255]);

    let bytes = encode_buildings_section(&unknown).unwrap();
    assert_eq!(decode_buildings_section(&bytes).unwrap(), unknown);
    let chunk = ChunkData {
        buildings: bytes,
        ..ChunkData::default()
    };
    assert_eq!(decode_chunk(&encode_chunk(&chunk).unwrap()).unwrap(), chunk);
}

#[test]
fn zones_roundtrip_empty_v1_and_unknown_versions() {
    assert_eq!(
        decode_zones_section(&[]).unwrap(),
        ZoneSection::V1([0; 256])
    );
    let mut codes = [0; 256];
    codes[0] = 1;
    codes[255] = 11;
    let section = ZoneSection::V1(codes);
    let bytes = encode_zones_section(&section).unwrap();
    assert_eq!(decode_zones_section(&bytes).unwrap(), section);

    let unknown = ZoneSection::Unknown(vec![2, 1, 2, 3]);
    let bytes = encode_zones_section(&unknown).unwrap();
    assert_eq!(decode_zones_section(&bytes).unwrap(), unknown);
    let chunk = ChunkData {
        zones: bytes,
        ..ChunkData::default()
    };
    assert_eq!(decode_chunk(&encode_chunk(&chunk).unwrap()).unwrap(), chunk);
}

#[test]
fn buildings_reject_corrupt_v1_sections_and_invalid_instances() {
    for bytes in [&[1][..], &[1, 0, 0, 1, 0][..], &[1, 0, 0, 0, 0, 1][..]] {
        assert!(matches!(
            decode_buildings_section(bytes),
            Err(FormatError::InvalidBuildings(_))
        ));
    }
    let chunk = ChunkData {
        buildings: vec![1],
        ..ChunkData::default()
    };
    assert!(matches!(
        encode_chunk(&chunk),
        Err(FormatError::InvalidBuildings(_))
    ));
    let section = BuildingSection::V1 {
        ids: vec!["invalid id".into()],
        instances: vec![],
    };
    assert!(matches!(
        encode_buildings_section(&section),
        Err(FormatError::InvalidBuildings(_))
    ));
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
    let mut zones = [0; 256];
    zones[0] = 1;
    zones[255] = 11;
    chunk.zones = encode_zones_section(&ZoneSection::V1(zones)).unwrap();
    chunk.edge_overrides = vec![
        EdgeOverride {
            tile_index: 2,
            side: EdgeSide::North,
            wall_type: EdgeWallType::Cliff,
        },
        EdgeOverride {
            tile_index: 19,
            side: EdgeSide::East,
            wall_type: EdgeWallType::Quay,
        },
    ];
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
    file_with_payload_version(payload, limits::CHUNK_VERSION as u16)
}

fn file_with_payload_version(payload: &[u8], version: u16) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(payload).unwrap();
    let mut result = b"VGCH".to_vec();
    result.extend_from_slice(&version.to_le_bytes());
    result.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    result.extend_from_slice(&encoder.finish().unwrap());
    result
}

fn payload_with_edge_overrides(chunk: &ChunkData, body: &[u8]) -> Vec<u8> {
    let mut payload = payload_of(&encode_chunk(chunk).unwrap());
    let mut position = 0;
    loop {
        let id = payload[position];
        let length =
            u32::from_le_bytes(payload[position + 1..position + 5].try_into().unwrap()) as usize;
        if i32::from(id) == limits::SECTION_EDGE_OVERRIDES {
            let body_start = position + 5;
            payload.splice(body_start..body_start + length, body.iter().copied());
            payload[position + 1..position + 5].copy_from_slice(&(body.len() as u32).to_le_bytes());
            return payload;
        }
        position += 5 + length;
    }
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
    let mut reordered = original.clone();
    reordered.edge_overrides.reverse();
    assert_eq!(encoded, encode_chunk(&reordered).unwrap());

    let empty = ChunkData::default();
    assert_eq!(decode_chunk(&encode_chunk(&empty).unwrap()).unwrap(), empty);
}

#[test]
fn rejects_invalid_edge_override_records_and_references() {
    let mut chunk = ChunkData::default();
    for (body, reason) in [
        (vec![0, 0, 9, 1], "invalid edge override side"),
        (vec![0, 0, 0, 4], "invalid edge override wall type"),
        (vec![0, 1, 0, 1], "edge override tile is out of range"),
        (
            vec![0, 0, 0, 1],
            "edge override references a missing or invalid edge",
        ),
        (vec![0, 0, 0, 1, 0, 0, 0, 2], "duplicate edge override"),
        (vec![0, 0, 0], "invalid edge override section length"),
    ] {
        let result = decode_chunk(&file_with_payload(&payload_with_edge_overrides(
            &chunk, &body,
        )));
        assert!(
            matches!(
                &result,
                Err(FormatError::InvalidChunk(actual)) if *actual == reason
            ),
            "unexpected result {result:?} for {body:?}, expected {reason}"
        );
    }

    chunk.edge_overrides = vec![
        EdgeOverride {
            tile_index: 0,
            side: EdgeSide::North,
            wall_type: EdgeWallType::Cliff,
        },
        EdgeOverride {
            tile_index: 0,
            side: EdgeSide::North,
            wall_type: EdgeWallType::Quay,
        },
    ];
    assert!(matches!(
        encode_chunk(&chunk),
        Err(FormatError::InvalidChunk("duplicate edge override"))
    ));
    chunk.edge_overrides = (0..=limits::MAX_EDGE_OVERRIDES_PER_CHUNK)
        .map(|_| EdgeOverride {
            tile_index: 0,
            side: EdgeSide::North,
            wall_type: EdgeWallType::Cliff,
        })
        .collect();
    assert!(matches!(
        encode_chunk(&chunk),
        Err(FormatError::InvalidChunk("too many edge overrides"))
    ));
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
fn legacy_chunks_load_without_overrides_and_save_in_the_new_version() {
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
    assert!(chunk.edge_overrides.is_empty());
    let mut expected = populated_chunk();
    expected.roads.clear();
    expected.edge_overrides.clear();
    expected.zones.clear();
    assert_eq!(chunk, expected);
    assert_eq!(
        world
            .save_chunk(0, 0, &chunk, ChunkStorage::GeneratedModified)
            .unwrap(),
        SaveOutcome::Written
    );
    let migrated = fs::read(path).unwrap();
    assert_eq!(
        u16::from_le_bytes([migrated[4], migrated[5]]),
        limits::CHUNK_VERSION as u16
    );
    assert_eq!(decode_chunk(&migrated).unwrap(), chunk);
    assert_ne!(migrated, fixture);
}

fn legacy_empty_roads_chunk_fixture() -> Vec<u8> {
    let mut chunk = populated_chunk();
    chunk.roads.clear();
    let mut payload = Vec::new();
    let mut heights = Vec::with_capacity(world_format::HEIGHT_COUNT * 2);
    for height in chunk.heights {
        heights.extend_from_slice(&height.to_le_bytes());
    }
    let mut water = chunk.water_mask.to_vec();
    water.extend_from_slice(&chunk.bed_overrides);
    let sections = [
        (limits::SECTION_HEIGHTS, heights),
        (limits::SECTION_SURFACE, chunk.surface.to_vec()),
        (limits::SECTION_EDGES, chunk.edges.to_vec()),
        (limits::SECTION_WATER, water),
        (limits::SECTION_ROADS, chunk.roads),
        (limits::SECTION_BUILDINGS, chunk.buildings),
        (limits::SECTION_PROPS, chunk.props),
    ];
    for (id, body) in sections {
        payload.push(id as u8);
        payload.extend_from_slice(&(body.len() as u32).to_le_bytes());
        payload.extend_from_slice(&body);
    }
    file_with_payload_version(&payload, limits::LEGACY_CHUNK_VERSION as u16)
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
        (
            limits::SECTION_EDGE_OVERRIDES,
            original.edge_overrides.len() * limits::EDGE_OVERRIDE_ENTRY_BYTES as usize,
        ),
        (
            limits::SECTION_VEGETATION_SUPPRESSION,
            world_format::WATER_MASK_BYTES,
        ),
        (limits::SECTION_MANUAL_PROPS, original.manual_props.len()),
        (limits::SECTION_ZONES, original.zones.len()),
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
            limits::SECTION_VEGETATION_SUPPRESSION => {
                assert_eq!(body, original.vegetation_suppression);
            }
            limits::SECTION_MANUAL_PROPS => assert_eq!(body, original.manual_props),
            limits::SECTION_ZONES => assert_eq!(body, original.zones),
            limits::SECTION_EDGE_OVERRIDES => assert_eq!(
                body,
                [
                    2u16.to_le_bytes().as_slice(),
                    &[edge::NORTH as u8, edge::OVERRIDE_CLIFF as u8],
                    19u16.to_le_bytes().as_slice(),
                    &[edge::EAST as u8, edge::OVERRIDE_QUAY as u8],
                ]
                .concat()
            ),
            _ => unreachable!(),
        }
        position += 5 + expected_length;
    }
    assert_eq!(position, payload.len());
}

#[test]
fn vegetation_suppression_roundtrips_and_v2_migrates_without_losing_opaque_data() {
    let mut original = populated_chunk();
    original.vegetation_suppression[0] = 0x81;
    original.vegetation_suppression[world_format::WATER_MASK_BYTES - 1] = 0x80;
    let encoded = encode_chunk(&original).unwrap();
    assert_eq!(decode_chunk(&encoded).unwrap(), original);

    let payload_v5 = payload_of(&encoded);
    let zones_section_len = 5 + original.zones.len();
    let payload_v4 = &payload_v5[..payload_v5.len() - zones_section_len];
    let mut v4_original = original.clone();
    v4_original.zones.clear();
    let v4 = file_with_payload_version(payload_v4, limits::MANUAL_PROPS_CHUNK_VERSION as u16);
    assert_eq!(decode_chunk(&v4).unwrap(), v4_original);
    let manual_section_len = 5 + v4_original.manual_props.len();
    let payload_v3 = &payload_v4[..payload_v4.len() - manual_section_len];
    let v3 = file_with_payload_version(payload_v3, limits::VEGETATION_CHUNK_VERSION as u16);
    let mut v3_original = v4_original.clone();
    v3_original.manual_props.clear();
    assert_eq!(decode_chunk(&v3).unwrap(), v3_original);
    let mask_section_len = 5 + world_format::WATER_MASK_BYTES;
    let v2 = file_with_payload_version(
        &payload_v3[..payload_v3.len() - mask_section_len],
        limits::EDGE_OVERRIDES_CHUNK_VERSION as u16,
    );
    let mut v2_original = v3_original.clone();
    v2_original.vegetation_suppression.fill(0);
    assert_eq!(decode_chunk(&v2).unwrap(), v2_original);
    assert_eq!(
        decode_chunk(&encode_chunk(&v2_original).unwrap()).unwrap(),
        v2_original
    );

    let truncated = file_with_payload(&payload_v5[..payload_v5.len() - 1]);
    assert!(decode_chunk(&truncated).is_err());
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
    let unchanged = ChunkData::default();
    let generated = manifest(SourceKind::Generated);
    assert!(
        encode_chunk_for_storage(&generated, &unchanged, ChunkStorage::GeneratedUnchanged)
            .unwrap()
            .is_none()
    );
    let mut cleared = unchanged.clone();
    cleared.vegetation_suppression[0] = 1;
    assert!(
        encode_chunk_for_storage(&generated, &cleared, ChunkStorage::GeneratedUnchanged)
            .unwrap()
            .is_some()
    );
    assert!(
        encode_chunk_for_storage(&generated, &chunk, ChunkStorage::GeneratedUnchanged)
            .unwrap()
            .is_some()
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
