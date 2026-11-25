use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use tempfile::NamedTempFile;

use crate::constants::world_format;
use crate::{
    decode_chunk, decode_manifest, encode_chunk_for_storage, encode_manifest, ChunkData,
    ChunkStorage, FormatError, SourceKind, WorldManifest,
};

pub const MANIFEST_FILE: &str = "world.json";
pub const CHUNKS_DIRECTORY: &str = "chunks";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SaveOutcome {
    Written,
    Omitted,
    Removed,
}

pub struct WorldDirectory {
    root: PathBuf,
    manifest: WorldManifest,
}

impl WorldDirectory {
    pub fn create(root: impl AsRef<Path>, manifest: WorldManifest) -> Result<Self, FormatError> {
        let json = encode_manifest(&manifest)?;
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(&root)?;
        atomic_write(&root.join(MANIFEST_FILE), &json, false)?;
        Ok(Self { root, manifest })
    }

    pub fn open(root: impl AsRef<Path>) -> Result<Self, FormatError> {
        let root = root.as_ref().to_path_buf();
        let file = File::open(root.join(MANIFEST_FILE))?;
        let json = read_limited(
            file,
            world_format::MAX_MANIFEST_BYTES as usize,
            "world manifest",
        )?;
        let manifest = decode_manifest(&json)?;
        Ok(Self { root, manifest })
    }

    pub fn manifest(&self) -> &WorldManifest {
        &self.manifest
    }

    pub fn save_manifest(&mut self, manifest: WorldManifest) -> Result<(), FormatError> {
        let json = encode_manifest(&manifest)?;
        atomic_write(&self.root.join(MANIFEST_FILE), &json, true)?;
        self.manifest = manifest;
        Ok(())
    }

    pub fn save_chunk(
        &self,
        cx: i32,
        cz: i32,
        chunk: &ChunkData,
        storage: ChunkStorage,
    ) -> Result<SaveOutcome, FormatError> {
        self.check_coordinates(cx, cz)?;
        let path = self.chunk_path(cx, cz);
        match encode_chunk_for_storage(&self.manifest, chunk, storage)? {
            Some(bytes) => {
                let directory = self.root.join(CHUNKS_DIRECTORY);
                fs::create_dir_all(&directory)?;
                atomic_write(&path, &bytes, true)?;
                Ok(SaveOutcome::Written)
            }
            None => match fs::remove_file(path) {
                Ok(()) => Ok(SaveOutcome::Removed),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(SaveOutcome::Omitted),
                Err(error) => Err(error.into()),
            },
        }
    }

    /// Returns `None` only for an absent generated chunk; imported chunks must exist.
    pub fn load_chunk(&self, cx: i32, cz: i32) -> Result<Option<ChunkData>, FormatError> {
        self.check_coordinates(cx, cz)?;
        let file = match File::open(self.chunk_path(cx, cz)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return match self.manifest.source.kind {
                    SourceKind::Generated => Ok(None),
                    SourceKind::Imported => Err(FormatError::MissingImportedChunk { cx, cz }),
                }
            }
            Err(error) => return Err(error.into()),
        };
        let bytes = read_limited(
            file,
            world_format::MAX_ENCODED_CHUNK_BYTES as usize,
            "encoded chunk",
        )?;
        decode_chunk(&bytes).map(Some)
    }

    fn check_coordinates(&self, cx: i32, cz: i32) -> Result<(), FormatError> {
        if self.manifest.contains_chunk(cx, cz)? {
            Ok(())
        } else {
            Err(FormatError::InvalidCoordinates { cx, cz })
        }
    }

    fn chunk_path(&self, cx: i32, cz: i32) -> PathBuf {
        self.root
            .join(CHUNKS_DIRECTORY)
            .join(chunk_file_name(cx, cz))
    }
}

pub fn chunk_file_name(cx: i32, cz: i32) -> String {
    format!("c_{cx}_{cz}.bin")
}

pub fn parse_chunk_file_name(name: &str) -> Result<(i32, i32), FormatError> {
    let coordinates = name
        .strip_prefix("c_")
        .and_then(|value| value.strip_suffix(".bin"))
        .ok_or(FormatError::InvalidChunk("invalid chunk filename"))?;
    let (x, z) = coordinates
        .split_once('_')
        .ok_or(FormatError::InvalidChunk("invalid chunk filename"))?;
    let cx = x
        .parse::<i32>()
        .map_err(|_| FormatError::InvalidChunk("invalid chunk filename"))?;
    let cz = z
        .parse::<i32>()
        .map_err(|_| FormatError::InvalidChunk("invalid chunk filename"))?;
    if chunk_file_name(cx, cz) != name {
        return Err(FormatError::InvalidChunk("noncanonical chunk filename"));
    }
    Ok((cx, cz))
}

fn read_limited(file: File, limit: usize, what: &'static str) -> Result<Vec<u8>, FormatError> {
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(FormatError::DataTooLarge(what));
    }
    Ok(bytes)
}

fn atomic_write(path: &Path, bytes: &[u8], replace: bool) -> Result<(), FormatError> {
    let parent = path
        .parent()
        .ok_or(FormatError::InvalidManifest("world path has no parent"))?;
    let mut temporary = NamedTempFile::new_in(parent)?;
    temporary.write_all(bytes)?;
    temporary.as_file().sync_all()?;
    if replace {
        temporary.persist(path).map_err(|error| error.error)?;
    } else {
        temporary
            .persist_noclobber(path)
            .map_err(|error| error.error)?;
    }
    Ok(())
}
