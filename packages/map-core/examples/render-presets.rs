use std::error::Error;
use std::fs::{create_dir_all, File};
use std::io::{BufWriter, Write};
use std::path::PathBuf;

use map_core::constants::terrain;
use map_core::generator::{preset_ids, Generator};
use map_core::normalizer::{Direction, EdgeKind, CHUNK_SIDE};
use world_format::MapBounds;

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let output = PathBuf::from(args.next().ok_or("expected output directory")?);
    let size: usize = args
        .next()
        .ok_or("expected map size in tiles")?
        .to_str()
        .ok_or("map size is not UTF-8")?
        .parse()?;
    if args.next().is_some() || size == 0 || size % CHUNK_SIDE != 0 || size > i32::MAX as usize {
        return Err("size must be a positive multiple of chunk size fitting i32".into());
    }
    create_dir_all(&output)?;
    let bounds = MapBounds {
        min_x: 0,
        min_z: 0,
        max_x: size as i32 - 1,
        max_z: size as i32 - 1,
    };
    for id in preset_ids() {
        for seed in [0, 42, u64::MAX] {
            let generator = Generator::new(seed, bounds, id, 0)?;
            let file = File::create(output.join(format!("{id}-{seed}-{size}.png")))?;
            let mut encoder = png::Encoder::new(BufWriter::new(file), size as u32, size as u32);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header()?.into_stream_writer()?;
            let mut pixels = vec![0u8; size * CHUNK_SIDE * 3];
            for cz in (0..size / CHUNK_SIDE).rev() {
                for cx in 0..size / CHUNK_SIDE {
                    let chunk = generator.generate_chunk(cx as i32, cz as i32)?;
                    for z in 0..CHUNK_SIDE {
                        for x in 0..CHUNK_SIDE {
                            let index = z * CHUNK_SIDE + x;
                            let tile = &chunk.tiles[index];
                            let height = i32::from(*tile.corners.iter().min().unwrap());
                            let wet = chunk.water_mask[index / 8] & (1 << (index % 8)) != 0;
                            let cliff = [
                                Direction::North,
                                Direction::East,
                                Direction::South,
                                Direction::West,
                            ]
                            .into_iter()
                            .any(|direction| tile.edge(direction) == Some(EdgeKind::Cliff));
                            // Light from the north-west: brighter where the tile rises toward it.
                            let shade = 1.0
                                + 0.12
                                    * f64::from(
                                        i32::from(tile.corners[0]) - i32::from(tile.corners[3]),
                                    );
                            let tint = |color: [u8; 3]| {
                                color.map(|c| (f64::from(c) * shade).clamp(0.0, 255.0) as u8)
                            };
                            let color = if wet {
                                [32, 99, 155]
                            } else if cliff {
                                [210, 40, 40]
                            } else if height <= 1 {
                                tint([205, 190, 133])
                            } else if height >= terrain::SNOW_LINE_STEPS {
                                tint([232, 238, 245])
                            } else if height >= terrain::ALPINE_ROCK_STEPS {
                                tint([140, 136, 128])
                            } else {
                                tint([87 + (height * 5) as u8, 150 + (height * 3) as u8, 75])
                            };
                            let px = cx * CHUNK_SIDE + x;
                            let pz = CHUNK_SIDE - 1 - z;
                            let offset = (pz * size + px) * 3;
                            pixels[offset..offset + 3].copy_from_slice(&color);
                        }
                    }
                }
                writer.write_all(&pixels)?;
            }
            writer.finish()?;
        }
    }
    Ok(())
}
