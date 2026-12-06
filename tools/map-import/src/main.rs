#![forbid(unsafe_code)]

use std::env;
use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use map_core::normalizer::{
    normalize, NormalizeConfig, CHUNK_SIDE, HALO_TILES, INPUT_SAMPLES, INPUT_SIDE,
};
use world_format::constants::{grid, terrain, world_format as format_constants};
use world_format::directory::{parse_chunk_file_name, WorldDirectory, CHUNKS_DIRECTORY};
use world_format::{
    ChunkData, ChunkStorage, MapSize, SourceKind, WorldKind, WorldManifest, WorldSource,
};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("map-import: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = env::args_os().skip(1);
    match args.next().as_deref() {
        Some(command) if command == OsStr::new("validate") => {
            let path = args
                .next()
                .ok_or("usage: map-import validate <world-directory>")?;
            if args.next().is_some() {
                return Err("usage: map-import validate <world-directory>".into());
            }
            validate_world(Path::new(&path))
        }
        Some(command) if command == OsStr::new("png") => import_png(parse_png_args(args)?),
        _ => Err("usage: map-import <png|validate> ...".into()),
    }
}

fn validate_world(root: &Path) -> Result<(), Box<dyn Error>> {
    let world = WorldDirectory::open(root)?;
    let mut count = 0u64;
    let entries = match fs::read_dir(root.join(CHUNKS_DIRECTORY)) {
        Ok(entries) => Some(entries),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    if let Some(entries) = entries {
        for entry in entries {
            let entry = entry?;
            if !entry.file_type()?.is_file() {
                return Err(format!("not a regular chunk file: {}", entry.path().display()).into());
            }
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| format!("non-UTF-8 chunk filename: {}", entry.path().display()))?;
            let (cx, cz) = parse_chunk_file_name(&name)
                .map_err(|error| format!("{}: {error}", entry.path().display()))?;
            if world.load_chunk(cx, cz)?.is_none() {
                return Err(format!("chunk disappeared during validation: {name}").into());
            }
            count += 1;
        }
    }
    if world.manifest().source.kind == SourceKind::Imported {
        let bounds = world
            .manifest()
            .chunk_bounds()?
            .expect("validated imported worlds are finite");
        let width = (i64::from(bounds.max_cx) - i64::from(bounds.min_cx) + 1) as u64;
        let height = (i64::from(bounds.max_cz) - i64::from(bounds.min_cz) + 1) as u64;
        let expected = width * height;
        if count != expected {
            return Err(format!("imported world has {count} of {expected} required chunks").into());
        }
    }
    println!("Valid world format: {count} stored chunk(s)");
    Ok(())
}

struct PngArgs {
    input: PathBuf,
    output: PathBuf,
    meters_per_pixel: f64,
    height_range_meters: f64,
    attribution: Option<String>,
}

fn parse_png_args(args: impl Iterator<Item = OsString>) -> Result<PngArgs, Box<dyn Error>> {
    let usage = "usage: map-import png --mpp <meters-per-pixel> --range <meters> [--attribution <text>] <input.png> <world-directory>";
    let mut meters_per_pixel = None;
    let mut height_range_meters = None;
    let mut attribution = None;
    let mut positional = Vec::new();
    let mut args = args;

    while let Some(arg) = args.next() {
        if arg == OsStr::new("--mpp") {
            let value = args.next().ok_or(usage)?;
            if meters_per_pixel
                .replace(parse_positive_number(value, "--mpp")?)
                .is_some()
            {
                return Err("--mpp may only be specified once".into());
            }
        } else if arg == OsStr::new("--range") {
            let value = args.next().ok_or(usage)?;
            if height_range_meters
                .replace(parse_positive_number(value, "--range")?)
                .is_some()
            {
                return Err("--range may only be specified once".into());
            }
        } else if arg == OsStr::new("--attribution") {
            let value = args.next().ok_or(usage)?;
            if attribution
                .replace(
                    value
                        .into_string()
                        .map_err(|_| "--attribution must be valid UTF-8")?,
                )
                .is_some()
            {
                return Err("--attribution may only be specified once".into());
            }
        } else if arg.to_string_lossy().starts_with('-') {
            return Err(format!("unknown option: {}", arg.to_string_lossy()).into());
        } else {
            positional.push(PathBuf::from(arg));
        }
    }

    if positional.len() != 2 {
        return Err(usage.into());
    }
    Ok(PngArgs {
        input: positional.remove(0),
        output: positional.remove(0),
        meters_per_pixel: meters_per_pixel.ok_or(usage)?,
        height_range_meters: height_range_meters.ok_or(usage)?,
        attribution,
    })
}

fn parse_positive_number(value: OsString, option: &str) -> Result<f64, Box<dyn Error>> {
    let number = value
        .into_string()
        .map_err(|_| format!("{option} must be a valid number"))?
        .parse::<f64>()
        .map_err(|_| format!("{option} must be a valid number"))?;
    if !number.is_finite() || number <= 0.0 {
        return Err(format!("{option} must be finite and greater than zero").into());
    }
    Ok(number)
}

struct HeightMap {
    width: usize,
    height: usize,
    elevations_meters: Vec<f64>,
    min_elevation_meters: f64,
    max_elevation_meters: f64,
}

impl HeightMap {
    fn read(path: &Path, height_range_meters: f64) -> Result<Self, Box<dyn Error>> {
        let decoder = png::Decoder::new(File::open(path)?);
        let mut reader = decoder.read_info()?;
        let mut buffer = Vec::new();
        buffer.try_reserve_exact(reader.output_buffer_size())?;
        buffer.resize(reader.output_buffer_size(), 0);
        let info = reader.next_frame(&mut buffer)?;
        if info.color_type != png::ColorType::Grayscale {
            return Err("PNG must be grayscale with no alpha channel".into());
        }

        let pixel_count = usize::try_from(info.width)?
            .checked_mul(usize::try_from(info.height)?)
            .ok_or("PNG dimensions are too large")?;
        let (max_sample, bytes_per_sample) = match info.bit_depth {
            png::BitDepth::Eight => (f64::from(u8::MAX), 1),
            png::BitDepth::Sixteen => (f64::from(u16::MAX), 2),
            _ => return Err("PNG must use 8-bit or 16-bit grayscale".into()),
        };
        let expected_bytes = pixel_count
            .checked_mul(bytes_per_sample)
            .ok_or("PNG dimensions are too large")?;
        let bytes = &buffer[..info.buffer_size()];
        if bytes.len() != expected_bytes || pixel_count == 0 {
            return Err("PNG has invalid dimensions or pixel data".into());
        }

        let min_elevation_meters = -height_range_meters / 2.0;
        let max_elevation_meters = height_range_meters / 2.0;
        let elevation =
            |sample: f64| min_elevation_meters + sample / max_sample * height_range_meters;
        let mut elevations_meters = Vec::new();
        elevations_meters.try_reserve_exact(pixel_count)?;
        match info.bit_depth {
            png::BitDepth::Eight => {
                elevations_meters.extend(bytes.iter().map(|&sample| elevation(f64::from(sample))))
            }
            png::BitDepth::Sixteen => elevations_meters.extend(
                bytes
                    .chunks_exact(2)
                    .map(|sample| elevation(f64::from(u16::from_be_bytes([sample[0], sample[1]])))),
            ),
            _ => unreachable!("bit depth was validated"),
        }
        Ok(Self {
            width: usize::try_from(info.width)?,
            height: usize::try_from(info.height)?,
            elevations_meters,
            min_elevation_meters,
            max_elevation_meters,
        })
    }

    fn sample_bicubic(&self, x: f64, z: f64) -> f64 {
        let source_x = x.clamp(0.0, (self.width - 1) as f64);
        let source_y = ((self.height - 1) as f64 - z).clamp(0.0, (self.height - 1) as f64);
        let base_x = source_x.floor() as isize;
        let base_y = source_y.floor() as isize;
        let mut rows = [0.0; 4];
        for row in -1isize..=2 {
            let y = (base_y + row).clamp(0, self.height as isize - 1) as usize;
            let mut columns = [0.0; 4];
            for column in -1isize..=2 {
                let x = (base_x + column).clamp(0, self.width as isize - 1) as usize;
                columns[(column + 1) as usize] = self.elevations_meters[y * self.width + x];
            }
            rows[(row + 1) as usize] = cubic(columns, source_x - source_x.floor());
        }
        cubic(rows, source_y - source_y.floor())
            .clamp(self.min_elevation_meters, self.max_elevation_meters)
    }
}

fn cubic(samples: [f64; 4], t: f64) -> f64 {
    let [p0, p1, p2, p3] = samples;
    0.5 * (2.0 * p1
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t * t
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t * t * t)
}

fn import_png(args: PngArgs) -> Result<(), Box<dyn Error>> {
    if !args.meters_per_pixel.is_finite() || args.meters_per_pixel <= 0.0 {
        return Err("--mpp must be finite and greater than zero".into());
    }
    if !args.height_range_meters.is_finite() || args.height_range_meters <= 0.0 {
        return Err("--range must be finite and greater than zero".into());
    }
    let map = HeightMap::read(&args.input, args.height_range_meters)?;
    let width = tile_count(map.width, args.meters_per_pixel)?;
    let height = tile_count(map.height, args.meters_per_pixel)?;
    let size = MapSize { width, height };
    ensure_empty_output(&args.output)?;

    let input_name = args
        .input
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("heightmap.png")
        .to_owned();
    let manifest = WorldManifest {
        version: format_constants::MANIFEST_VERSION as u32,
        kind: WorldKind::Finite,
        size: Some(size),
        bounds: None,
        seed: None,
        preset: None,
        sea_level: terrain::SEA_LEVEL_STEPS as i16,
        source: WorldSource {
            kind: SourceKind::Imported,
            name: Some(input_name.clone()),
            url: None,
        },
        regional_locked: false,
        attribution: Some(
            args.attribution
                .unwrap_or_else(|| format!("User-provided PNG height map: {input_name}")),
        ),
        debug: None,
    };
    let world = WorldDirectory::create(&args.output, manifest)?;
    let chunks_x = width.div_ceil(CHUNK_SIDE as u32);
    let chunks_z = height.div_ceil(CHUNK_SIDE as u32);
    let config = NormalizeConfig {
        sea_level_steps: terrain::SEA_LEVEL_STEPS as i16,
        ..NormalizeConfig::default()
    };

    for cz in 0..chunks_z {
        for cx in 0..chunks_x {
            let mut samples = Vec::with_capacity(INPUT_SAMPLES);
            for input_z in 0..INPUT_SIDE {
                let global_z =
                    i64::from(cz) * CHUNK_SIDE as i64 + input_z as i64 - HALO_TILES as i64;
                for input_x in 0..INPUT_SIDE {
                    let global_x =
                        i64::from(cx) * CHUNK_SIDE as i64 + input_x as i64 - HALO_TILES as i64;
                    samples.push(map.sample_bicubic(
                        global_x as f64 * f64::from(grid::METERS_PER_TILE) / args.meters_per_pixel,
                        global_z as f64 * f64::from(grid::METERS_PER_TILE) / args.meters_per_pixel,
                    ));
                }
            }
            let normalized = normalize(&samples, &config)?;
            let mut chunk = ChunkData::from(&normalized);
            for (index, tile) in normalized.tiles.iter().enumerate() {
                let elevation_sum = tile
                    .corners
                    .iter()
                    .map(|&height| i32::from(height))
                    .sum::<i32>();
                if elevation_sum <= i32::from(config.sea_level_steps) * 4 {
                    chunk.water_mask[index / u8::BITS as usize] |= 1 << (index % u8::BITS as usize);
                }
            }
            world.save_chunk(
                i32::try_from(cx)?,
                i32::try_from(cz)?,
                &chunk,
                ChunkStorage::Imported,
            )?;
        }
    }

    println!(
        "Imported PNG as {width}x{height} tiles into {}",
        args.output.display()
    );
    Ok(())
}

fn tile_count(pixels: usize, meters_per_pixel: f64) -> Result<u32, Box<dyn Error>> {
    let extent = pixels as f64 * meters_per_pixel;
    let tiles = (extent / f64::from(grid::METERS_PER_TILE)).ceil();
    let max_tiles = f64::from(i32::MAX) + 1.0;
    if !tiles.is_finite() || tiles < 1.0 || tiles > max_tiles {
        return Err("PNG dimensions and --mpp exceed finite world bounds".into());
    }
    Ok(tiles as u32)
}

fn ensure_empty_output(path: &Path) -> Result<(), Box<dyn Error>> {
    match fs::read_dir(path) {
        Ok(mut entries) => {
            if entries.next().transpose()?.is_some() {
                return Err(format!("output directory is not empty: {}", path.display()).into());
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    Ok(())
}
