#![forbid(unsafe_code)]

use std::env;
use std::error::Error;
use std::fs;
use std::io;
use std::path::Path;
use std::process::ExitCode;

use world_format::directory::{parse_chunk_file_name, WorldDirectory, CHUNKS_DIRECTORY};
use world_format::SourceKind;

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
    let command = args.next();
    let path = args.next();
    if command.as_deref() != Some(std::ffi::OsStr::new("validate"))
        || path.is_none()
        || args.next().is_some()
    {
        return Err("usage: map-import validate <world-directory>".into());
    }
    let root = Path::new(path.as_ref().expect("path was checked"));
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
