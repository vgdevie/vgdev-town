use std::fs;
use std::process::Command;

use world_format::constants::world_format as format_constants;
use world_format::directory::WorldDirectory;
use world_format::{
    decode_chunk, encode_chunk, ChunkData, ChunkStorage, MapSize, SourceKind, WorldKind,
    WorldManifest, WorldSource,
};

fn manifest(source: SourceKind) -> WorldManifest {
    WorldManifest {
        version: format_constants::MANIFEST_VERSION as u32,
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
        regional_locked: false,
        attribution: None,
        debug: None,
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

#[test]
fn imports_eight_and_sixteen_bit_png_maps_as_valid_roundtrippable_worlds() {
    let temporary = tempfile::tempdir().unwrap();
    let fixtures = [
        (
            "flat-low-8.png",
            17,
            16,
            png::BitDepth::Eight,
            flat(17, 16, 0),
            None,
        ),
        (
            "gradient-8.png",
            16,
            16,
            png::BitDepth::Eight,
            gradient(16, 16, u16::from(u8::MAX)),
            Some("Test elevation data"),
        ),
        (
            "hills-16.png",
            18,
            9,
            png::BitDepth::Sixteen,
            gradient(18, 9, u16::MAX),
            Some("Test elevation data"),
        ),
    ];
    let mut saw_water = false;
    let mut saw_land = false;

    for (name, width, height, depth, pixels, attribution) in fixtures {
        let input = temporary.path().join(name);
        let output = temporary.path().join(format!("{name}.world"));
        write_heightmap(&input, width, height, depth, &pixels);

        let mut command = Command::new(env!("CARGO_BIN_EXE_map-import"));
        command
            .arg("png")
            .arg("--mpp")
            .arg("10")
            .arg("--range")
            .arg("100");
        if let Some(attribution) = attribution {
            command.arg("--attribution").arg(attribution);
        }
        let imported = command.arg(&input).arg(&output).output().unwrap();
        assert!(
            imported.status.success(),
            "{}",
            String::from_utf8_lossy(&imported.stderr)
        );

        let validation = validate(&output);
        assert!(
            validation.status.success(),
            "{}",
            String::from_utf8_lossy(&validation.stderr)
        );
        let world = WorldDirectory::open(&output).unwrap();
        assert_eq!(world.manifest().source.kind, SourceKind::Imported);
        assert_eq!(
            world.manifest().attribution.as_deref(),
            Some(attribution.unwrap_or("User-provided PNG height map: flat-low-8.png"))
        );
        assert_eq!(world.manifest().size, Some(MapSize { width, height }));

        let bounds = world.manifest().chunk_bounds().unwrap().unwrap();
        let mut water_tiles = 0;
        let mut land_tiles = 0;
        for cz in bounds.min_cz..=bounds.max_cz {
            for cx in bounds.min_cx..=bounds.max_cx {
                let chunk = world.load_chunk(cx, cz).unwrap().unwrap();
                assert_eq!(decode_chunk(&encode_chunk(&chunk).unwrap()).unwrap(), chunk);
                for index in 0..chunk.surface.len() {
                    if chunk.water_mask[index / u8::BITS as usize]
                        & (1 << (index % u8::BITS as usize))
                        != 0
                    {
                        water_tiles += 1;
                    } else {
                        land_tiles += 1;
                    }
                }
            }
        }
        saw_water |= water_tiles > 0;
        saw_land |= land_tiles > 0;
    }
    assert!(saw_water, "the test maps should include sea-level water");
    assert!(saw_land, "the test maps should include land");
}

fn flat(width: u32, height: u32, value: u16) -> Vec<u16> {
    vec![value; (width * height) as usize]
}

fn gradient(width: u32, height: u32, maximum: u16) -> Vec<u16> {
    let denominator = width + height - 2;
    (0..height)
        .flat_map(|z| (0..width).map(move |x| u32::from(maximum) * (x + z) / denominator))
        .map(|value| value as u16)
        .collect()
}

fn write_heightmap(
    path: &std::path::Path,
    width: u32,
    height: u32,
    depth: png::BitDepth,
    pixels: &[u16],
) {
    let file = std::fs::File::create(path).unwrap();
    let mut encoder = png::Encoder::new(file, width, height);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_depth(depth);
    let mut writer = encoder.write_header().unwrap();
    let bytes: Vec<u8> = match depth {
        png::BitDepth::Eight => pixels.iter().map(|&pixel| pixel as u8).collect(),
        png::BitDepth::Sixteen => pixels
            .iter()
            .flat_map(|pixel| pixel.to_be_bytes())
            .collect(),
        _ => unreachable!("fixture uses only supported PNG bit depths"),
    };
    writer.write_image_data(&bytes).unwrap();
}
