use std::fs;
use std::process::Command;

use world_format::constants::world_format as format_constants;
use world_format::directory::WorldDirectory;
use world_format::{
    ChunkData, ChunkStorage, MapSize, SourceKind, WorldKind, WorldManifest, WorldSource,
};

fn manifest(source: SourceKind) -> WorldManifest {
    WorldManifest {
        version: format_constants::VERSION as u32,
        kind: WorldKind::Finite,
        size: Some(MapSize {
            width: 17,
            height: 16,
        }),
        bounds: None,
        seed: (source == SourceKind::Generated).then_some(42),
        preset: None,
        sea_level: 0,
        source: WorldSource {
            kind: source,
            name: None,
            url: None,
        },
        attribution: None,
    }
}

fn validate(root: &std::path::Path) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_map-import"))
        .arg("validate")
        .arg(root)
        .output()
        .unwrap()
}

#[test]
fn validates_imported_completeness_and_rejects_bad_files() {
    let temporary = tempfile::tempdir().unwrap();
    let world = WorldDirectory::create(temporary.path(), manifest(SourceKind::Imported)).unwrap();
    let chunk = ChunkData::default();
    world
        .save_chunk(0, 0, &chunk, ChunkStorage::Imported)
        .unwrap();
    let incomplete = validate(temporary.path());
    assert!(!incomplete.status.success());
    assert!(String::from_utf8_lossy(&incomplete.stderr).contains("1 of 2"));

    world
        .save_chunk(1, 0, &chunk, ChunkStorage::Imported)
        .unwrap();
    let complete = validate(temporary.path());
    assert!(
        complete.status.success(),
        "{}",
        String::from_utf8_lossy(&complete.stderr)
    );
    assert!(String::from_utf8_lossy(&complete.stdout).contains("2 stored chunk"));

    fs::write(temporary.path().join("chunks").join("c_01_0.bin"), b"").unwrap();
    let bad = validate(temporary.path());
    assert!(!bad.status.success());
    assert!(String::from_utf8_lossy(&bad.stderr).contains("filename"));
}

#[test]
fn generated_world_can_have_no_stored_chunks() {
    let temporary = tempfile::tempdir().unwrap();
    WorldDirectory::create(temporary.path(), manifest(SourceKind::Generated)).unwrap();
    let output = validate(temporary.path());
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("0 stored chunk"));
}
