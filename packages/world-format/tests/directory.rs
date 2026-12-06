use std::fs;

use world_format::constants::world_format as constants;
use world_format::directory::{
    chunk_file_name, parse_chunk_file_name, SaveOutcome, WorldDirectory,
};
use world_format::{
    ChunkData, ChunkStorage, FormatError, MapBounds, MapSize, SourceKind, TripMarker,
    TripMarkerKind, WorldDebug, WorldKind, WorldManifest, WorldSource,
};

fn manifest(source: SourceKind) -> WorldManifest {
    WorldManifest {
        version: constants::MANIFEST_VERSION as u32,
        kind: WorldKind::Finite,
        size: Some(MapSize {
            width: 32,
            height: 16,
        }),
        bounds: None,
        seed: (source == SourceKind::Generated).then_some(42),
        preset: Some("plains".to_owned()),
        sea_level: 0,
        source: WorldSource {
            kind: source,
            name: None,
            url: None,
        },
        attribution: None,
        regional_locked: false,
        debug: None,
    }
}

#[test]
fn manifest_markers_survive_saving_and_reopening() {
    let temporary = tempfile::tempdir().unwrap();
    let mut world =
        WorldDirectory::create(temporary.path(), manifest(SourceKind::Generated)).unwrap();
    let mut updated = world.manifest().clone();
    updated.debug = Some(WorldDebug {
        trip_markers: vec![TripMarker {
            x: 4,
            z: 7,
            kind: TripMarkerKind::Depot,
            size: 4,
        }],
    });
    world.save_manifest(updated.clone()).unwrap();
    assert_eq!(
        WorldDirectory::open(temporary.path()).unwrap().manifest(),
        &updated
    );
}

#[test]
fn generated_world_saves_only_changed_chunks_and_removes_stale_overrides() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().join("generated");
    let original = manifest(SourceKind::Generated);
    let mut world = WorldDirectory::create(&root, original.clone()).unwrap();
    assert_eq!(WorldDirectory::open(&root).unwrap().manifest(), &original);
    assert!(WorldDirectory::create(&root, original.clone()).is_err());
    assert_eq!(WorldDirectory::open(&root).unwrap().manifest(), &original);

    let mut chunk = ChunkData::default();
    chunk.heights[0] = 37;
    assert_eq!(
        world
            .save_chunk(0, 0, &chunk, ChunkStorage::GeneratedUnchanged)
            .unwrap(),
        SaveOutcome::Omitted
    );
    assert!(!root.join("chunks").exists());
    assert_eq!(world.load_chunk(0, 0).unwrap(), None);
    assert_eq!(
        world
            .save_chunk(0, 0, &chunk, ChunkStorage::GeneratedModified)
            .unwrap(),
        SaveOutcome::Written
    );
    assert!(root.join("chunks").join("c_0_0.bin").is_file());
    assert_eq!(world.load_chunk(0, 0).unwrap(), Some(chunk.clone()));

    chunk.heights[0] = -12;
    world
        .save_chunk(0, 0, &chunk, ChunkStorage::GeneratedModified)
        .unwrap();
    assert_eq!(
        WorldDirectory::open(&root)
            .unwrap()
            .load_chunk(0, 0)
            .unwrap(),
        Some(chunk.clone())
    );
    assert_eq!(
        world
            .save_chunk(0, 0, &chunk, ChunkStorage::GeneratedUnchanged)
            .unwrap(),
        SaveOutcome::Removed
    );
    assert_eq!(world.load_chunk(0, 0).unwrap(), None);
    assert!(matches!(
        world.save_chunk(2, 0, &chunk, ChunkStorage::GeneratedModified),
        Err(FormatError::InvalidCoordinates { .. })
    ));

    let mut changed_manifest = original;
    changed_manifest.attribution = Some("updated attribution".to_owned());
    world.save_manifest(changed_manifest.clone()).unwrap();
    assert_eq!(
        WorldDirectory::open(&root).unwrap().manifest(),
        &changed_manifest
    );
}

#[test]
fn imported_world_requires_and_persists_every_chunk() {
    let temporary = tempfile::tempdir().unwrap();
    let mut info = manifest(SourceKind::Imported);
    info.size = None;
    info.bounds = Some(MapBounds {
        min_x: -16,
        min_z: -16,
        max_x: -1,
        max_z: -1,
    });
    let world = WorldDirectory::create(temporary.path(), info).unwrap();
    assert!(matches!(
        world.load_chunk(-1, -1),
        Err(FormatError::MissingImportedChunk { .. })
    ));
    let chunk = ChunkData::default();
    assert_eq!(
        world
            .save_chunk(-1, -1, &chunk, ChunkStorage::Imported)
            .unwrap(),
        SaveOutcome::Written
    );
    assert!(temporary
        .path()
        .join("chunks")
        .join("c_-1_-1.bin")
        .is_file());
    assert_eq!(world.load_chunk(-1, -1).unwrap(), Some(chunk));
}

#[test]
fn filenames_and_truncated_files_are_rejected() {
    assert_eq!(
        parse_chunk_file_name(&chunk_file_name(-7, 12)).unwrap(),
        (-7, 12)
    );
    for filename in ["c_01_0.bin", "c_-0_0.bin", "c_1_2_3.bin", "../c_1_2.bin"] {
        assert!(parse_chunk_file_name(filename).is_err());
    }
    let temporary = tempfile::tempdir().unwrap();
    let world = WorldDirectory::create(temporary.path(), manifest(SourceKind::Generated)).unwrap();
    let directory = temporary.path().join("chunks");
    fs::create_dir(&directory).unwrap();
    fs::write(directory.join("c_0_0.bin"), b"broken").unwrap();
    assert!(matches!(
        world.load_chunk(0, 0),
        Err(FormatError::InvalidChunk(_))
    ));
}
