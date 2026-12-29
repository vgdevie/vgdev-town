//! Chunked world serialization: chunk and manifest formats and FormatError.
#![forbid(unsafe_code)]

mod buildings;
mod chunk;
pub mod constants;
mod manifest;
mod props;
mod roads;
mod zones;

#[cfg(not(target_arch = "wasm32"))]
pub mod directory;

use std::error::Error;
use std::fmt;

pub use buildings::{
    decode_buildings_section, encode_buildings_section, valid_building_asset_id, BuildingInstance,
    BuildingSection,
};
pub use chunk::{
    decode_chunk, encode_chunk, encode_chunk_for_storage, ChunkData, ChunkStorage, EdgeOverride,
    EdgeSide, EdgeWallType, CHUNK_SIDE, HEIGHT_COUNT, TILE_COUNT, WATER_MASK_BYTES,
};
pub use manifest::{
    decode_manifest, encode_manifest, ChunkBounds, MapBounds, MapSize, SourceKind, TripMarker,
    TripMarkerKind, WorldDebug, WorldKind, WorldManifest, WorldSource,
};
pub use props::{decode_manual_props, encode_manual_props, ManualProp, ManualProps};
pub use roads::{decode_roads_section, encode_roads_section, RoadPieceInstance, RoadSection};
pub use zones::{decode_zones_section, encode_zones_section, ZoneSection};

#[derive(Debug)]
pub enum FormatError {
    Io(std::io::Error),
    Json(serde_json::Error),
    Compression(flate2::DecompressError),
    InvalidManifest(&'static str),
    UnsupportedVersion(u32),
    InvalidChunk(&'static str),
    InvalidRoads(&'static str),
    InvalidBuildings(&'static str),
    InvalidProps(&'static str),
    DataTooLarge(&'static str),
    InvalidCoordinates { cx: i32, cz: i32 },
    MissingImportedChunk { cx: i32, cz: i32 },
}

impl fmt::Display for FormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => write!(f, "world I/O error: {error}"),
            Self::Json(error) => write!(f, "invalid world JSON: {error}"),
            Self::Compression(error) => write!(f, "invalid compressed chunk: {error}"),
            Self::InvalidManifest(reason) => write!(f, "invalid world manifest: {reason}"),
            Self::UnsupportedVersion(version) => write!(f, "unsupported world version: {version}"),
            Self::InvalidChunk(reason) => write!(f, "invalid chunk: {reason}"),
            Self::InvalidRoads(reason) => write!(f, "invalid roads section: {reason}"),
            Self::InvalidBuildings(reason) => write!(f, "invalid buildings section: {reason}"),
            Self::InvalidProps(reason) => write!(f, "invalid manual props section: {reason}"),
            Self::DataTooLarge(what) => write!(f, "{what} exceeds the world-format size limit"),
            Self::InvalidCoordinates { cx, cz } => {
                write!(f, "chunk ({cx}, {cz}) is outside the world")
            }
            Self::MissingImportedChunk { cx, cz } => {
                write!(f, "imported chunk ({cx}, {cz}) is missing")
            }
        }
    }
}

impl Error for FormatError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Json(error) => Some(error),
            Self::Compression(error) => Some(error),
            _ => None,
        }
    }
}

impl From<std::io::Error> for FormatError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<serde_json::Error> for FormatError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}

impl From<flate2::DecompressError> for FormatError {
    fn from(error: flate2::DecompressError) -> Self {
        Self::Compression(error)
    }
}
