use serde::{Deserialize, Serialize};

use crate::constants::{grid, world_format};
use crate::FormatError;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WorldKind {
    Finite,
    Infinite,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Generated,
    Imported,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorldSource {
    pub kind: SourceKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MapSize {
    pub width: u32,
    pub height: u32,
}

/// Inclusive global tile coordinates.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MapBounds {
    pub min_x: i32,
    pub min_z: i32,
    pub max_x: i32,
    pub max_z: i32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChunkBounds {
    pub min_cx: i32,
    pub min_cz: i32,
    pub max_cx: i32,
    pub max_cz: i32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TripMarkerKind {
    Home,
    Work,
    Shop,
    Depot,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TripMarker {
    pub x: i32,
    pub z: i32,
    pub kind: TripMarkerKind,
    pub size: u8,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorldDebug {
    pub trip_markers: Vec<TripMarker>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorldManifest {
    pub version: u32,
    #[serde(rename = "type")]
    pub kind: WorldKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<MapSize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<MapBounds>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    pub sea_level: i16,
    pub source: WorldSource,
    #[serde(default)]
    pub regional_locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attribution: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub debug: Option<WorldDebug>,
}

impl WorldManifest {
    pub fn validate(&self) -> Result<(), FormatError> {
        if self.version != world_format::MANIFEST_VERSION as u32 {
            return Err(FormatError::UnsupportedVersion(self.version));
        }
        match (self.kind, self.size, self.bounds) {
            (WorldKind::Finite, Some(size), None) => {
                let max_size = i32::MAX as u32 + 1;
                if size.width == 0
                    || size.height == 0
                    || size.width > max_size
                    || size.height > max_size
                {
                    return Err(FormatError::InvalidManifest(
                        "finite size must fit nonnegative int32 tile coordinates",
                    ));
                }
            }
            (WorldKind::Finite, None, Some(bounds)) => {
                if bounds.min_x > bounds.max_x || bounds.min_z > bounds.max_z {
                    return Err(FormatError::InvalidManifest("invalid finite bounds"));
                }
            }
            (WorldKind::Infinite, None, None) => {}
            _ => {
                return Err(FormatError::InvalidManifest(
                    "finite worlds need exactly one size or bounds; infinite worlds need neither",
                ))
            }
        }
        match (self.source.kind, self.seed, self.kind) {
            (SourceKind::Generated, Some(_), _)
            | (SourceKind::Imported, None, WorldKind::Finite) => {}
            (SourceKind::Generated, None, _) => {
                return Err(FormatError::InvalidManifest("generated worlds need a seed"))
            }
            (SourceKind::Imported, Some(_), _) => {
                return Err(FormatError::InvalidManifest(
                    "imported worlds must not have a seed",
                ))
            }
            (SourceKind::Imported, None, WorldKind::Infinite) => {
                return Err(FormatError::InvalidManifest(
                    "imported worlds must be finite",
                ))
            }
        }
        if let Some(debug) = &self.debug {
            if debug.trip_markers.len() > world_format::MAX_TRIP_MARKERS as usize {
                return Err(FormatError::InvalidManifest("too many trip markers"));
            }
            if debug.trip_markers.iter().any(|marker| {
                !(world_format::MIN_TRIP_MARKER_SIZE..=world_format::MAX_TRIP_MARKER_SIZE)
                    .contains(&i32::from(marker.size))
            }) {
                return Err(FormatError::InvalidManifest("invalid trip marker size"));
            }
        }
        Ok(())
    }

    pub fn chunk_bounds(&self) -> Result<Option<ChunkBounds>, FormatError> {
        self.validate()?;
        let bounds = match (self.size, self.bounds) {
            (Some(size), None) => MapBounds {
                min_x: 0,
                min_z: 0,
                max_x: (size.width - 1) as i32,
                max_z: (size.height - 1) as i32,
            },
            (None, Some(bounds)) => bounds,
            (None, None) => return Ok(None),
            (Some(_), Some(_)) => unreachable!("manifest validation rejected both size and bounds"),
        };
        let side = grid::TILES_PER_CHUNK_EDGE;
        Ok(Some(ChunkBounds {
            min_cx: bounds.min_x.div_euclid(side),
            min_cz: bounds.min_z.div_euclid(side),
            max_cx: bounds.max_x.div_euclid(side),
            max_cz: bounds.max_z.div_euclid(side),
        }))
    }

    pub fn contains_chunk(&self, cx: i32, cz: i32) -> Result<bool, FormatError> {
        let bounds = self.chunk_bounds()?;
        let side = grid::TILES_PER_CHUNK_EDGE;
        let min = i32::MIN.div_euclid(side);
        let max = i32::MAX.div_euclid(side);
        if !(min..=max).contains(&cx) || !(min..=max).contains(&cz) {
            return Ok(false);
        }
        Ok(match bounds {
            Some(bounds) => {
                (bounds.min_cx..=bounds.max_cx).contains(&cx)
                    && (bounds.min_cz..=bounds.max_cz).contains(&cz)
            }
            None => true,
        })
    }
}

pub fn encode_manifest(manifest: &WorldManifest) -> Result<Vec<u8>, FormatError> {
    manifest.validate()?;
    let mut json = serde_json::to_vec_pretty(manifest)?;
    json.push(b'\n');
    if json.len() > world_format::MAX_MANIFEST_BYTES as usize {
        return Err(FormatError::DataTooLarge("world manifest"));
    }
    Ok(json)
}

pub fn decode_manifest(json: &[u8]) -> Result<WorldManifest, FormatError> {
    if json.len() > world_format::MAX_MANIFEST_BYTES as usize {
        return Err(FormatError::DataTooLarge("world manifest"));
    }
    let manifest: WorldManifest = serde_json::from_slice(json)?;
    manifest.validate()?;
    Ok(manifest)
}
