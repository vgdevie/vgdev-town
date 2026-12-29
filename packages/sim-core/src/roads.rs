use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use world_format::{
    decode_chunk, decode_roads_section, encode_chunk, encode_roads_section, ChunkData,
    RoadPieceInstance, RoadSection, TripMarkerKind, CHUNK_SIDE,
};

use crate::buildings::PlacedBuilding;
use crate::constants::traffic::city_trips::{self as trip_config, ACCESS_RADIUS_TILES};
use crate::layers::TileLayer;
#[cfg(test)]
use crate::road_catalog::RoadCatalog;
use crate::road_catalog::{
    load_builtin_road_catalog, RoadConnector, RoadLaneType, RoadPiece, RoadSide, RoadTriangle,
};
use crate::road_profiles::road_profile;
use crate::terrain::TerrainChunk;
use crate::terrain_edit::ChunkEdit;
use crate::world::{BuildingErrorCode, ChunkSource, ChunkWorld, EditRejection, WorldError};

#[path = "road_bridge.rs"]
mod bridge;

#[path = "road_graph.rs"]
mod road_graph;
pub(crate) use road_graph::lane_id_prefix;
pub use road_graph::{
    build_lane_graph, build_lane_graph_with_controls, ConflictZone, GraphConnection,
    GraphConnectionKind, GraphLane, GraphPoint, IntersectionControl, IntersectionNode, LaneGraph,
    LanePortal, LaneRegion, Maneuver, Priority, Signal,
};

#[path = "road_merge.rs"]
mod road_merge;
pub use road_merge::{
    compute_road_merges, AuxiliaryLaneGroup, ParallelRoadGroup, RoadMergeMap, RoadMergeSeam,
    RoadSeamType,
};

#[path = "road_lane_layout.rs"]
mod lane_layout;
pub use lane_layout::{
    compute_lane_layouts, LaneLayouts, RenderLaneLayout, RenderLayoutDivider, RenderLayoutLane,
};

#[path = "road_planner.rs"]
mod planner;
pub use planner::{
    compute_intersection_clusters, IntersectionCluster, RoadHeightMode, RoadLevelOptions,
    RoadPreview, RoadPreviewReason, RoadRulerDirection, RoadRulerTile, RoadRulersResult,
};

const NORTH: usize = 0;
const EAST: usize = 1;
const SOUTH: usize = 2;
const WEST: usize = 3;
const ONEWAY_REVERSE: u8 = 1 << 2;

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedRoad {
    pub id: String,
    pub x: i32,
    pub z: i32,
    pub rot_mirror: u8,
    pub base_height: i16,
    pub flags: u8,
    pub regional_id: u16,
    pub overrides_index: u16,
}

/// Identity of a trip source across reconfigurations.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum TripSourceId {
    Marker { x: i32, z: i32, kind: u8, size: u8 },
    Building { x: i32, z: i32, asset_id: String },
}

/// Trip capacities of one source; a building may have several roles at once.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct TripCapacity {
    /// Homes: origins of morning and shopping trips.
    pub residents: u32,
    /// Workplaces: morning targets and evening origins.
    pub jobs: u32,
    /// Shopping targets.
    pub visitors: u32,
    /// Freight depot side of `depot ↔ shop/work`.
    pub depot: u32,
    /// Shop or workplace side of `depot ↔ shop/work`.
    pub freight: u32,
}

pub(crate) struct TripSite {
    pub id: TripSourceId,
    /// Point in tiles that picks the closest lane of the access road.
    pub anchor: (f64, f64),
    pub capacity: TripCapacity,
    pub vehicle_mix: Option<[f64; 4]>,
    pub road: Option<((i32, i32), String)>,
}

#[derive(Default)]
struct TrafficScan {
    roads: Vec<PlacedRoad>,
    controls: BTreeMap<PlacedRoad, String>,
    gate_candidates: Vec<PlacedRoad>,
    buildings: Vec<PlacedBuilding>,
}

pub(crate) struct TrafficNetwork {
    pub graph: LaneGraph,
    pub gates: Vec<crate::regional_highways::RegionalGate>,
    pub sites: Vec<TripSite>,
}

pub(crate) fn allows_trip_access(profile: &str) -> bool {
    matches!(
        profile,
        "dirt" | "street" | "street_oneway" | "regional" | "transit" | "transit_oneway"
    )
}

/// Tiles around a footprint within the access radius, with their grid distance.
fn trip_access_tiles(
    (x, z): (i32, i32),
    (width, depth): (i32, i32),
) -> impl Iterator<Item = (i32, i32, u32)> {
    let radius = ACCESS_RADIUS_TILES;
    let outside = |offset: i32, side: i32| (-offset).max(offset - side + 1).max(0);
    (-radius..width + radius).flat_map(move |dx| {
        (-radius..depth + radius).filter_map(move |dz| {
            let distance = outside(dx, width) + outside(dz, depth);
            (distance != 0 && distance <= radius).then_some((
                x.checked_add(dx)?,
                z.checked_add(dz)?,
                distance.unsigned_abs(),
            ))
        })
    })
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntersectionInfo {
    pub crosswalks: bool,
    pub default: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoadRenderPlacement {
    pub id: String,
    pub x: i32,
    pub z: i32,
    pub rot_mirror: u8,
    pub base_height: i16,
    pub flags: u8,
    #[serde(default)]
    pub crosswalks: bool,
}

pub(crate) fn render_road_merge_seams(
    placements: &[RoadRenderPlacement],
) -> Result<Vec<RoadMergeSeam>, WorldError> {
    Ok(compute_road_merges(&render_placed_roads(placements))?.seams)
}

pub(crate) fn render_road_lane_layouts(
    placements: &[RoadRenderPlacement],
) -> Result<Vec<RenderLaneLayout>, WorldError> {
    let roads = render_placed_roads(placements);
    let merges = compute_road_merges(&roads)?;
    compute_lane_layouts(&roads, &merges)?.render_layouts(&roads)
}

fn render_placed_roads(placements: &[RoadRenderPlacement]) -> Vec<PlacedRoad> {
    placements
        .iter()
        .map(|road| PlacedRoad {
            id: road.id.clone(),
            x: road.x,
            z: road.z,
            rot_mirror: road.rot_mirror,
            base_height: road.base_height,
            flags: road.flags,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        })
        .collect()
}

#[derive(Default)]
pub(crate) struct LaneGraphCache {
    entries: BTreeMap<[i32; 4], CachedLaneGraph>,
    dirty_regions: BTreeSet<[i32; 2]>,
}

struct CachedLaneGraph {
    chunks: BTreeSet<(i32, i32)>,
    region: Option<[i32; 2]>,
    graph: LaneGraph,
}

impl LaneGraphCache {
    /// Правка чанка: сбрасывает зависящие от него области, а построенные регионы
    /// (сам регион и соседи, чей halo захватывает чанк) помечает для пересборки.
    pub(crate) fn invalidate_chunk(&mut self, cx: i32, cz: i32) {
        let dirty = &mut self.dirty_regions;
        self.entries.retain(|_, entry| {
            let keep = !entry.chunks.contains(&(cx, cz));
            if !keep {
                dirty.extend(entry.region);
            }
            keep
        });
    }
}

struct CatalogIndex {
    variants: BTreeMap<String, Vec<RoadPiece>>,
    max_width: i64,
    max_depth: i64,
}

fn validate_supported_footprint(piece: &RoadPiece) -> Result<(), String> {
    let Some(triangles) = &piece.footprint.triangles else {
        return Err(format!("missing triangle footprint for {}", piece.id));
    };
    if triangles.is_empty() {
        return Err(format!("empty triangle footprint for {}", piece.id));
    }
    for &[x, z] in &piece.footprint.mask {
        if !triangles.iter().any(|&(tx, tz, _)| tx == x && tz == z) {
            return Err(format!("triangle footprint omits a tile for {}", piece.id));
        }
    }
    Ok(())
}

fn catalog() -> Result<&'static CatalogIndex, WorldError> {
    static CATALOG: OnceLock<Result<CatalogIndex, String>> = OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let source = load_builtin_road_catalog().map_err(|error| error.to_string())?;
            #[cfg(test)]
            let source = {
                let mut source = source;
                append_triangle_occupancy_fixtures(&mut source);
                source
            };
            let mut variants = BTreeMap::new();
            let mut max_width = 0;
            let mut max_depth = 0;
            for piece in source.pieces {
                validate_supported_footprint(&piece)?;
                let mut transformed = Vec::with_capacity(8);
                for mirror in [false, true] {
                    for turns in 0..4u8 {
                        let variant = if mirror {
                            piece.mirrored().rotated(i32::from(turns))
                        } else {
                            piece.rotated(i32::from(turns))
                        };
                        if variant.footprint.width_tiles == 0
                            || variant.footprint.height_tiles == 0
                            || variant.footprint.mask.is_empty()
                            || variant.footprint.mask.iter().any(|[x, z]| {
                                *x >= variant.footprint.width_tiles
                                    || *z >= variant.footprint.height_tiles
                            })
                        {
                            return Err(format!("invalid footprint for {}", piece.id));
                        }
                        max_width = max_width.max(i64::from(variant.footprint.width_tiles));
                        max_depth = max_depth.max(i64::from(variant.footprint.height_tiles));
                        transformed.push(variant);
                    }
                }
                if variants.insert(piece.id.clone(), transformed).is_some() {
                    return Err(format!("duplicate road id {}", piece.id));
                }
            }
            if variants.is_empty() {
                return Err("road catalog is empty".into());
            }
            Ok(CatalogIndex {
                variants,
                max_width,
                max_depth,
            })
        })
        .as_ref()
        .map_err(|error| WorldError::InvalidEdit(format!("road catalog: {error}")))
}

#[cfg(test)]
fn append_triangle_occupancy_fixtures(source: &mut RoadCatalog) {
    let base = source
        .pieces
        .iter()
        .find(|piece| piece.id == "core:ramp/straight")
        .expect("built-in catalog has a ramp straight")
        .clone();
    // A diagonal half covers two of the four tile triangles.
    for (name, sides) in [
        ("north_east_half", [RoadTriangle::North, RoadTriangle::East]),
        ("south_west_half", [RoadTriangle::South, RoadTriangle::West]),
    ] {
        let mut piece = base.clone();
        piece.id = format!("core:test_triangle/{name}");
        piece.footprint.triangles = Some(sides.iter().map(|&side| (0, 0, side)).collect());
        source.pieces.push(piece);
    }
}

fn definition<'a>(index: &'a CatalogIndex, road: &PlacedRoad) -> Result<&'a RoadPiece, WorldError> {
    let rotation = road.rot_mirror & ((1 << 3) - 1);
    index
        .variants
        .get(&road.id)
        .and_then(|variants| variants.get(usize::from(rotation)))
        .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road piece {}", road.id)))
}

pub(crate) fn migrate_loaded_roads(chunk: &mut ChunkData) -> Result<Vec<String>, WorldError> {
    if chunk.roads.is_empty() {
        return Ok(Vec::new());
    }
    let section = decode_roads_section(&chunk.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let catalog = catalog()?;
    let mut ids = Vec::new();
    let mut id_indices = BTreeMap::new();
    let mut pieces = Vec::new();
    let mut removed = BTreeSet::new();
    let mut changed = false;
    for mut piece in section.pieces {
        let old_id = section
            .ids
            .get(usize::from(piece.id_index))
            .ok_or_else(|| WorldError::InvalidChunk("road piece has an invalid id index".into()))?;
        let Some(id) = migrated_road_id(old_id, &catalog.variants) else {
            if is_removed_legacy_road_id(old_id) {
                removed.insert(old_id.clone());
                changed = true;
                continue;
            }
            return Err(WorldError::InvalidChunk(format!(
                "road piece {old_id} is not in the built-in catalog"
            )));
        };
        changed |= id != *old_id;
        let next_index = if let Some(&index) = id_indices.get(&id) {
            index
        } else {
            let index = u16::try_from(ids.len())
                .map_err(|_| WorldError::InvalidChunk("too many road piece ids".into()))?;
            ids.push(id.clone());
            id_indices.insert(id, index);
            index
        };
        piece.id_index = next_index;
        pieces.push(piece);
    }
    if changed {
        let migrated = RoadSection {
            ids,
            pieces,
            overrides: section.overrides,
        };
        chunk.roads = encode_roads_section(&migrated)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    }
    Ok(removed.into_iter().collect())
}

fn migrated_road_id(id: &str, catalog: &BTreeMap<String, Vec<RoadPiece>>) -> Option<String> {
    let (profile, shape) = id.strip_prefix("core:")?.split_once('/')?;
    let (next_profile, next_shape) = match profile {
        "local_2" => ("street", if shape == "turn" { "turn_90" } else { shape }),
        "local_2_oneway" => (
            "street_oneway",
            if shape == "turn" { "turn_90" } else { shape },
        ),
        "ramp_1" => ("ramp", if shape == "turn" { "turn_90" } else { shape }),
        _ => return catalog.contains_key(id).then(|| id.to_owned()),
    };
    let candidate = format!("core:{next_profile}/{next_shape}");
    catalog.contains_key(&candidate).then_some(candidate)
}

fn is_removed_legacy_road_id(id: &str) -> bool {
    let Some((profile, shape)) = id
        .strip_prefix("core:")
        .and_then(|value| value.split_once('/'))
    else {
        return false;
    };
    matches!(profile, "avenue_4" | "highway_4" | "highway_6")
        || (matches!(profile, "local_2" | "local_2_oneway" | "ramp_1")
            && matches!(
                shape,
                "transition"
                    | "aux_start"
                    | "aux"
                    | "aux_end"
                    | "diverge"
                    | "merge"
                    | "ramp_junction"
            ))
}

#[cfg(target_arch = "wasm32")]
fn log_road_migration_warning(id: &str) {
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = console, js_name = warn)]
        fn console_warn(message: &str);
    }
    console_warn(&format!(
        "Removed legacy road piece {id} while migrating roads v1."
    ));
}

#[cfg(not(target_arch = "wasm32"))]
fn log_road_migration_warning(id: &str) {
    eprintln!("Removed legacy road piece {id} while migrating roads v1.");
}

pub(crate) fn log_road_migration_warnings(ids: &[String]) {
    for id in ids {
        log_road_migration_warning(id);
    }
}

fn footprint_tiles(index: &CatalogIndex, road: &PlacedRoad) -> Result<Vec<(i32, i32)>, WorldError> {
    definition(index, road)?
        .footprint
        .mask
        .iter()
        .map(|&[dx, dz]| {
            let x = i64::from(road.x) + i64::from(dx);
            let z = i64::from(road.z) - i64::from(dz);
            Ok((
                i32::try_from(x)
                    .map_err(|_| WorldError::InvalidEdit("road footprint outside int32".into()))?,
                i32::try_from(z)
                    .map_err(|_| WorldError::InvalidEdit("road footprint outside int32".into()))?,
            ))
        })
        .collect()
}

type FootprintTriangle = ((i32, i32), RoadTriangle);

fn footprint_triangles(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Vec<FootprintTriangle>, WorldError> {
    let shape = definition(index, road)?;
    let triangles = shape
        .footprint
        .triangles
        .as_ref()
        .ok_or_else(|| WorldError::InvalidEdit("road has no triangle footprint".into()))?;
    triangles
        .iter()
        .map(|&(dx, dz, side)| {
            let x = i64::from(road.x) + i64::from(dx);
            let z = i64::from(road.z) - i64::from(dz);
            Ok((
                (
                    i32::try_from(x).map_err(|_| {
                        WorldError::InvalidEdit("road footprint outside int32".into())
                    })?,
                    i32::try_from(z).map_err(|_| {
                        WorldError::InvalidEdit("road footprint outside int32".into())
                    })?,
                ),
                side,
            ))
        })
        .collect()
}

fn candidate_anchor_chunks(
    index: &CatalogIndex,
    bounds: crate::world::WorldBounds,
    tiles: &BTreeSet<(i32, i32)>,
) -> BTreeSet<(i32, i32)> {
    let mut keys = BTreeSet::new();
    let side = CHUNK_SIDE as i64;
    for &(x, z) in tiles {
        let min_x = (i64::from(x) - index.max_width + 1).max(i64::from(bounds.min_x));
        let max_x = i64::from(x).min(i64::from(bounds.max_x));
        let min_z = i64::from(z).max(i64::from(bounds.min_z));
        let max_z = (i64::from(z) + index.max_depth - 1).min(i64::from(bounds.max_z));
        if min_x > max_x || min_z > max_z {
            continue;
        }
        for cz in min_z.div_euclid(side)..=max_z.div_euclid(side) {
            for cx in min_x.div_euclid(side)..=max_x.div_euclid(side) {
                keys.insert((cx as i32, cz as i32));
            }
        }
    }
    keys
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RoadBuild {
    pub x: i32,
    pub z: i32,
    pub base_height: i16,
    pub one_way: bool,
}

fn local_of(value: i32) -> u8 {
    value.rem_euclid(CHUNK_SIDE as i32) as u8
}

fn template_tile_corners<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    (x, z): (i32, i32),
) -> Result<[i16; 4], WorldError> {
    if !world.bounds().contains_tile(x, z) {
        return Err(WorldError::OutsideWorld(x, z));
    }
    let cx = x.div_euclid(CHUNK_SIDE as i32);
    let cz = z.div_euclid(CHUNK_SIDE as i32);
    let data = decode_chunk(world.get(cx, cz)?)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let tile = usize::from(local_of(z)) * CHUNK_SIDE + usize::from(local_of(x));
    let start = tile * crate::constants::terrain::CORNERS_PER_TILE as usize;
    Ok([
        data.heights[start],
        data.heights[start + 1],
        data.heights[start + 2],
        data.heights[start + 3],
    ])
}

fn template_tile_has_water<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    (x, z): (i32, i32),
) -> Result<bool, WorldError> {
    let cx = x.div_euclid(CHUNK_SIDE as i32);
    let cz = z.div_euclid(CHUNK_SIDE as i32);
    let data = decode_chunk(world.get(cx, cz)?)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let tile = usize::from(local_of(z)) * CHUNK_SIDE + usize::from(local_of(x));
    Ok(data.water_mask[tile / u8::BITS as usize] & (1 << (tile % u8::BITS as usize)) != 0)
}

fn road_profile_id(id: &str) -> Option<&str> {
    id.strip_prefix("core:")?
        .split_once('/')
        .map(|(profile, _)| profile)
}

fn is_tile_road(id: &str) -> bool {
    matches!(
        road_profile_id(id),
        Some(
            "dirt"
                | "street"
                | "street_oneway"
                | "regional"
                | "transit"
                | "transit_oneway"
                | "highway"
                | "ramp"
        )
    )
}

fn is_diagonal_road(id: &str) -> bool {
    id.strip_prefix("core:")
        .and_then(|id| id.split_once('/'))
        .is_some_and(|(_, shape)| shape == "diag" || shape.starts_with("diag_"))
}

fn tile_piece_for_neighbors(
    profile: &str,
    neighbors: [bool; 4],
) -> Result<(String, u8), WorldError> {
    let count = neighbors.iter().filter(|&&present| present).count();
    let (shape, rotation) = match count {
        0 | 1 => {
            let direction = neighbors
                .iter()
                .position(|&present| present)
                .unwrap_or(SOUTH);
            let rotation = if profile == "highway" {
                if direction == EAST || direction == WEST {
                    1
                } else {
                    0
                }
            } else {
                match direction {
                    NORTH => 2,
                    EAST => 3,
                    SOUTH => 0,
                    WEST => 1,
                    _ => 0,
                }
            };
            (
                if profile == "highway" {
                    "straight"
                } else {
                    "dead_end"
                },
                rotation,
            )
        }
        2 if neighbors[NORTH] && neighbors[SOUTH] => ("straight", 0),
        2 if neighbors[EAST] && neighbors[WEST] => ("straight", 1),
        2 => {
            let pair = [
                neighbors[NORTH] && neighbors[EAST],
                neighbors[EAST] && neighbors[SOUTH],
                neighbors[SOUTH] && neighbors[WEST],
                neighbors[WEST] && neighbors[NORTH],
            ];
            let rotation = match pair.iter().position(|&present| present).unwrap_or(0) {
                0 => 3,
                1 => 0,
                2 => 1,
                _ => 2,
            };
            ("turn_90", rotation)
        }
        3 => {
            let missing = neighbors
                .iter()
                .position(|&present| !present)
                .unwrap_or(SOUTH);
            let rotation = match missing {
                SOUTH => 0,
                WEST => 1,
                NORTH => 2,
                EAST => 3,
                _ => 0,
            };
            ("t", rotation)
        }
        _ => ("x", 0),
    };
    Ok((format!("core:{profile}/{shape}"), rotation))
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn intersection_info(&mut self, x: i32, z: i32) -> Result<IntersectionInfo, WorldError> {
        let context = intersection_context(self, (x, z))?;
        let default = intersection_crosswalk_default(&context.cluster)?;
        let crosswalks =
            intersection_crosswalk_override(&context.chunks, &context.cluster)?.unwrap_or(default);
        Ok(IntersectionInfo {
            crosswalks,
            default,
        })
    }

    pub fn set_intersection_crosswalks(
        &mut self,
        x: i32,
        z: i32,
        crosswalks: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.require_editable_tile(x, z)?;
        let context = intersection_context(self, (x, z))?;
        for road in &context.cluster.members {
            for (x, z) in footprint_tiles(catalog()?, road)? {
                self.require_editable_tile(x, z)?;
            }
        }
        let default = intersection_crosswalk_default(&context.cluster)?;
        let members = context.cluster.members.into_iter().collect::<BTreeSet<_>>();
        let member_keys = members
            .iter()
            .map(|road| {
                (
                    road.id.clone(),
                    road.x,
                    road.z,
                    road.rot_mirror,
                    road.base_height,
                    road.flags,
                    road.regional_id,
                )
            })
            .collect::<BTreeSet<_>>();
        let mut next_chunks = BTreeMap::new();
        let mut edits = Vec::new();
        let mut changed_chunks = BTreeSet::new();
        let no_overrides = crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16;

        for (&(cx, cz), original) in &context.chunks {
            let mut next = original.clone();
            let section = decode_roads_section(&original.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let mut section = section;
            let mut changed = false;
            for piece in &mut section.pieces {
                let id = section
                    .ids
                    .get(usize::from(piece.id_index))
                    .ok_or_else(|| {
                        WorldError::InvalidChunk("road piece has an invalid id index".into())
                    })?;
                let (road_x, road_z) = global_position(cx, cz, piece);
                let key = (
                    id.clone(),
                    road_x,
                    road_z,
                    piece.rot_mirror,
                    piece.base_height,
                    piece.flags,
                    piece.regional_id,
                );
                if !member_keys.contains(&key) {
                    continue;
                }

                let mut values = if piece.overrides_index == no_overrides {
                    serde_json::Map::new()
                } else {
                    let raw = section
                        .overrides
                        .get(usize::from(piece.overrides_index))
                        .ok_or_else(|| {
                            WorldError::InvalidChunk("road override index is invalid".into())
                        })?;
                    match serde_json::from_str::<serde_json::Value>(raw)
                        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?
                    {
                        serde_json::Value::Object(values) => values,
                        _ => {
                            return Err(WorldError::InvalidChunk(
                                "road overrides must be JSON objects".into(),
                            ))
                        }
                    }
                };
                if crosswalks == default {
                    values.remove("crosswalks");
                } else {
                    values.insert("crosswalks".into(), serde_json::Value::Bool(crosswalks));
                }
                let next_index = if values.is_empty() {
                    no_overrides
                } else {
                    let value = serde_json::to_string(&serde_json::Value::Object(values))
                        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                    if let Some(index) = section.overrides.iter().position(|old| old == &value) {
                        u16::try_from(index).map_err(|_| {
                            WorldError::InvalidChunk("too many road overrides".into())
                        })?
                    } else {
                        let index = u16::try_from(section.overrides.len()).map_err(|_| {
                            WorldError::InvalidChunk("too many road overrides".into())
                        })?;
                        section.overrides.push(value);
                        index
                    }
                };
                changed |= piece.overrides_index != next_index;
                piece.overrides_index = next_index;
            }
            if !changed {
                continue;
            }
            next.roads = encode_roads_section(&section)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let before = encode_chunk(original)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let after =
                encode_chunk(&next).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            if before == after {
                continue;
            }
            changed_chunks.extend(changed_road_chunks(self.bounds(), cx, cz, original, &next)?);
            edits.push(ChunkEdit {
                cx,
                cz,
                before,
                after,
            });
            next_chunks.insert((cx, cz), next);
        }

        if edits.is_empty() {
            return Ok(Vec::new());
        }
        self.validate_edit_chunks(&edits)?;
        for (&(cx, cz), chunk) in &next_chunks {
            let encoded =
                encode_chunk(chunk).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            self.put(cx, cz, encoded)?;
        }
        self.push_history(edits);
        Ok(changed_chunks.into_iter().collect())
    }

    pub fn lane_graph_in_area(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
    ) -> Result<LaneGraph, WorldError> {
        let bounds = self.bounds();
        if min_x > max_x
            || min_z > max_z
            || i64::from(max_x) - i64::from(min_x)
                >= i64::from(crate::constants::grid::TILES_PER_SIMULATION_REGION_EDGE)
            || i64::from(max_z) - i64::from(min_z)
                >= i64::from(crate::constants::grid::TILES_PER_SIMULATION_REGION_EDGE)
        {
            return Err(WorldError::EditRejected(EditRejection::DebugAreaTooLarge));
        }
        let min_x = min_x.max(bounds.min_x);
        let min_z = min_z.max(bounds.min_z);
        let max_x = max_x.min(bounds.max_x);
        let max_z = max_z.min(bounds.max_z);
        if min_x > max_x || min_z > max_z {
            return Ok(LaneGraph::default());
        }
        let area = [min_x, min_z, max_x, max_z];
        if let Some(entry) = self.lane_graph_cache.entries.get(&area) {
            return Ok(entry.graph.clone());
        }
        let area_min_x = min_x.saturating_sub(1).max(bounds.min_x);
        let area_min_z = min_z.saturating_sub(1).max(bounds.min_z);
        let area_max_x = max_x.saturating_add(1).min(bounds.max_x);
        let area_max_z = max_z.saturating_add(1).min(bounds.max_z);
        let mut tiles = BTreeSet::new();
        for z in area_min_z..=area_max_z {
            for x in area_min_x..=area_max_x {
                tiles.insert((x, z));
            }
        }
        let index = catalog()?;
        let keys = candidate_anchor_chunks(index, bounds, &tiles);
        let (chunks, pieces) = existing_global_pieces(self, &keys)?;
        let sections = chunks
            .iter()
            .map(|(&key, chunk)| {
                decode_roads_section(&chunk.roads)
                    .map(|section| (key, section))
                    .map_err(|error| WorldError::InvalidChunk(error.to_string()))
            })
            .collect::<Result<BTreeMap<_, _>, _>>()?;
        let mut roads = Vec::new();
        let mut controls = BTreeMap::new();
        for piece in &pieces {
            let road = piece.placed();
            if footprint_tiles(index, &road)?.iter().any(|&(x, z)| {
                x >= area_min_x && x <= area_max_x && z >= area_min_z && z <= area_max_z
            }) {
                if road.overrides_index
                    != crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16
                {
                    let section = sections.get(&(piece.cx, piece.cz)).ok_or_else(|| {
                        WorldError::InvalidChunk("road override chunk is missing".into())
                    })?;
                    if let Some(control) = intersection_control(section, &road)? {
                        controls.insert(road.clone(), control);
                    }
                }
                roads.push(road);
            }
        }
        let graph = build_lane_graph_with_controls(&roads, &controls)?;
        if self.lane_graph_cache.entries.len()
            >= crate::constants::roads::LANE_GRAPH_CACHE_ENTRIES as usize
        {
            self.lane_graph_cache.entries.pop_first();
        }
        self.lane_graph_cache.entries.insert(
            area,
            CachedLaneGraph {
                chunks: keys,
                region: None,
                graph: graph.clone(),
            },
        );
        Ok(graph)
    }

    /// Граф региона симуляции: полосы, сегменты и узлы, принадлежащие региону,
    /// плюс связи и порталы к полосам соседей (из halo в 1 тайл).
    pub fn lane_graph_region(&mut self, rx: i32, rz: i32) -> Result<LaneGraph, WorldError> {
        let edge = crate::constants::grid::TILES_PER_SIMULATION_REGION_EDGE;
        let corner = |region: i32| {
            region
                .checked_mul(edge)
                .and_then(|min| min.checked_add(edge - 1).map(|max| (min, max)))
                .ok_or_else(|| WorldError::InvalidEdit("simulation region is out of range".into()))
        };
        let (min_x, max_x) = corner(rx)?;
        let (min_z, max_z) = corner(rz)?;
        let graph = self.lane_graph_in_area(min_x, min_z, max_x, max_z)?;
        let bounds = self.bounds();
        let area = [
            min_x.max(bounds.min_x),
            min_z.max(bounds.min_z),
            max_x.min(bounds.max_x),
            max_z.min(bounds.max_z),
        ];
        if let Some(entry) = self.lane_graph_cache.entries.get_mut(&area) {
            entry.region = Some([rx, rz]);
        }
        self.lane_graph_cache.dirty_regions.remove(&[rx, rz]);
        Ok(graph.region_view([rx, rz]))
    }

    /// Пересобирает регионы, затронутые правками с момента прошлого вызова, и
    /// возвращает их графы — для уведомления трафика.
    pub fn refresh_dirty_lane_regions(&mut self) -> Result<Vec<([i32; 2], LaneGraph)>, WorldError> {
        let dirty = std::mem::take(&mut self.lane_graph_cache.dirty_regions);
        dirty
            .into_iter()
            .map(|region| Ok((region, self.lane_graph_region(region[0], region[1])?)))
            .collect()
    }

    pub fn road_pieces_at(&mut self, x: i32, z: i32) -> Result<Vec<PlacedRoad>, WorldError> {
        self.road_pieces_on_triangle(x, z, None)
    }

    pub(crate) fn regional_gate_roads(&mut self) -> Result<Vec<PlacedRoad>, WorldError> {
        if let Some(roads) = &self.regional_gate_roads {
            return Ok(roads.clone());
        }

        let bounds = self.bounds();
        let mut border_tiles = BTreeSet::new();
        for x in bounds.min_x..=bounds.max_x {
            border_tiles.insert((x, bounds.min_z));
            border_tiles.insert((x, bounds.max_z));
        }
        for z in bounds.min_z..=bounds.max_z {
            border_tiles.insert((bounds.min_x, z));
            border_tiles.insert((bounds.max_x, z));
        }

        let index = catalog()?;
        let keys = candidate_anchor_chunks(index, bounds, &border_tiles);
        let (_, pieces) = existing_global_pieces(self, &keys)?;
        let mut roads = Vec::new();
        for piece in pieces {
            let road = piece.placed();
            if road.regional_id == 0
                || road.flags & crate::constants::world_format::ROAD_REGIONAL_FLAG as u8 == 0
            {
                continue;
            }
            if footprint_tiles(index, &road)?.iter().any(|&(x, z)| {
                x == bounds.min_x || x == bounds.max_x || z == bounds.min_z || z == bounds.max_z
            }) {
                roads.push(road);
            }
        }
        roads.sort();
        roads.dedup();
        self.regional_gate_roads = Some(roads.clone());
        Ok(roads)
    }

    /// Numbers each highway's border gates in north, east, south, west order.
    pub fn regional_gates(
        &mut self,
        seed: u64,
    ) -> Result<Vec<crate::regional_highways::RegionalGate>, WorldError> {
        let roads = self.regional_gate_roads()?;
        self.group_regional_gates(seed, roads)
    }

    pub(crate) fn traffic_network(
        &self,
        seed: u64,
        has_active_trips: bool,
    ) -> Result<TrafficNetwork, WorldError> {
        let mut roads = Vec::new();
        let mut controls = BTreeMap::new();
        let mut gate_candidates = Vec::new();
        // The procedural chunk source has no roads; generation and edits record
        // them as modified chunks, including the highway in the fog ring.
        let mut coordinates: Vec<_> = self.modified.keys().copied().collect();
        coordinates.sort_unstable();
        for (cx, cz) in coordinates {
            let encoded = &self.modified[&(cx, cz)];
            let chunk = decode_chunk(encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let section = decode_roads_section(&chunk.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for piece in &section.pieces {
                let road = global_road_piece(cx, cz, &section, piece.clone())?.placed();
                if let Some(control) = intersection_control(&section, &road)? {
                    controls.insert(road.clone(), control);
                }
                if road.regional_id != 0
                    && road.flags & crate::constants::world_format::ROAD_REGIONAL_FLAG as u8 != 0
                {
                    gate_candidates.push(road.clone());
                }
                roads.push(road);
            }
        }
        let TrafficScan {
            roads,
            controls,
            gate_candidates,
            buildings,
        } = self.traffic_scan()?;
        let gates = self.group_regional_gates(seed, gate_candidates)?;
        let sites = self.trip_sites(&roads, &buildings)?;
        let graph = if !has_active_trips
            && gates.is_empty()
            && sites.iter().all(|site| site.road.is_none())
        {
            LaneGraph::default()
        } else {
            build_lane_graph_with_controls(&roads, &controls)?
        };
        Ok(TrafficNetwork {
            graph,
            gates,
            sites,
        })
    }

    /// Trip sources alone, for building changes that leave the road graph untouched.
    pub(crate) fn current_trip_sites(&self) -> Result<Vec<TripSite>, WorldError> {
        let scan = self.traffic_scan()?;
        self.trip_sites(&scan.roads, &scan.buildings)
    }

    fn traffic_scan(&self) -> Result<TrafficScan, WorldError> {
        let mut scan = TrafficScan::default();
        // The procedural chunk source has no roads; generation and edits record
        // them as modified chunks, including the highway in the fog ring.
        let mut coordinates: Vec<_> = self.modified.keys().copied().collect();
        coordinates.sort_unstable();
        for (cx, cz) in coordinates {
            let encoded = &self.modified[&(cx, cz)];
            let chunk = decode_chunk(encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            scan.buildings
                .extend(crate::growth::instances(cx, cz, &chunk)?);
            let section = decode_roads_section(&chunk.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for piece in &section.pieces {
                let road = global_road_piece(cx, cz, &section, piece.clone())?.placed();
                if let Some(control) = intersection_control(&section, &road)? {
                    scan.controls.insert(road.clone(), control);
                }
                if road.regional_id != 0
                    && road.flags & crate::constants::world_format::ROAD_REGIONAL_FLAG as u8 != 0
                {
                    scan.gate_candidates.push(road.clone());
                }
                scan.roads.push(road);
            }
        }
        Ok(scan)
    }

    /// Markers and buildings with a trip profile, in a deterministic order.
    fn trip_sites(
        &self,
        roads: &[PlacedRoad],
        buildings: &[PlacedBuilding],
    ) -> Result<Vec<TripSite>, WorldError> {
        struct Source {
            id: TripSourceId,
            origin: (i32, i32),
            size: (i32, i32),
            capacity: TripCapacity,
            vehicle_mix: Option<[f64; 4]>,
        }
        let marker_sources = self.markers.iter().map(|marker| {
            let units = |role: usize| {
                trip_config::UNITS_PER_MARKER_SIZE[role] as u32 * u32::from(marker.size)
            };
            let mut capacity = TripCapacity::default();
            match marker.kind {
                TripMarkerKind::Home => capacity.residents = units(0),
                TripMarkerKind::Work => {
                    capacity.jobs = units(1);
                    capacity.freight = units(1);
                }
                TripMarkerKind::Shop => {
                    capacity.visitors = units(2);
                    capacity.freight = units(2);
                }
                TripMarkerKind::Depot => capacity.depot = units(3),
            }
            Source {
                id: TripSourceId::Marker {
                    x: marker.x,
                    z: marker.z,
                    kind: marker.kind as u8,
                    size: marker.size,
                },
                origin: (marker.x, marker.z),
                size: (1, 1),
                capacity,
                vehicle_mix: None,
            }
        });
        let mut building_sources: Vec<_> = buildings
            .iter()
            .filter_map(|placed| {
                let asset = self.growth_asset(&placed.asset_id)?;
                let profile = &asset.trip_profile;
                let logistics = asset.category == "logistics";
                let capacity = TripCapacity {
                    residents: profile.residents,
                    jobs: profile.jobs,
                    visitors: profile.visitors,
                    depot: if logistics { profile.freight } else { 0 },
                    freight: if logistics { 0 } else { profile.freight },
                };
                (capacity != TripCapacity::default()).then(|| Source {
                    id: TripSourceId::Building {
                        x: placed.origin.0,
                        z: placed.origin.1,
                        asset_id: placed.asset_id.clone(),
                    },
                    origin: placed.origin,
                    size: placed.dimensions(),
                    capacity,
                    vehicle_mix: profile.vehicle_mix(),
                })
            })
            .collect();
        building_sources.sort_by(|a, b| a.id.cmp(&b.id));
        let sources: Vec<_> = marker_sources.chain(building_sources).collect();
        if sources.is_empty() {
            return Ok(Vec::new());
        }
        let index = catalog()?;
        let mut nearby: BTreeMap<_, Option<&PlacedRoad>> = sources
            .iter()
            .flat_map(|source| trip_access_tiles(source.origin, source.size))
            .map(|(x, z, _)| ((x, z), None))
            .collect();
        for road in roads {
            if !allows_trip_access(&definition(index, road)?.profile) {
                continue;
            }
            for tile in footprint_tiles(index, road)? {
                if let Some(candidate) = nearby.get_mut(&tile) {
                    if candidate
                        .is_none_or(|other| (road.base_height, road) < (other.base_height, other))
                    {
                        *candidate = Some(road);
                    }
                }
            }
        }
        Ok(sources
            .into_iter()
            .map(|source| {
                let road = trip_access_tiles(source.origin, source.size)
                    .filter_map(|(x, z, distance)| Some((distance, (x, z), nearby[&(x, z)]?)))
                    .min()
                    .map(|(_, tile, road)| (tile, lane_id_prefix(road)));
                TripSite {
                    anchor: (
                        f64::from(source.origin.0) + f64::from(source.size.0) / 2.0,
                        f64::from(source.origin.1) + f64::from(source.size.1) / 2.0,
                    ),
                    id: source.id,
                    capacity: source.capacity,
                    vehicle_mix: source.vehicle_mix,
                    road,
                }
            })
            .collect())
    }

    fn group_regional_gates(
        &self,
        seed: u64,
        roads: impl IntoIterator<Item = PlacedRoad>,
    ) -> Result<Vec<crate::regional_highways::RegionalGate>, WorldError> {
        let bounds = self.bounds();
        let pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
        let index = catalog()?;
        let mut groups = BTreeMap::<(u16, usize), Vec<PlacedRoad>>::new();
        for road in roads {
            let shape = definition(index, &road)?;
            let mut sides = BTreeSet::new();
            for connector in &shape.connectors {
                if connector.signature.profile != "highway" {
                    continue;
                }
                let (x, z) = connector_position(&road, shape, connector);
                let side = match connector.side {
                    RoadSide::North if z == (f64::from(bounds.max_z) + 1.0) * pixels => Some(NORTH),
                    RoadSide::East if x == (f64::from(bounds.max_x) + 1.0) * pixels => Some(EAST),
                    RoadSide::South if z == f64::from(bounds.min_z) * pixels => Some(SOUTH),
                    RoadSide::West if x == f64::from(bounds.min_x) * pixels => Some(WEST),
                    _ => None,
                };
                sides.extend(side);
            }
            if sides.len() > 1 {
                return Err(WorldError::InvalidEdit(
                    "regional gate connects to multiple map edges".into(),
                ));
            }
            if let Some(side) = sides.into_iter().next() {
                groups
                    .entry((road.regional_id, side))
                    .or_default()
                    .push(road);
            }
        }

        let mut gates = Vec::new();
        let mut previous_id = None;
        let mut number = 0_u8;
        for ((regional_id, _), roads) in groups {
            if previous_id == Some(regional_id) {
                number += 1;
            } else {
                number = 0;
                previous_id = Some(regional_id);
            }
            gates.push(crate::regional_highways::RegionalGate {
                regional_id,
                number,
                roads,
                attractiveness: crate::regional_highways::gate_attractiveness(
                    seed,
                    regional_id,
                    number,
                ),
            });
        }
        Ok(gates)
    }

    pub fn road_pieces_at_triangle(
        &mut self,
        x: i32,
        z: i32,
        triangle: RoadTriangle,
    ) -> Result<Vec<PlacedRoad>, WorldError> {
        self.road_pieces_on_triangle(x, z, Some(triangle))
    }

    fn road_pieces_on_triangle(
        &mut self,
        x: i32,
        z: i32,
        triangle: Option<RoadTriangle>,
    ) -> Result<Vec<PlacedRoad>, WorldError> {
        self.require_road_catalog()?;
        if !self.bounds().contains_tile(x, z) {
            return Err(WorldError::OutsideWorld(x, z));
        }
        let index = catalog()?;
        let tiles = BTreeSet::from([(x, z)]);
        let keys = candidate_anchor_chunks(index, self.bounds(), &tiles);
        let (_, pieces) = existing_global_pieces(self, &keys)?;
        let occupied = occupancy(index, &pieces)?;
        let piece_indices: BTreeSet<_> = match (occupied.get(&(x, z)), triangle) {
            (Some(tile), Some(side)) => tile.triangles[triangle_index(side)]
                .iter()
                .copied()
                .collect(),
            (Some(tile), None) => tile.triangles.iter().flatten().copied().collect(),
            (None, _) => BTreeSet::new(),
        };
        let mut result = piece_indices
            .into_iter()
            .map(|piece| pieces[piece].placed())
            .collect::<Vec<_>>();
        result.sort();
        Ok(result)
    }

    /// The subset of `tiles` that any road piece covers.
    pub(crate) fn road_covered_tiles(
        &mut self,
        tiles: &[(i32, i32)],
    ) -> Result<BTreeSet<(i32, i32)>, WorldError> {
        let index = catalog()?;
        let wanted: BTreeSet<_> = tiles.iter().copied().collect();
        let keys = candidate_anchor_chunks(index, self.bounds(), &wanted);
        let (_, pieces) = existing_global_pieces(self, &keys)?;
        let mut covered = BTreeSet::new();
        for piece in &pieces {
            covered.extend(
                footprint_tiles(index, &piece.placed())?
                    .into_iter()
                    .filter(|tile| wanted.contains(tile)),
            );
        }
        Ok(covered)
    }

    pub fn place_road_pieces(
        &mut self,
        placements: &[PlacedRoad],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.place_road_pieces_with_mode(placements, RecalcMode::Autotile)
    }

    fn place_road_pieces_with_mode(
        &mut self,
        placements: &[PlacedRoad],
        mode: RecalcMode<'_>,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if placements.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        let index = catalog()?;
        let bounds = self.bounds();
        let mut tiles = BTreeSet::new();
        for road in placements {
            self.require_editable_tile(road.x, road.z)?;
            if !bounds.contains_tile(road.x, road.z) {
                return Err(WorldError::OutsideWorld(road.x, road.z));
            }
            for tile in footprint_tiles(index, road)? {
                self.require_editable_tile(tile.0, tile.1)?;
                if !bounds.contains_tile(tile.0, tile.1) {
                    return Err(WorldError::OutsideWorld(tile.0, tile.1));
                }
                tiles.insert(tile);
            }
            road_height_range(index, road)?;
        }
        for &tile in &tiles {
            if self.building_occupies(tile)? {
                return Err(WorldError::Building(BuildingErrorCode::FootprintOccupied));
            }
        }
        let changed_tiles = tiles.iter().copied().collect::<Vec<_>>();
        let affected = affected_tiles(&changed_tiles);
        let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
        let keys = candidate_anchor_chunks(index, bounds, &query);
        let (original_chunks, mut pieces) = existing_global_pieces(self, &keys)?;
        let mut occupied = occupancy(index, &pieces)?;
        for road in placements {
            let shape = definition(index, road)?;
            if matches!(shape.shape.as_str(), "t" | "x") {
                if shape
                    .connectors
                    .iter()
                    .any(|connector| connector.height_steps != shape.heights.base_steps)
                {
                    return Err(WorldError::EditRejected(EditRejection::IntersectionHeight));
                }
                require_flat_intersection(&original_chunks, index, road)?;
            }
            let level = road_height_range(index, road)?;
            let piece_index = pieces.len();
            let mut tile_triangles: BTreeMap<(i32, i32), Vec<RoadTriangle>> = BTreeMap::new();
            for (tile, side) in footprint_triangles(index, road)? {
                tile_triangles.entry(tile).or_default().push(side);
            }
            for (tile, sides) in tile_triangles {
                let existing = occupied.entry(tile).or_default();
                require_clearance(existing, road, &sides, index)?;
                for side in sides {
                    existing.triangles[triangle_index(side)].push(piece_index);
                }
                existing.levels.entry(level).or_default().push(piece_index);
            }
            pieces.push(GlobalRoadPiece::from_placed(road));
        }
        recalc_local_pieces(index, &mut pieces, &affected, mode)?;
        validate_local_intersections(index, &original_chunks, &pieces, &affected)?;
        commit_road_changes(self, &original_chunks, &pieces, &keys)
    }

    pub fn place_road_template(
        &mut self,
        placements: &[PlacedRoad],
        origin: (i32, i32),
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.require_editable_tile(origin.0, origin.1)?;
        if placements.is_empty() {
            return Err(WorldError::InvalidEdit(
                "road template has no pieces".into(),
            ));
        }
        if !self.bounds().contains_tile(origin.0, origin.1) {
            return Err(WorldError::OutsideWorld(origin.0, origin.1));
        }

        let anchor_corners = template_tile_corners(self, origin)?;
        let ground_height = anchor_corners[0];
        if anchor_corners.iter().any(|&height| height != ground_height) {
            return Err(WorldError::EditRejected(
                EditRejection::TemplateRequiresFlat,
            ));
        }

        let index = catalog()?;
        let mut absolute = Vec::with_capacity(placements.len());
        for placement in placements {
            let mut road = placement.clone();
            road.base_height =
                road.base_height
                    .checked_add(ground_height)
                    .ok_or(WorldError::EditRejected(
                        EditRejection::RoadHeightOutOfRange,
                    ))?;

            for (x, z) in footprint_tiles(index, &road)? {
                let corners = template_tile_corners(self, (x, z))?;
                if corners.iter().any(|&height| height != ground_height) {
                    return Err(WorldError::EditRejected(
                        EditRejection::TemplateRequiresFlat,
                    ));
                }
                if template_tile_has_water(self, (x, z))? {
                    return Err(WorldError::EditRejected(EditRejection::TemplateOnWater));
                }
            }
            absolute.push(road);
        }

        self.place_road_pieces_with_mode(&absolute, RecalcMode::PreserveParallel)
    }

    pub fn build_roads(
        &mut self,
        builds: &[(i32, i32, i16)],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if builds.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        let builds: Vec<RoadBuild> = builds
            .iter()
            .map(|&(x, z, base_height)| RoadBuild {
                x,
                z,
                base_height,
                one_way: false,
            })
            .collect();
        apply_road_patch(self, &builds, None)
    }

    pub fn remove_roads(&mut self, tiles: &[(i32, i32)]) -> Result<Vec<(i32, i32)>, WorldError> {
        self.remove_roads_selected(tiles, false)
    }

    pub fn remove_roads_selected(
        &mut self,
        tiles: &[(i32, i32)],
        under_bridge: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.remove_roads_triangle_selected(tiles, under_bridge, None)
    }

    pub fn remove_roads_triangle_selected(
        &mut self,
        tiles: &[(i32, i32)],
        under_bridge: bool,
        triangle: Option<RoadTriangle>,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        remove_roads_with_connection_guard(
            self,
            tiles,
            RoadSelection::from_under_bridge(under_bridge),
            triangle,
        )
        .map(|(changed, _)| changed)
    }

    /// Сносит дороги выбранного яруса на тайлах; возвращает изменённые чанки и
    /// число снесённых кусков.
    pub(crate) fn remove_roads_in_layer(
        &mut self,
        tiles: &[(i32, i32)],
        layer: TileLayer,
    ) -> Result<(Vec<(i32, i32)>, usize), WorldError> {
        if tiles.is_empty() {
            return Ok((Vec::new(), 0));
        }
        self.require_road_catalog()?;
        remove_roads_with_connection_guard(self, tiles, RoadSelection::Layer(layer), None)
    }

    pub fn set_road_oneway(
        &mut self,
        tiles: &[(i32, i32)],
        base_height: i16,
        reversed: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        apply_oneway_patch(
            self,
            tiles,
            RoadSelection::Height(base_height),
            reversed,
            None,
        )
    }

    pub fn set_road_oneway_at_tiles(
        &mut self,
        tiles: &[(i32, i32)],
        reversed: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.set_road_oneway_selected(tiles, reversed, false)
    }

    pub fn set_road_oneway_selected(
        &mut self,
        tiles: &[(i32, i32)],
        reversed: bool,
        under_bridge: bool,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        self.set_road_oneway_triangle_selected(tiles, reversed, under_bridge, None)
    }

    pub fn set_road_oneway_triangle_selected(
        &mut self,
        tiles: &[(i32, i32)],
        reversed: bool,
        under_bridge: bool,
        triangle: Option<RoadTriangle>,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        apply_oneway_patch(
            self,
            tiles,
            RoadSelection::from_under_bridge(under_bridge),
            reversed,
            triangle,
        )
    }
}

fn affected_tiles(tiles: &[(i32, i32)]) -> BTreeSet<(i32, i32)> {
    let mut affected = BTreeSet::new();
    for &(x, z) in tiles {
        affected.insert((x, z));
        for (dx, dz) in [(0, 1), (1, 0), (0, -1), (-1, 0)] {
            if let (Some(nx), Some(nz)) = (x.checked_add(dx), z.checked_add(dz)) {
                affected.insert((nx, nz));
            }
        }
    }
    affected
}

#[derive(Clone, Debug)]
struct GlobalRoadPiece {
    cx: i32,
    cz: i32,
    id: String,
    piece: RoadPieceInstance,
}

fn global_road_piece(
    cx: i32,
    cz: i32,
    section: &RoadSection,
    piece: RoadPieceInstance,
) -> Result<GlobalRoadPiece, WorldError> {
    let id = section
        .ids
        .get(usize::from(piece.id_index))
        .ok_or_else(|| WorldError::InvalidChunk("road piece has an invalid id index".into()))?;
    Ok(GlobalRoadPiece {
        cx,
        cz,
        id: id.clone(),
        piece,
    })
}

fn intersection_control(
    section: &RoadSection,
    road: &PlacedRoad,
) -> Result<Option<String>, WorldError> {
    if road.overrides_index == crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16 {
        return Ok(None);
    }
    let value = section
        .overrides
        .get(usize::from(road.overrides_index))
        .ok_or_else(|| WorldError::InvalidChunk("road override index is invalid".into()))?;
    let value: serde_json::Value =
        serde_json::from_str(value).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let Some(control) = value.get("control") else {
        return Ok(None);
    };
    let control = control.as_str().ok_or_else(|| {
        WorldError::InvalidChunk("intersection control override must be a string".into())
    })?;
    if !matches!(
        control,
        "auto" | "priority" | "signal" | "all_way_stop" | "roundabout"
    ) {
        return Err(WorldError::InvalidChunk(
            "intersection control override is unsupported".into(),
        ));
    }
    Ok(Some(control.to_owned()))
}

impl GlobalRoadPiece {
    fn position(&self) -> (i32, i32) {
        global_position(self.cx, self.cz, &self.piece)
    }

    fn placed(&self) -> PlacedRoad {
        let (x, z) = global_position(self.cx, self.cz, &self.piece);
        PlacedRoad {
            id: self.id.clone(),
            x,
            z,
            rot_mirror: self.piece.rot_mirror,
            base_height: self.piece.base_height,
            flags: self.piece.flags,
            regional_id: self.piece.regional_id,
            overrides_index: self.piece.overrides_index,
        }
    }

    fn from_placed(road: &PlacedRoad) -> Self {
        Self {
            cx: road.x.div_euclid(CHUNK_SIDE as i32),
            cz: road.z.div_euclid(CHUNK_SIDE as i32),
            id: road.id.clone(),
            piece: RoadPieceInstance {
                id_index: 0,
                x: local_of(road.x),
                z: local_of(road.z),
                rot_mirror: road.rot_mirror,
                base_height: road.base_height,
                flags: road.flags,
                regional_id: road.regional_id,
                overrides_index: road.overrides_index,
            },
        }
    }
}

type RoadEditSnapshot = (BTreeMap<(i32, i32), ChunkData>, Vec<GlobalRoadPiece>);
type PreparedRoadChanges = (Vec<ChunkEdit>, Vec<(i32, i32)>);

trait TileOccupancy {
    fn building_occupies(&mut self, tile: (i32, i32)) -> Result<bool, WorldError>;
}

impl<S: ChunkSource> TileOccupancy for ChunkWorld<S> {
    fn building_occupies(&mut self, tile: (i32, i32)) -> Result<bool, WorldError> {
        Ok(self
            .building_at(tile.0, tile.1)?
            .is_some_and(|placed| !self.is_filler(&placed)))
    }
}

fn existing_global_pieces<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    keys: &BTreeSet<(i32, i32)>,
) -> Result<RoadEditSnapshot, WorldError> {
    let mut chunks = BTreeMap::new();
    let mut pieces = Vec::new();
    for &(cx, cz) in keys {
        if !world.bounds().contains_chunk(cx, cz) {
            continue;
        }
        let was_resident = world.is_resident(cx, cz);
        let encoded = world.get(cx, cz)?.to_vec();
        if !was_resident {
            world.release(cx, cz);
        }
        let data = decode_chunk(&encoded).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let section = decode_roads_section(&data.roads)
            .map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        for piece in &section.pieces {
            pieces.push(global_road_piece(cx, cz, &section, piece.clone())?);
        }
        chunks.insert((cx, cz), data);
    }
    Ok((chunks, pieces))
}

struct IntersectionContext {
    chunks: BTreeMap<(i32, i32), ChunkData>,
    cluster: IntersectionCluster,
}

fn intersection_context<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tile: (i32, i32),
) -> Result<IntersectionContext, WorldError> {
    let index = catalog()?;
    let bounds = world.bounds();
    let mut keys = candidate_anchor_chunks(index, bounds, &BTreeSet::from([tile]));
    loop {
        let (chunks, pieces) = existing_global_pieces(world, &keys)?;
        let roads = pieces
            .iter()
            .map(GlobalRoadPiece::placed)
            .collect::<Vec<_>>();
        let clusters = compute_intersection_clusters(&roads)?;
        let mut selected = None;
        'clusters: for cluster in clusters {
            let contains_tile = cluster.members.iter().try_fold(
                false,
                |found, road| -> Result<bool, WorldError> {
                    if found {
                        Ok(true)
                    } else {
                        Ok(footprint_tiles(index, road)?.contains(&tile))
                    }
                },
            )?;
            if contains_tile {
                selected = Some(cluster);
                break 'clusters;
            }
        }
        let Some(cluster) = selected else {
            return Err(WorldError::EditRejected(EditRejection::NotIntersection));
        };
        let cluster_tiles = cluster
            .members
            .iter()
            .map(|road| footprint_tiles(index, road))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .flatten()
            .collect::<BTreeSet<_>>();
        let tile_list = cluster_tiles.into_iter().collect::<Vec<_>>();
        let expanded = affected_tiles(&tile_list);
        let next_keys = candidate_anchor_chunks(index, bounds, &expanded);
        if next_keys.is_subset(&keys) {
            return Ok(IntersectionContext { chunks, cluster });
        }
        keys.extend(next_keys);
    }
}

fn highway_side_join(shape: &RoadPiece) -> bool {
    shape.shape == "side_join" && shape.profile == "highway"
}

fn intersection_crosswalk_default(cluster: &IntersectionCluster) -> Result<bool, WorldError> {
    let index = catalog()?;
    for road in &cluster.members {
        let shape = definition(index, road)?;
        if highway_side_join(shape) {
            continue;
        }
        if shape.connectors.iter().any(|connector| {
            connector.signature.profile.starts_with("street")
                || connector.signature.profile.starts_with("transit")
        }) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn intersection_crosswalk_override(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    cluster: &IntersectionCluster,
) -> Result<Option<bool>, WorldError> {
    let no_overrides = crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16;
    for road in &cluster.members {
        if road.overrides_index == no_overrides {
            continue;
        }
        let chunk = chunks
            .get(&(
                road.x.div_euclid(CHUNK_SIDE as i32),
                road.z.div_euclid(CHUNK_SIDE as i32),
            ))
            .ok_or_else(|| WorldError::InvalidChunk("intersection chunk is missing".into()))?;
        let section = decode_roads_section(&chunk.roads)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let raw = section
            .overrides
            .get(usize::from(road.overrides_index))
            .ok_or_else(|| WorldError::InvalidChunk("road override index is invalid".into()))?;
        let value: serde_json::Value = serde_json::from_str(raw)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let object = value.as_object().ok_or_else(|| {
            WorldError::InvalidChunk("road overrides must be JSON objects".into())
        })?;
        if let Some(value) = object.get("crosswalks") {
            return value.as_bool().map(Some).ok_or_else(|| {
                WorldError::InvalidChunk("crosswalk override must be a boolean".into())
            });
        }
    }
    Ok(None)
}

#[derive(Default)]
struct TileRoadOccupancy {
    triangles: [Vec<usize>; 4],
    levels: BTreeMap<(i32, i32), Vec<usize>>,
}

fn triangle_index(side: RoadTriangle) -> usize {
    match side {
        RoadTriangle::North => 0,
        RoadTriangle::East => 1,
        RoadTriangle::South => 2,
        RoadTriangle::West => 3,
    }
}

fn occupancy(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
) -> Result<BTreeMap<(i32, i32), TileRoadOccupancy>, WorldError> {
    let mut result: BTreeMap<(i32, i32), TileRoadOccupancy> = BTreeMap::new();
    for (piece_index, piece) in pieces.iter().enumerate() {
        let road = piece.placed();
        let level = road_height_range(index, &road)?;
        for (tile, side) in footprint_triangles(index, &road)? {
            let occupied = result.entry(tile).or_default();
            occupied.triangles[triangle_index(side)].push(piece_index);
            occupied.levels.entry(level).or_default().push(piece_index);
        }
    }
    Ok(result)
}

fn select_road_pieces(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
    tiles: &BTreeSet<(i32, i32)>,
    selection: RoadSelection,
    triangle: Option<RoadTriangle>,
) -> Result<BTreeSet<PlacedRoad>, WorldError> {
    let occupied = occupancy(index, pieces)?;
    let mut selected = BTreeSet::new();
    for tile in tiles {
        let Some(tile_occupancy) = occupied.get(tile) else {
            continue;
        };
        let candidates: BTreeSet<_> = match triangle {
            Some(side) => tile_occupancy.triangles[triangle_index(side)]
                .iter()
                .copied()
                .collect(),
            None => tile_occupancy.triangles.iter().flatten().copied().collect(),
        };
        match selection {
            RoadSelection::Height(height) => {
                selected.extend(candidates.into_iter().filter_map(|piece| {
                    let road = pieces[piece].placed();
                    (road.base_height == height).then_some(road)
                }));
            }
            RoadSelection::Layer(layer) => {
                let layers = candidates
                    .iter()
                    .map(|&piece| {
                        let road = pieces[piece].placed();
                        Ok((road_height_range(index, &road)?, road))
                    })
                    .collect::<Result<Vec<_>, WorldError>>()?;
                selected.extend(layer.select(layers));
            }
        }
    }
    Ok(selected)
}

#[derive(Clone, Copy)]
enum RoadSelection {
    Layer(TileLayer),
    Height(i16),
}

impl RoadSelection {
    fn from_under_bridge(under_bridge: bool) -> Self {
        Self::Layer(TileLayer::from_under_bridge(under_bridge))
    }
}

fn require_clearance(
    occupied: &TileRoadOccupancy,
    road: &PlacedRoad,
    triangles: &[RoadTriangle],
    index: &CatalogIndex,
) -> Result<(), WorldError> {
    let level = road_height_range(index, road)?;
    let high = level.1;
    if !occupied.levels.contains_key(&level)
        && occupied.levels.len() >= crate::constants::roads::MAX_ROADS_PER_TILE as usize
    {
        return Err(WorldError::EditRejected(EditRejection::RoadLevelsFull));
    }
    if let Some(existing) = occupied.levels.get(&level) {
        if triangles.iter().any(|&side| {
            let owners = &occupied.triangles[triangle_index(side)];
            existing.iter().any(|owner| owners.contains(owner))
        }) {
            return Err(WorldError::EditRejected(
                EditRejection::RoadTriangleOccupied,
            ));
        }
    }
    for &(other_low, other_high) in occupied.levels.keys() {
        if (other_low, other_high) == level {
            continue;
        }
        let clearance = if high < other_low {
            other_low - high
        } else if other_high < level.0 {
            level.0 - other_high
        } else {
            0
        };
        if clearance < crate::constants::roads::BRIDGE_CLEARANCE_STEPS {
            return Err(WorldError::EditRejected(EditRejection::RoadNoClearance));
        }
    }
    Ok(())
}

fn road_height_range(index: &CatalogIndex, road: &PlacedRoad) -> Result<(i32, i32), WorldError> {
    let shape = definition(index, road)?;
    let mut low = shape.heights.base_steps;
    let mut high = low;
    for connector in &shape.connectors {
        low = low.min(connector.height_steps);
        high = high.max(connector.height_steps);
    }
    low = low
        .checked_add(i32::from(road.base_height))
        .ok_or(WorldError::EditRejected(
            EditRejection::RoadHeightOutOfRange,
        ))?;
    high = high
        .checked_add(i32::from(road.base_height))
        .ok_or(WorldError::EditRejected(
            EditRejection::RoadHeightOutOfRange,
        ))?;
    if i16::try_from(low).is_err() || i16::try_from(high).is_err() {
        return Err(WorldError::EditRejected(
            EditRejection::RoadHeightOutOfRange,
        ));
    }
    Ok((low, high))
}

fn require_flat_intersection(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<(), WorldError> {
    if road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0 {
        return Ok(());
    }
    let mut height = None;
    for (x, z) in footprint_tiles(index, road)? {
        let key = (
            x.div_euclid(CHUNK_SIDE as i32),
            z.div_euclid(CHUNK_SIDE as i32),
        );
        let data = chunks.get(&key).ok_or_else(|| {
            WorldError::InvalidEdit("intersection terrain chunk is unavailable".into())
        })?;
        let tile = usize::from(local_of(z)) * CHUNK_SIDE + usize::from(local_of(x));
        let corners = crate::constants::terrain::CORNERS_PER_TILE as usize;
        for &corner in &data.heights[tile * corners..(tile + 1) * corners] {
            match height {
                Some(expected) if corner != expected => {
                    return Err(WorldError::EditRejected(
                        EditRejection::IntersectionRequiresFlat,
                    ));
                }
                None => height = Some(corner),
                _ => {}
            }
        }
    }
    Ok(())
}

fn validate_local_intersections(
    index: &CatalogIndex,
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    pieces: &[GlobalRoadPiece],
    affected: &BTreeSet<(i32, i32)>,
) -> Result<(), WorldError> {
    for piece in pieces {
        let road = piece.placed();
        if affected.contains(&(road.x, road.z))
            && matches!(definition(index, &road)?.shape.as_str(), "t" | "x")
        {
            require_flat_intersection(chunks, index, &road)?;
        }
    }
    Ok(())
}

fn global_position(cx: i32, cz: i32, piece: &RoadPieceInstance) -> (i32, i32) {
    (
        cx * CHUNK_SIDE as i32 + i32::from(piece.x),
        cz * CHUNK_SIDE as i32 + i32::from(piece.z),
    )
}

fn section_placements(
    cx: i32,
    cz: i32,
    section: &RoadSection,
) -> Result<BTreeSet<PlacedRoad>, WorldError> {
    section
        .pieces
        .iter()
        .map(|piece| {
            let id = section
                .ids
                .get(usize::from(piece.id_index))
                .ok_or_else(|| {
                    WorldError::InvalidChunk("road piece has an invalid id index".into())
                })?;
            Ok(GlobalRoadPiece {
                cx,
                cz,
                id: id.clone(),
                piece: piece.clone(),
            }
            .placed())
        })
        .collect()
}

pub(crate) fn render_road_tiles(
    cx: i32,
    cz: i32,
    encoded: &[u8],
) -> Result<Vec<(i32, i32)>, WorldError> {
    let data =
        decode_chunk(encoded).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let section = decode_roads_section(&data.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let mut tiles = BTreeSet::new();
    for road in section_placements(cx, cz, &section)? {
        tiles.extend(footprint_tiles(catalog()?, &road)?);
    }
    Ok(tiles.into_iter().collect())
}

pub(crate) fn render_road_placements(
    cx: i32,
    cz: i32,
    encoded: &[u8],
) -> Result<Vec<RoadRenderPlacement>, WorldError> {
    let data =
        decode_chunk(encoded).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let section = decode_roads_section(&data.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    section_placements(cx, cz, &section)?
        .into_iter()
        .map(|road| {
            Ok(RoadRenderPlacement {
                id: road.id.clone(),
                x: road.x,
                z: road.z,
                rot_mirror: road.rot_mirror,
                base_height: road.base_height,
                flags: road.flags,
                crosswalks: road_crosswalks(&road, &section)?,
            })
        })
        .collect()
}

fn road_crosswalks(road: &PlacedRoad, section: &RoadSection) -> Result<bool, WorldError> {
    let shape = definition(catalog()?, road)?;
    // Joins onto a highway keep its lanes and never get pedestrian crossings.
    if highway_side_join(shape) {
        return Ok(false);
    }
    let default = shape.connectors.iter().any(|connector| {
        connector.signature.profile.starts_with("street")
            || connector.signature.profile.starts_with("transit")
    });
    let no_overrides = crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16;
    if road.overrides_index == no_overrides {
        return Ok(default);
    }
    let raw = section
        .overrides
        .get(usize::from(road.overrides_index))
        .ok_or_else(|| WorldError::InvalidChunk("road override index is invalid".into()))?;
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let object = value
        .as_object()
        .ok_or_else(|| WorldError::InvalidChunk("road overrides must be JSON objects".into()))?;
    match object.get("crosswalks") {
        None => Ok(default),
        Some(value) => value
            .as_bool()
            .ok_or_else(|| WorldError::InvalidChunk("crosswalk override must be a boolean".into())),
    }
}

pub(crate) fn changed_road_chunks(
    bounds: crate::world::WorldBounds,
    cx: i32,
    cz: i32,
    before: &ChunkData,
    after: &ChunkData,
) -> Result<BTreeSet<(i32, i32)>, WorldError> {
    if before.roads == after.roads {
        return Ok(BTreeSet::new());
    }
    let before = decode_roads_section(&before.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let after = decode_roads_section(&after.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let old = section_placements(cx, cz, &before)?;
    let new = section_placements(cx, cz, &after)?;
    let mut changed = BTreeSet::from([(cx, cz)]);
    for road in old.symmetric_difference(&new) {
        for (x, z) in footprint_tiles(catalog()?, road)? {
            let radius = crate::constants::roads::ROAD_MERGE_RECALC_RADIUS_TILES;
            for dx in -radius..=radius {
                for dz in -radius..=radius {
                    let (Some(x), Some(z)) = (x.checked_add(dx), z.checked_add(dz)) else {
                        continue;
                    };
                    if bounds.contains_tile(x, z) {
                        changed.insert((
                            x.div_euclid(CHUNK_SIDE as i32),
                            z.div_euclid(CHUNK_SIDE as i32),
                        ));
                    }
                }
            }
        }
    }
    Ok(changed)
}

fn connector_position(
    road: &PlacedRoad,
    shape: &RoadPiece,
    connector: &RoadConnector,
) -> (f64, f64) {
    let pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
    let x = f64::from(road.x) * pixels;
    let north = (f64::from(road.z) + 1.0) * pixels;
    let width = f64::from(shape.footprint.width_tiles) * pixels;
    let depth = f64::from(shape.footprint.height_tiles) * pixels;
    match connector.side {
        RoadSide::North => (x + connector.offset_px, north),
        RoadSide::East => (x + width, north - connector.offset_px),
        RoadSide::South => (x + connector.offset_px, north - depth),
        RoadSide::West => (x, north - connector.offset_px),
    }
}

fn connectors_match(
    left: &PlacedRoad,
    left_shape: &RoadPiece,
    left_connector: &RoadConnector,
    right: &PlacedRoad,
    right_shape: &RoadPiece,
    right_connector: &RoadConnector,
) -> bool {
    if !matches!(
        (left_connector.side, right_connector.side),
        (RoadSide::North, RoadSide::South)
            | (RoadSide::South, RoadSide::North)
            | (RoadSide::East, RoadSide::West)
            | (RoadSide::West, RoadSide::East)
    ) || left_connector.signature.profile != right_connector.signature.profile
        || i32::from(left.base_height) + left_connector.height_steps
            != i32::from(right.base_height) + right_connector.height_steps
    {
        return false;
    }
    let tolerance = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
        * crate::constants::grid::PIXELS_PER_METER;
    let (left_x, left_z) = connector_position(left, left_shape, left_connector);
    let (right_x, right_z) = connector_position(right, right_shape, right_connector);
    if (left_x - right_x).abs() > tolerance || (left_z - right_z).abs() > tolerance {
        return false;
    }
    let left_lanes = &left_connector.signature.lanes;
    let right_lanes = &right_connector.signature.lanes;
    if left_lanes.len() != right_lanes.len() {
        return false;
    }
    let reversed = |road: &PlacedRoad, connector: &RoadConnector| {
        road.flags & ONEWAY_REVERSE != 0 && connector_is_oneway(connector)
    };
    let mut matched = vec![false; right_lanes.len()];
    left_lanes.iter().all(|a| {
        let Some((index, _)) = right_lanes.iter().enumerate().find(|(index, b)| {
            !matched[*index]
                && a.lane_type == b.lane_type
                && (a.lateral_offset_px - b.lateral_offset_px).abs() <= tolerance
                && !((a.direction == b.direction)
                    ^ reversed(left, left_connector)
                    ^ reversed(right, right_connector))
        }) else {
            return false;
        };
        matched[index] = true;
        true
    })
}

fn connector_is_oneway(connector: &RoadConnector) -> bool {
    let mut lanes = connector
        .signature
        .lanes
        .iter()
        .filter(|lane| matches!(lane.lane_type, RoadLaneType::Drive | RoadLaneType::Aux));
    let Some(first) = lanes.next() else {
        return false;
    };
    lanes.all(|lane| lane.direction == first.direction)
}

/// `ONEWAY_REVERSE` reverses every lane of a piece, which would move a two-way
/// road's traffic to the wrong side; such junctions use their mirrored variant.
fn reversible_piece(shape: &RoadPiece) -> bool {
    shape.connectors.iter().all(connector_is_oneway)
}

pub fn roads_connected(left: &PlacedRoad, right: &PlacedRoad) -> Result<bool, WorldError> {
    let index = catalog()?;
    let left_shape = definition(index, left)?;
    let right_shape = definition(index, right)?;
    Ok(left_shape.connectors.iter().any(|a| {
        right_shape
            .connectors
            .iter()
            .any(|b| connectors_match(left, left_shape, a, right, right_shape, b))
    }))
}

#[derive(Clone, Copy)]
enum RecalcMode<'a> {
    // Raw tile batches infer joins; planned paths and templates preserve parallel axes.
    Autotile,
    PreserveParallel,
    PreserveParallelNoJoin(&'a BTreeSet<((i32, i32), usize)>),
}

fn neighbors_for_tile_road(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
    occupied: &BTreeMap<(i32, i32), TileRoadOccupancy>,
    current: &PlacedRoad,
    profile: &str,
    mode: RecalcMode<'_>,
) -> Result<[bool; 4], WorldError> {
    let mut result = [false; 4];
    for &(dx, dz, direction) in &[(0, 1, NORTH), (1, 0, EAST), (0, -1, SOUTH), (-1, 0, WEST)] {
        let (Some(nx), Some(nz)) = (current.x.checked_add(dx), current.z.checked_add(dz)) else {
            continue;
        };
        let desired_side = match direction {
            NORTH => RoadSide::North,
            EAST => RoadSide::East,
            SOUTH => RoadSide::South,
            WEST => RoadSide::West,
            _ => unreachable!(),
        };
        if let RecalcMode::PreserveParallelNoJoin(excluded) = mode {
            let opposite = match direction {
                NORTH => SOUTH,
                EAST => WEST,
                SOUTH => NORTH,
                WEST => EAST,
                _ => unreachable!(),
            };
            if excluded.contains(&((current.x, current.z), direction))
                || excluded.contains(&((nx, nz), opposite))
            {
                continue;
            }
        }
        let current_shape = definition(index, current)?;
        let candidate = if current_shape
            .connectors
            .iter()
            .any(|connector| connector.side == desired_side)
        {
            current.clone()
        } else {
            connector_candidate(index, profile, current, desired_side)
        };
        let shape = definition(index, &candidate)?;
        let Some(connector) = shape
            .connectors
            .iter()
            .find(|connector| connector.side == desired_side)
        else {
            continue;
        };
        let owners: BTreeSet<_> = occupied
            .get(&(nx, nz))
            .into_iter()
            .flat_map(|tile| tile.triangles.iter().flatten())
            .copied()
            .collect();
        for piece in owners {
            let other = pieces[piece].placed();
            if other.x == current.x && other.z == current.z {
                continue;
            }
            let other_profile = road_profile_id(&other.id).unwrap_or_default();
            let other_side = match desired_side {
                RoadSide::North => RoadSide::South,
                RoadSide::East => RoadSide::West,
                RoadSide::South => RoadSide::North,
                RoadSide::West => RoadSide::East,
            };
            let other_shape = definition(index, &other)?;
            let runs_alongside = |piece: &RoadPiece| {
                matches!(piece.shape.as_str(), "straight" | "dead_end" | "slope")
                    && piece.connectors.iter().any(|connector| {
                        matches!(
                            (desired_side, connector.side),
                            (
                                RoadSide::North | RoadSide::South,
                                RoadSide::East | RoadSide::West
                            ) | (
                                RoadSide::East | RoadSide::West,
                                RoadSide::North | RoadSide::South
                            )
                        )
                    })
            };
            let preserve_parallel = matches!(
                mode,
                RecalcMode::PreserveParallel | RecalcMode::PreserveParallelNoJoin(_)
            );
            let bridge_flag = crate::constants::roads::BRIDGE_FLAG as u8;
            let keep_separate_ramps = profile == "ramp"
                && (preserve_parallel || current.flags & other.flags & bridge_flag != 0);
            if profile == other_profile
                && (keep_separate_ramps
                    || preserve_parallel
                        && road_profile(profile).is_some_and(|profile| profile.mergeable))
                && current.base_height == other.base_height
                && runs_alongside(current_shape)
                && runs_alongside(other_shape)
            {
                continue;
            }
            let other_candidate = if other_shape
                .connectors
                .iter()
                .any(|connector| connector.side == other_side)
            {
                other
            } else if is_diagonal_road(&other.id)
                || !matches!(
                    other_shape.shape.as_str(),
                    "straight" | "dead_end" | "turn_90" | "t" | "x"
                )
            {
                // Recalc never re-tiles diagonal pieces, slopes or bridge ramps, so they
                // cannot grow a missing side.
                continue;
            } else {
                connector_candidate(index, other_profile, &other, other_side)
            };
            let other_shape = definition(index, &other_candidate)?;
            let current_can_turn = !current_shape
                .connectors
                .iter()
                .any(|connector| connector.side == desired_side);
            let other_can_turn = !definition(index, &pieces[piece].placed())?
                .connectors
                .iter()
                .any(|connector| connector.side == other_side);
            // A hypothetical connector can reverse when a one-way straight becomes a corner.
            // Existing connectors must retain their traffic direction.
            let matches = [false, true].into_iter().any(|reverse_current| {
                if reverse_current && !current_can_turn {
                    return false;
                }
                [false, true].into_iter().any(|reverse_other| {
                    if reverse_other && !other_can_turn {
                        return false;
                    }
                    let mut candidate = candidate.clone();
                    let mut other_candidate = other_candidate.clone();
                    if reverse_current {
                        candidate.flags ^= ONEWAY_REVERSE;
                    }
                    if reverse_other {
                        other_candidate.flags ^= ONEWAY_REVERSE;
                    }
                    other_shape.connectors.iter().any(|other_connector| {
                        connectors_match(
                            &candidate,
                            shape,
                            connector,
                            &other_candidate,
                            other_shape,
                            other_connector,
                        )
                    })
                })
            });
            if matches {
                result[direction] = true;
                break;
            }
        }
    }
    Ok(result)
}

fn connector_candidate(
    index: &CatalogIndex,
    profile: &str,
    road: &PlacedRoad,
    side: RoadSide,
) -> PlacedRoad {
    let has_x = index.variants.contains_key(&format!("core:{profile}/x"));
    let id = if has_x { "x" } else { "straight" };
    let rotation = if has_x {
        0
    } else if matches!(side, RoadSide::East | RoadSide::West) {
        1
    } else {
        0
    };
    PlacedRoad {
        id: format!("core:{profile}/{id}"),
        rot_mirror: rotation,
        ..road.clone()
    }
}

fn recalc_local_pieces(
    index: &CatalogIndex,
    pieces: &mut [GlobalRoadPiece],
    affected: &BTreeSet<(i32, i32)>,
    mode: RecalcMode<'_>,
) -> Result<(), WorldError> {
    let snapshot = pieces.to_vec();
    let occupied = occupancy(index, &snapshot)?;
    for global in pieces {
        let (x, z) = global_position(global.cx, global.cz, &global.piece);
        if !is_tile_road(&global.id) || !affected.contains(&(x, z)) {
            continue;
        }
        if is_diagonal_road(&global.id) {
            continue;
        }
        let profile = road_profile_id(&global.id).unwrap_or_default().to_owned();
        let shape = definition(index, &global.placed())?;
        if !matches!(
            shape.shape.as_str(),
            "straight" | "dead_end" | "turn_90" | "t" | "x"
        ) {
            continue;
        }
        if shape
            .connectors
            .iter()
            .any(|connector| connector.signature.profile != profile)
        {
            continue;
        }
        let neighbors = neighbors_for_tile_road(
            index,
            &snapshot,
            &occupied,
            &global.placed(),
            &profile,
            mode,
        )?;
        let (id, rotation) = tile_piece_for_neighbors(&profile, neighbors)?;
        global.id = id;
        global.piece.rot_mirror = (global.piece.rot_mirror & !((1 << 3) - 1)) | rotation;
        if road_profile(&profile).is_some_and(|profile| profile.backward_lanes == 0) {
            let road = global.placed();
            // Slopes and bridge ramps have a different base height but still meet this
            // piece at the connector, so adjacency is decided by the connector itself.
            let mut adjacent = Vec::new();
            for piece in &snapshot {
                let other = piece.placed();
                let (other_x, other_z) = global_position(piece.cx, piece.cz, &piece.piece);
                let direction = match (
                    i64::from(other_x) - i64::from(x),
                    i64::from(other_z) - i64::from(z),
                ) {
                    (0, 1) => Some(NORTH),
                    (1, 0) => Some(EAST),
                    (0, -1) => Some(SOUTH),
                    (-1, 0) => Some(WEST),
                    _ => None,
                };
                if road_profile_id(&other.id) != Some(profile.as_str())
                    || !direction.is_some_and(|direction| neighbors[direction])
                {
                    continue;
                }
                let mut meets = false;
                for flags in [road.flags & !ONEWAY_REVERSE, road.flags | ONEWAY_REVERSE] {
                    let candidate = PlacedRoad {
                        flags,
                        ..road.clone()
                    };
                    if roads_connected(&candidate, &other)? {
                        meets = true;
                        break;
                    }
                }
                if meets {
                    adjacent.push(other);
                }
            }
            if !adjacent.is_empty() {
                // A one-way junction passes traffic in one direction per arm, so besides
                // the reverse flag its mirrored variant (same arms) may be the one that
                // keeps every existing link.
                let with_rotation = |variant: u8| PlacedRoad {
                    rot_mirror: (road.rot_mirror & !((1 << 3) - 1)) | variant,
                    ..road.clone()
                };
                let arms = |variant: u8| -> Result<Vec<RoadSide>, WorldError> {
                    let shape = definition(index, &with_rotation(variant))?;
                    let mut sides: Vec<_> = shape
                        .connectors
                        .iter()
                        .map(|connector| connector.side)
                        .collect();
                    sides.sort_by_key(|side| *side as u8);
                    sides.dedup();
                    Ok(sides)
                };
                let base_arms = arms(rotation)?;
                let mut variants = vec![rotation];
                for variant in 0..8u8 {
                    if variant != rotation && arms(variant)? == base_arms {
                        variants.push(variant);
                    }
                }
                'variants: for variant in variants {
                    for reversed in [false, true] {
                        let mut candidate = with_rotation(variant);
                        if reversed {
                            candidate.flags |= ONEWAY_REVERSE;
                        } else {
                            candidate.flags &= !ONEWAY_REVERSE;
                        }
                        let mut compatible = true;
                        for other in &adjacent {
                            if !roads_connected(&candidate, other)? {
                                compatible = false;
                                break;
                            }
                        }
                        if compatible {
                            global.piece.flags = candidate.flags;
                            global.piece.rot_mirror = candidate.rot_mirror;
                            break 'variants;
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

fn commit_road_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    original_chunks: &BTreeMap<(i32, i32), ChunkData>,
    pieces: &[GlobalRoadPiece],
    touched: &BTreeSet<(i32, i32)>,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let (edits, changed) = prepare_road_changes(world, original_chunks, pieces, touched)?;
    apply_prepared_road_changes(world, edits)?;
    Ok(changed)
}

fn regional_ramp_replacement(
    index: &CatalogIndex,
    original: &PlacedRoad,
    candidates: &BTreeSet<PlacedRoad>,
) -> Result<bool, WorldError> {
    let original_shape = definition(index, original)?;
    let is_ramp_join = |shape: &RoadPiece| {
        shape.shape == "side_join"
            && shape.profile == "highway"
            && shape
                .connectors
                .iter()
                .any(|connector| connector.signature.profile == "ramp")
            && shape
                .connectors
                .iter()
                .all(|connector| matches!(connector.signature.profile.as_str(), "highway" | "ramp"))
    };
    let original_straight = planner::straight_axis(original_shape);
    let vertical = match original_straight {
        Some(vertical) if original_shape.profile == "highway" => vertical,
        None if is_ramp_join(original_shape) => {
            let vertical = planner::intersection_has_axis(original_shape, "highway", true);
            let horizontal = planner::intersection_has_axis(original_shape, "highway", false);
            if vertical == horizontal {
                return Ok(false);
            }
            vertical
        }
        _ => return Ok(false),
    };
    let Some(flow) = planner::one_way_flow_axis(original, original_shape, "highway", vertical)
    else {
        return Ok(false);
    };
    let original_tiles = footprint_tiles(index, original)?;
    let mut covered = BTreeSet::new();
    for candidate in candidates {
        if candidate.regional_id != original.regional_id
            || candidate.base_height != original.base_height
            || candidate.overrides_index != original.overrides_index
            || (candidate.flags & !ONEWAY_REVERSE) != (original.flags & !ONEWAY_REVERSE)
        {
            continue;
        }
        let shape = definition(index, candidate)?;
        let compatible_shape = if original_straight.is_some() {
            is_ramp_join(shape)
        } else {
            shape.profile == "highway" && planner::straight_axis(shape) == Some(vertical)
        };
        if !compatible_shape
            || !planner::intersection_has_axis(shape, "highway", vertical)
            || planner::one_way_flow_axis(candidate, shape, "highway", vertical) != Some(flow)
        {
            continue;
        }
        covered.extend(footprint_tiles(index, candidate)?);
    }
    Ok(original_tiles.iter().all(|tile| covered.contains(tile)))
}

fn validate_regional_changes(
    index: &CatalogIndex,
    previous: &BTreeSet<PlacedRoad>,
    next: &BTreeSet<PlacedRoad>,
) -> Result<(), WorldError> {
    for (before, after) in [(previous, next), (next, previous)] {
        for road in before
            .iter()
            .filter(|road| road.regional_id != 0 && !after.contains(*road))
        {
            if !regional_ramp_replacement(index, road, after)? {
                return Err(WorldError::EditRejected(EditRejection::RegionalLocked));
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_regional_history<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    edits: &[ChunkEdit],
    undo: bool,
) -> Result<(), WorldError> {
    let mut previous = BTreeSet::new();
    let mut next = BTreeSet::new();
    for edit in edits {
        let was_resident = world.is_resident(edit.cx, edit.cz);
        let current = world.get(edit.cx, edit.cz)?.to_vec();
        if !was_resident {
            world.release(edit.cx, edit.cz);
        }
        let target = if undo { &edit.before } else { &edit.after };
        for (encoded, roads) in [(&current, &mut previous), (target, &mut next)] {
            let chunk = decode_chunk(encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let section = decode_roads_section(&chunk.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            roads.extend(section_placements(edit.cx, edit.cz, &section)?);
        }
    }
    validate_regional_changes(catalog()?, &previous, &next)
}

fn prepare_road_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    original_chunks: &BTreeMap<(i32, i32), ChunkData>,
    pieces: &[GlobalRoadPiece],
    touched: &BTreeSet<(i32, i32)>,
) -> Result<PreparedRoadChanges, WorldError> {
    let mut edits = Vec::new();
    let mut changed = BTreeSet::new();
    if world.regional_locked() {
        let mut previous = BTreeSet::new();
        for (&(cx, cz), chunk) in original_chunks {
            if !touched.contains(&(cx, cz)) {
                continue;
            }
            let section = decode_roads_section(&chunk.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            previous.extend(section_placements(cx, cz, &section)?);
        }
        let next = pieces
            .iter()
            .filter(|piece| touched.contains(&(piece.cx, piece.cz)))
            .map(GlobalRoadPiece::placed)
            .collect::<BTreeSet<_>>();
        validate_regional_changes(catalog()?, &previous, &next)?;
    }
    for &(cx, cz) in touched {
        if !world.bounds().contains_chunk(cx, cz) {
            continue;
        }
        let Some(original) = original_chunks.get(&(cx, cz)) else {
            continue;
        };
        let original_section = decode_roads_section(&original.roads)
            .map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let current = pieces
            .iter()
            .filter(|global| global.cx == cx && global.cz == cz)
            .map(GlobalRoadPiece::placed)
            .collect::<BTreeSet<_>>();
        let current_placements = section_placements(cx, cz, &original_section)?;
        for road in current.symmetric_difference(&current_placements) {
            for (x, z) in footprint_tiles(catalog()?, road)? {
                world.require_editable_tile(x, z)?;
            }
        }
        let was_resident = world.is_resident(cx, cz);
        let before = world.get(cx, cz)?.to_vec();
        if !was_resident {
            world.release(cx, cz);
        }
        let before_data =
            decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let terrain_changed =
            before_data.heights != original.heights || before_data.edges != original.edges;
        if current == current_placements && !terrain_changed {
            continue;
        }
        let mut next = original.clone();
        if current != current_placements {
            let mut ids = original_section.ids.clone();
            for global in pieces
                .iter()
                .filter(|global| global.cx == cx && global.cz == cz)
            {
                if !ids.iter().any(|id| id == &global.id) {
                    ids.push(global.id.clone());
                }
            }
            ids.sort();
            ids.dedup();
            let mut encoded_pieces = Vec::new();
            for global in pieces
                .iter()
                .filter(|global| global.cx == cx && global.cz == cz)
            {
                let id_index = ids
                    .iter()
                    .position(|id| id == &global.id)
                    .ok_or_else(|| WorldError::InvalidEdit("road id table error".into()))?;
                let id_index = u16::try_from(id_index)
                    .map_err(|_| WorldError::EditRejected(EditRejection::TooManyRoadTypes))?;
                encoded_pieces.push(RoadPieceInstance {
                    id_index,
                    ..global.piece
                });
            }
            encoded_pieces
                .sort_by_key(|piece| (piece.z, piece.x, piece.base_height, piece.id_index));
            let section = RoadSection {
                ids,
                pieces: encoded_pieces,
                overrides: original_section.overrides,
            };
            next.roads = encode_roads_section(&section)
                .map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        }
        TerrainChunk::from_chunk_data(next.clone())
            .map_err(|error| WorldError::InvalidChunk(format!("{error:?}")))?;
        let after = encode_chunk(&next).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        if before != after {
            changed.extend(changed_road_chunks(
                world.bounds(),
                cx,
                cz,
                original,
                &next,
            )?);
            edits.push(ChunkEdit {
                cx,
                cz,
                before,
                after,
            });
        }
    }
    Ok((edits, changed.into_iter().collect()))
}

/// Global tiles that the edits cover with road and that had none before.
pub(crate) type RoadTiles = Vec<((i32, i32), bool)>;

/// Road tiles of one chunk and whether a lot may use that road to get out.
pub(crate) fn chunk_road_tiles(
    cx: i32,
    cz: i32,
    data: &ChunkData,
) -> Result<RoadTiles, WorldError> {
    let section = decode_roads_section(&data.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let mut tiles = Vec::new();
    for piece in &section.pieces {
        let road = global_road_piece(cx, cz, &section, piece.clone())?.placed();
        let index = catalog()?;
        let usable = allows_trip_access(&definition(index, &road)?.profile);
        tiles.extend(
            footprint_tiles(index, &road)?
                .into_iter()
                .map(|tile| (tile, usable)),
        );
    }
    Ok(tiles)
}

fn newly_covered_tiles(edits: &[ChunkEdit]) -> Result<BTreeSet<(i32, i32)>, WorldError> {
    let index = catalog()?;
    let (mut before, mut after) = (BTreeSet::new(), BTreeSet::new());
    for edit in edits {
        for (encoded, tiles) in [(&edit.before, &mut before), (&edit.after, &mut after)] {
            let data = decode_chunk(encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let section = decode_roads_section(&data.roads)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            for piece in &section.pieces {
                let road = global_road_piece(edit.cx, edit.cz, &section, piece.clone())?.placed();
                tiles.extend(footprint_tiles(index, &road)?);
            }
        }
    }
    Ok(after.difference(&before).copied().collect())
}

fn apply_prepared_road_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    mut edits: Vec<ChunkEdit>,
) -> Result<(), WorldError> {
    let covered = newly_covered_tiles(&edits)?;
    world.clear_zones_under(&mut edits, &covered)?;
    world.validate_edit_chunks(&edits)?;
    for edit in &edits {
        world.put(edit.cx, edit.cz, edit.after.clone())?;
    }
    if !edits.is_empty() {
        world.push_history(edits);
    }
    Ok(())
}

fn apply_road_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    builds: &[RoadBuild],
    one_way: Option<bool>,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    let mut tiles = Vec::with_capacity(builds.len());
    for build in builds {
        world.require_editable_tile(build.x, build.z)?;
        if !bounds.contains_tile(build.x, build.z) {
            return Err(WorldError::OutsideWorld(build.x, build.z));
        }
        tiles.push((build.x, build.z));
    }
    for &tile in &tiles {
        if world.building_occupies(tile)? {
            return Err(WorldError::Building(BuildingErrorCode::FootprintOccupied));
        }
    }
    let index = catalog()?;
    let affected = affected_tiles(&tiles);
    let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let touched = candidate_anchor_chunks(index, bounds, &query);
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;
    let mut occupied = occupancy(index, &pieces)?;

    for build in builds {
        let is_oneway = build.one_way || one_way.unwrap_or(false);
        let road = PlacedRoad {
            id: if is_oneway {
                "core:street_oneway/straight".into()
            } else {
                "core:street/straight".into()
            },
            x: build.x,
            z: build.z,
            rot_mirror: 0,
            base_height: build.base_height,
            flags: if is_oneway { ONEWAY_REVERSE } else { 0 },
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        if pieces.iter().any(|existing| {
            existing.id == road.id
                && existing.piece.base_height == road.base_height
                && global_position(existing.cx, existing.cz, &existing.piece) == (road.x, road.z)
        }) {
            continue;
        }
        let level = road_height_range(index, &road)?;
        let mut tile_triangles: BTreeMap<(i32, i32), Vec<RoadTriangle>> = BTreeMap::new();
        for (tile, side) in footprint_triangles(index, &road)? {
            tile_triangles.entry(tile).or_default().push(side);
        }
        let piece_index = pieces.len();
        for (tile, sides) in tile_triangles {
            let existing = occupied.entry(tile).or_default();
            require_clearance(existing, &road, &sides, index)?;
            for side in sides {
                existing.triangles[triangle_index(side)].push(piece_index);
            }
            existing.levels.entry(level).or_default().push(piece_index);
        }
        pieces.push(GlobalRoadPiece::from_placed(&road));
    }

    recalc_local_pieces(index, &mut pieces, &affected, RecalcMode::Autotile)?;
    validate_local_intersections(index, &original_chunks, &pieces, &affected)?;

    commit_road_changes(world, &original_chunks, &pieces, &touched)
}

fn remove_roads_with_connection_guard<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
    selection: RoadSelection,
    triangle: Option<RoadTriangle>,
) -> Result<(Vec<(i32, i32)>, usize), WorldError> {
    if tiles.is_empty() {
        return Ok((Vec::new(), 0));
    }
    for &(x, z) in tiles {
        world.require_editable_tile(x, z)?;
    }
    let connected_before = crate::regional_highways::has_player_connection_to_gate(world)?;
    world.apply_atomic_edit(|world| {
        let changed = apply_removal_patch(world, tiles, selection, triangle)?;
        if connected_before && !crate::regional_highways::has_player_connection_to_gate(world)? {
            return Err(WorldError::EditRejected(
                EditRejection::DemolishLastConnection,
            ));
        }
        Ok(changed)
    })
}

fn apply_removal_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
    selection: RoadSelection,
    triangle: Option<RoadTriangle>,
) -> Result<(Vec<(i32, i32)>, usize), WorldError> {
    let bounds = world.bounds();
    for &(x, z) in tiles {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::OutsideWorld(x, z));
        }
    }
    let index = catalog()?;
    let targets: BTreeSet<_> = tiles.iter().copied().collect();
    let initial_keys = candidate_anchor_chunks(index, bounds, &targets);
    let (_, initial) = existing_global_pieces(world, &initial_keys)?;
    let selected = select_road_pieces(index, &initial, &targets, selection, triangle)?;
    let selected_regional = initial
        .iter()
        .filter_map(|global| {
            let road = global.placed();
            selected.contains(&road).then_some(road)
        })
        .filter(|road| road.regional_id != 0)
        .collect::<Vec<_>>();
    for road in &selected_regional {
        if footprint_tiles(index, road)?.into_iter().any(|(x, z)| {
            x == bounds.min_x || x == bounds.max_x || z == bounds.min_z || z == bounds.max_z
        }) {
            return Err(WorldError::EditRejected(EditRejection::RegionalGate));
        }
    }
    if world.regional_locked() && !selected_regional.is_empty() {
        return Err(WorldError::EditRejected(EditRejection::RegionalLocked));
    }
    let mut removed_tiles = BTreeSet::new();
    for global in &initial {
        if selected.contains(&global.placed()) {
            removed_tiles.extend(footprint_tiles(index, &global.placed())?);
        }
    }
    if removed_tiles.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let affected = affected_tiles(&removed_tiles.into_iter().collect::<Vec<_>>());
    let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let keys = candidate_anchor_chunks(index, bounds, &query);
    let (original_chunks, pieces) = existing_global_pieces(world, &keys)?;
    let mut retained = Vec::with_capacity(pieces.len());
    for global in pieces {
        if !selected.contains(&global.placed()) {
            retained.push(global);
        }
    }
    recalc_local_pieces(
        index,
        &mut retained,
        &affected,
        RecalcMode::PreserveParallel,
    )?;
    validate_local_intersections(index, &original_chunks, &retained, &affected)?;
    let changed = commit_road_changes(world, &original_chunks, &retained, &keys)?;
    Ok((changed, selected.len()))
}

fn apply_oneway_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
    selection: RoadSelection,
    reversed: bool,
    triangle: Option<RoadTriangle>,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    for &(x, z) in tiles {
        world.require_editable_tile(x, z)?;
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::OutsideWorld(x, z));
        }
    }
    let index = catalog()?;
    let targets: BTreeSet<_> = tiles.iter().copied().collect();
    let touched = candidate_anchor_chunks(index, bounds, &targets);
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;
    let selected = select_road_pieces(index, &pieces, &targets, selection, triangle)?;
    for global in &mut pieces {
        let road = global.placed();
        let shape = definition(index, &road)?;
        if selected.contains(&road)
            && !shape.connectors.is_empty()
            && shape.connectors.iter().all(connector_is_oneway)
        {
            if reversed {
                global.piece.flags |= ONEWAY_REVERSE;
            } else {
                global.piece.flags &= !ONEWAY_REVERSE;
            }
        }
    }
    commit_road_changes(world, &original_chunks, &pieces, &touched)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{FlatSource, WorldBounds};

    #[test]
    fn catalog_accepts_partial_triangle_footprints() {
        let mut piece = load_builtin_road_catalog()
            .unwrap()
            .pieces
            .into_iter()
            .find(|piece| piece.id == "core:street/straight")
            .unwrap();
        assert!(validate_supported_footprint(&piece).is_ok());
        piece.footprint.triangles = Some(vec![
            (0, 0, RoadTriangle::North),
            (0, 0, RoadTriangle::East),
        ]);
        assert!(validate_supported_footprint(&piece).is_ok());
    }

    #[test]
    fn migration_rewrites_legacy_ids_and_drops_wide_pieces() {
        let mut world = road_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec![
                "core:local_2/turn".into(),
                "core:ramp_1/straight".into(),
                "core:avenue_4/straight".into(),
            ],
            pieces: vec![
                RoadPieceInstance {
                    id_index: 0,
                    x: 0,
                    z: 0,
                    rot_mirror: 0,
                    base_height: 0,
                    flags: 0,
                    regional_id: 0,
                    overrides_index: 0xffff,
                },
                RoadPieceInstance {
                    id_index: 1,
                    x: 1,
                    z: 0,
                    rot_mirror: 0,
                    base_height: 0,
                    flags: 0,
                    regional_id: 0,
                    overrides_index: 0xffff,
                },
                RoadPieceInstance {
                    id_index: 2,
                    x: 2,
                    z: 0,
                    rot_mirror: 0,
                    base_height: 0,
                    flags: 0,
                    regional_id: 0,
                    overrides_index: 0xffff,
                },
            ],
            overrides: Vec::new(),
        })
        .unwrap();

        assert_eq!(
            migrate_loaded_roads(&mut chunk).unwrap(),
            vec!["core:avenue_4/straight"]
        );
        let section = decode_roads_section(&chunk.roads).unwrap();
        assert_eq!(
            section.ids,
            vec!["core:street/turn_90", "core:ramp/straight"]
        );
        assert_eq!(section.pieces.len(), 2);
    }

    #[test]
    fn loading_a_legacy_chunk_persists_migrated_road_ids() {
        struct LegacyRoadSource(Vec<u8>);
        impl ChunkSource for LegacyRoadSource {
            fn load(&self, _cx: i32, _cz: i32) -> Result<Vec<u8>, WorldError> {
                Ok(self.0.clone())
            }
        }

        let flat = FlatSource::new().unwrap();
        let mut chunk = decode_chunk(&flat.load(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:local_2/straight".into()],
            pieces: vec![RoadPieceInstance {
                id_index: 0,
                x: 0,
                z: 0,
                rot_mirror: 0,
                base_height: 0,
                flags: 0,
                regional_id: 0,
                overrides_index: 0xffff,
            }],
            overrides: Vec::new(),
        })
        .unwrap();
        let source = LegacyRoadSource(encode_chunk(&chunk).unwrap());
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: 0,
                min_z: 0,
                max_x: CHUNK_SIDE as i32 - 1,
                max_z: CHUNK_SIDE as i32 - 1,
            },
            source,
        )
        .unwrap();

        let migrated = world.get(0, 0).unwrap().to_vec();
        assert_eq!(world.modified_chunks().len(), 1);
        assert_eq!(
            decode_roads_section(&decode_chunk(&migrated).unwrap().roads)
                .unwrap()
                .ids,
            vec!["core:street/straight"]
        );
        world.release(0, 0);
        assert_eq!(world.get(0, 0).unwrap(), migrated);
    }

    #[test]
    fn partial_triangle_occupancy_selects_each_half_and_shares_one_level() {
        let catalog = load_builtin_road_catalog().unwrap();
        let base = catalog
            .pieces
            .into_iter()
            .find(|piece| piece.id == "core:ramp/straight")
            .unwrap();
        let mut north = base.clone();
        north.id = "core:test/north_east_half".into();
        north.footprint.triangles = Some(vec![
            (0, 0, RoadTriangle::North),
            (0, 0, RoadTriangle::East),
        ]);
        let mut south = base;
        south.id = "core:test/south_west_half".into();
        south.footprint.triangles = Some(vec![
            (0, 0, RoadTriangle::South),
            (0, 0, RoadTriangle::West),
        ]);
        let mut variants = BTreeMap::new();
        for piece in [north, south] {
            let transformed = (0..8)
                .map(|rotation| {
                    if rotation < 4 {
                        piece.rotated(rotation)
                    } else {
                        piece.mirrored().rotated(rotation - 4)
                    }
                })
                .collect();
            variants.insert(piece.id.clone(), transformed);
        }
        let index = CatalogIndex {
            variants,
            max_width: 1,
            max_depth: 1,
        };
        let roads = vec![
            GlobalRoadPiece::from_placed(&placed("core:test/north_east_half", 0, 0)),
            GlobalRoadPiece::from_placed(&placed("core:test/south_west_half", 0, 0)),
        ];
        let north_only = occupancy(&index, &roads[..1]).unwrap();
        assert_eq!(
            north_only[&(0, 0)]
                .triangles
                .iter()
                .map(Vec::len)
                .collect::<Vec<_>>(),
            vec![1, 1, 0, 0]
        );
        assert!(require_clearance(
            north_only.get(&(0, 0)).unwrap(),
            &placed("core:test/south_west_half", 0, 0),
            &[RoadTriangle::South, RoadTriangle::West],
            &index,
        )
        .is_ok());
        assert!(require_clearance(
            north_only.get(&(0, 0)).unwrap(),
            &placed("core:test/south_west_half", 0, 0),
            &[RoadTriangle::East, RoadTriangle::South],
            &index,
        )
        .is_err());
        let occupied = occupancy(&index, &roads).unwrap();
        let tile = occupied.get(&(0, 0)).unwrap();
        assert_eq!(tile.levels.len(), 1);
        assert_eq!(
            tile.levels
                .values()
                .next()
                .unwrap()
                .iter()
                .collect::<BTreeSet<_>>()
                .len(),
            2
        );
        assert!(tile.triangles.iter().all(|owners| owners.len() == 1));
        assert!(require_clearance(
            tile,
            &placed("core:test/north_east_half", 0, 0),
            &[RoadTriangle::North, RoadTriangle::East],
            &index,
        )
        .is_err());
        for (side, expected) in [
            (RoadTriangle::North, "core:test/north_east_half"),
            (RoadTriangle::East, "core:test/north_east_half"),
            (RoadTriangle::South, "core:test/south_west_half"),
            (RoadTriangle::West, "core:test/south_west_half"),
        ] {
            let selected = select_road_pieces(
                &index,
                &roads,
                &BTreeSet::from([(0, 0)]),
                RoadSelection::Height(0),
                Some(side),
            )
            .unwrap();
            assert_eq!(selected.len(), 1);
            assert_eq!(selected.iter().next().unwrap().id, expected);
        }
    }

    #[test]
    fn persisted_triangle_halves_share_a_level_and_remove_independently() {
        let mut world = road_world();
        let north = placed("core:test_triangle/north_east_half", 0, 0);
        let south = placed("core:test_triangle/south_west_half", 0, 0);
        world
            .place_road_pieces(&[north.clone(), south.clone()])
            .unwrap();
        world.release(0, 0);
        assert_eq!(
            world.road_pieces_at(0, 0).unwrap(),
            vec![north.clone(), south.clone()]
        );

        let encoded = world.get(0, 0).unwrap().to_vec();
        let data = decode_chunk(&encoded).unwrap();
        let section = decode_roads_section(&data.roads).unwrap();
        let roads = section_placements(0, 0, &section)
            .unwrap()
            .iter()
            .map(GlobalRoadPiece::from_placed)
            .collect::<Vec<_>>();
        let occupied = occupancy(catalog().unwrap(), &roads).unwrap();
        assert_eq!(occupied[&(0, 0)].levels.len(), 1);

        world
            .remove_roads_triangle_selected(&[(0, 0)], false, Some(RoadTriangle::East))
            .unwrap();
        world.release(0, 0);
        assert_eq!(world.road_pieces_at(0, 0).unwrap(), vec![south]);
    }

    #[test]
    fn triangle_query_tracks_free_and_occupied_halves() {
        let mut world = road_world();
        let north = placed("core:test_triangle/north_east_half", -1, 0);
        let south = placed("core:test_triangle/south_west_half", -1, 0);
        world
            .place_road_pieces(std::slice::from_ref(&north))
            .unwrap();
        for side in [RoadTriangle::North, RoadTriangle::East] {
            assert_eq!(
                world.road_pieces_at_triangle(-1, 0, side).unwrap(),
                vec![north.clone()]
            );
        }
        for side in [RoadTriangle::South, RoadTriangle::West] {
            assert!(world
                .road_pieces_at_triangle(-1, 0, side)
                .unwrap()
                .is_empty());
        }
        world
            .place_road_pieces(std::slice::from_ref(&south))
            .unwrap();
        world.release(-1, 0);
        assert_eq!(
            world
                .road_pieces_at_triangle(-1, 0, RoadTriangle::West)
                .unwrap(),
            vec![south]
        );
        world.undo().unwrap();
        assert!(world
            .road_pieces_at_triangle(-1, 0, RoadTriangle::West)
            .unwrap()
            .is_empty());
        assert_eq!(
            world
                .road_pieces_at_triangle(-1, 0, RoadTriangle::East)
                .unwrap(),
            vec![north]
        );
        assert!(world
            .road_pieces_at_triangle(64, 0, RoadTriangle::North)
            .is_err());
    }

    fn road_world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(
            WorldBounds {
                min_x: -64,
                min_z: -64,
                max_x: 63,
                max_z: 63,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn intersection_overrides_apply_to_clusters_and_survive_save_undo_and_reset() {
        let mut world = road_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:regional/x_street_oneway_00".into()],
            pieces: [0, 1]
                .map(|x| RoadPieceInstance {
                    id_index: 0,
                    x,
                    z: 0,
                    rot_mirror: 1,
                    base_height: 0,
                    flags: 0,
                    regional_id: 0,
                    overrides_index: 0xffff,
                })
                .to_vec(),
            overrides: vec![r#"{"control":"future"}"#.into()],
        })
        .unwrap();
        let decoded = decode_roads_section(&chunk.roads).unwrap();
        let mut section = decoded;
        section.pieces[0].overrides_index = 0;
        chunk.roads = encode_roads_section(&section).unwrap();
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();

        let info = world.intersection_info(0, 0).unwrap();
        assert_eq!(
            info,
            IntersectionInfo {
                crosswalks: true,
                default: true,
            }
        );
        let changed = world.set_intersection_crosswalks(0, 0, false).unwrap();
        assert!(!changed.is_empty());
        assert_eq!(
            world.intersection_info(0, 0).unwrap(),
            IntersectionInfo {
                crosswalks: false,
                default: true,
            }
        );

        let saved = world.get(0, 0).unwrap().to_vec();
        let saved_data = decode_chunk(&saved).unwrap();
        let saved_section = decode_roads_section(&saved_data.roads).unwrap();
        assert!(saved_section
            .pieces
            .iter()
            .all(|piece| piece.overrides_index != 0xffff));
        let first_override: serde_json::Value = serde_json::from_str(
            &saved_section.overrides[usize::from(saved_section.pieces[0].overrides_index)],
        )
        .unwrap();
        assert_eq!(first_override["control"], "future");
        assert_eq!(first_override["crosswalks"], false);

        let mut loaded = road_world();
        loaded.put(0, 0, saved).unwrap();
        assert_eq!(
            loaded.intersection_info(1, 0).unwrap(),
            IntersectionInfo {
                crosswalks: false,
                default: true,
            }
        );
        world.undo().unwrap();
        assert!(world.intersection_info(0, 0).unwrap().crosswalks);
        world.redo().unwrap();
        assert!(!world.intersection_info(0, 0).unwrap().crosswalks);

        world.set_intersection_crosswalks(0, 0, true).unwrap();
        assert!(world.intersection_info(0, 0).unwrap().crosswalks);
        let reset_data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let reset_section = decode_roads_section(&reset_data.roads).unwrap();
        assert_ne!(reset_section.pieces[0].overrides_index, 0xffff);
        assert_eq!(reset_section.pieces[1].overrides_index, 0xffff);
        let preserved: serde_json::Value = serde_json::from_str(
            &reset_section.overrides[usize::from(reset_section.pieces[0].overrides_index)],
        )
        .unwrap();
        assert_eq!(preserved["control"], "future");
        assert!(preserved.get("crosswalks").is_none());
    }

    #[test]
    fn intersection_defaults_off_for_regional_only_roads_and_rejects_other_tiles() {
        let mut world = road_world();
        world
            .build_road_path(&[(0, -2), (0, 2)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(-2, 0), (2, 0)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(
            world.intersection_info(0, 0).unwrap(),
            IntersectionInfo {
                crosswalks: false,
                default: false,
            }
        );
        assert!(matches!(
            world.intersection_info(10, 10),
            Err(WorldError::EditRejected(EditRejection::NotIntersection))
        ));
    }

    #[test]
    fn road_template_places_relative_pieces_atomically_and_can_be_undone() {
        let mut world = road_world();
        let mut road = placed("core:street/straight", 0, 0);
        road.base_height = 1;
        let changed = world
            .place_road_template(&[road], (0, 0))
            .expect("template fits flat terrain");
        assert!(changed.contains(&(0, 0)));
        assert_eq!(world.road_pieces_at(0, 0).unwrap()[0].base_height, 1);
        assert_eq!(world.undo().unwrap(), changed);
        assert!(world.road_pieces_at(0, 0).unwrap().is_empty());
    }

    #[test]
    fn road_template_rejects_water_without_mutating_the_world() {
        let mut world = road_world();
        world.paint_water(&[(0, 0)], true).unwrap();
        let before = world.modified_chunks();
        let chunk = world.get(0, 0).unwrap().to_vec();
        let road = placed("core:street/straight", 0, 0);
        assert_eq!(
            world.place_road_template(&[road], (0, 0)),
            Err(WorldError::EditRejected(EditRejection::TemplateOnWater))
        );
        assert_eq!(world.modified_chunks(), before);
        assert_eq!(world.get(0, 0).unwrap(), chunk);
        assert!(world.can_undo() && !world.can_redo());
        assert!(world.road_pieces_at(0, 0).unwrap().is_empty());
    }

    #[test]
    fn road_template_rejects_terrain_that_differs_from_its_anchor() {
        let mut world = road_world();
        world
            .edit_terrain(
                crate::terrain_edit::TerrainEditOperation::Raise,
                crate::terrain_edit::TileArea::tile(0, 0),
                1,
                true,
            )
            .unwrap();
        let before = world.modified_chunks();
        let road = placed("core:street/straight", 1, 0);
        assert_eq!(
            world.place_road_template(&[road], (0, 0)),
            Err(WorldError::EditRejected(
                EditRejection::TemplateRequiresFlat
            ))
        );
        assert_eq!(world.modified_chunks(), before);
        assert!(world.road_pieces_at(1, 0).unwrap().is_empty());
    }

    #[test]
    fn built_in_templates_form_reachable_lane_graphs_on_flat_ground() {
        for source in [
            include_str!("../../../assets/roads/templates/diamond.json"),
            include_str!("../../../assets/roads/templates/cloverleaf.json"),
        ] {
            let document: serde_json::Value = serde_json::from_str(source).unwrap();
            let pieces = document["pieces"].as_array().unwrap();
            let placements = pieces
                .iter()
                .map(|piece| {
                    let position = piece["position"].as_array().unwrap();
                    PlacedRoad {
                        id: piece["id"].as_str().unwrap().to_owned(),
                        x: position[0].as_i64().unwrap() as i32,
                        z: position[1].as_i64().unwrap() as i32,
                        rot_mirror: piece["rotation"].as_u64().unwrap() as u8,
                        base_height: piece["relativeHeightSteps"].as_i64().unwrap() as i16,
                        flags: piece["flags"].as_u64().unwrap() as u8,
                        regional_id: 0,
                        overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX
                            as u16,
                    }
                })
                .collect::<Vec<_>>();
            let mut world = road_world();
            world
                .place_road_template(&placements, (0, 0))
                .expect("built-in template fits the flat map");
            let graph = world.lane_graph_in_area(-8, -8, 8, 8).unwrap();
            assert!(!graph.lanes.is_empty());
            let drive_lanes = graph
                .lanes
                .iter()
                .filter(|lane| lane.lane_type == RoadLaneType::Drive)
                .collect::<Vec<_>>();
            assert!(!drive_lanes.is_empty());

            let mut adjacency: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
            for connection in &graph.connections {
                adjacency
                    .entry(&connection.from_lane)
                    .or_default()
                    .insert(&connection.to_lane);
                adjacency
                    .entry(&connection.to_lane)
                    .or_default()
                    .insert(&connection.from_lane);
            }
            for intersection in &graph.intersections {
                for first in &intersection.lane_ids {
                    for second in &intersection.lane_ids {
                        if first != second {
                            adjacency.entry(first).or_default().insert(second);
                        }
                    }
                }
            }
            let mut remaining = drive_lanes
                .iter()
                .map(|lane| lane.id.as_str())
                .collect::<BTreeSet<_>>();
            let mut component_sizes = Vec::new();
            while let Some(&first) = remaining.iter().next() {
                let mut reachable = BTreeSet::from([first]);
                let mut pending = vec![first];
                while let Some(lane) = pending.pop() {
                    for &next in adjacency.get(lane).into_iter().flatten() {
                        if remaining.contains(next) && reachable.insert(next) {
                            pending.push(next);
                        }
                    }
                }
                for lane in &reachable {
                    remaining.remove(lane);
                }
                component_sizes.push(reachable.len());
            }
            assert_eq!(component_sizes.len(), 2);
            assert_eq!(component_sizes.iter().sum::<usize>(), drive_lanes.len());
        }
    }

    #[test]
    fn lane_graph_cache_tracks_edits_history_and_chunk_release() {
        let mut world = road_world();
        let first = world.lane_graph_in_area(-1, -1, 1, 1).unwrap();
        assert!(first.lanes.is_empty());
        assert_eq!(world.lane_graph_cache.entries.len(), 1);
        world
            .place_road_pieces(&[placed("core:street/straight", 0, 0)])
            .unwrap();
        assert!(world.lane_graph_cache.entries.is_empty());
        let built = world.lane_graph_in_area(-1, -1, 1, 1).unwrap();
        assert!(!built.lanes.is_empty());
        assert_eq!(world.lane_graph_in_area(-1, -1, 1, 1).unwrap(), built);
        world.undo().unwrap();
        assert!(world
            .lane_graph_in_area(-1, -1, 1, 1)
            .unwrap()
            .lanes
            .is_empty());
        world.redo().unwrap();
        assert_eq!(world.lane_graph_in_area(-1, -1, 1, 1).unwrap(), built);
        world.release(0, 0);
        assert_eq!(world.lane_graph_cache.entries.len(), 1);
        assert_eq!(world.lane_graph_in_area(-1, -1, 1, 1).unwrap(), built);
    }

    #[test]
    fn edits_mark_built_regions_and_their_neighbors_for_rebuild() {
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: -128,
                min_z: -64,
                max_x: 127,
                max_z: 63,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap();
        for rx in -1..=1 {
            assert!(world.lane_graph_region(rx, 0).unwrap().lanes.is_empty());
        }
        assert!(world.refresh_dirty_lane_regions().unwrap().is_empty());
        world
            .place_road_pieces(&[placed("core:street/straight", 70, 5)])
            .unwrap();
        let refreshed = world.refresh_dirty_lane_regions().unwrap();
        let regions = refreshed
            .iter()
            .map(|(region, _)| *region)
            .collect::<Vec<_>>();
        assert_eq!(regions, vec![[0, 0], [1, 0]]);
        assert!(refreshed[0].1.lanes.is_empty());
        assert!(!refreshed[1].1.lanes.is_empty());
        assert!(refreshed[1]
            .1
            .lanes
            .iter()
            .all(|lane| lane.region == [1, 0]));
        assert!(world.refresh_dirty_lane_regions().unwrap().is_empty());
        world.release(4, 0);
        assert!(world.refresh_dirty_lane_regions().unwrap().is_empty());
    }

    #[test]
    fn lane_graph_reads_control_overrides_and_approach_priority() {
        let mut world = road_world();
        world
            .place_road_pieces(&[placed("core:street/x_dirt_00", 0, 0)])
            .unwrap();
        let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let mut section = decode_roads_section(&data.roads).unwrap();
        section.overrides.push(r#"{"control":"signal"}"#.to_owned());
        section.pieces[0].overrides_index = 0;
        data.roads = encode_roads_section(&section).unwrap();
        world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();
        let graph = world.lane_graph_in_area(0, 0, 0, 0).unwrap();
        assert_eq!(graph.intersections[0].control, "signal");
        assert!(graph.lanes.iter().any(|lane| lane.priority == 1));
        assert!(graph.lanes.iter().any(|lane| lane.priority == 2));
    }

    fn road_ids(
        world: &mut ChunkWorld<FlatSource>,
        cx: i32,
        cz: i32,
    ) -> Vec<(i32, i32, i16, String)> {
        let encoded = world.get(cx, cz).unwrap();
        let data = decode_chunk(encoded).unwrap();
        let section = decode_roads_section(&data.roads).unwrap();
        section
            .pieces
            .iter()
            .map(|piece| {
                (
                    cx * CHUNK_SIDE as i32 + i32::from(piece.x),
                    cz * CHUNK_SIDE as i32 + i32::from(piece.z),
                    piece.base_height,
                    section
                        .ids
                        .get(usize::from(piece.id_index))
                        .cloned()
                        .unwrap_or_default(),
                )
            })
            .collect()
    }

    fn placed(id: &str, x: i32, z: i32) -> PlacedRoad {
        PlacedRoad {
            id: id.into(),
            x,
            z,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        }
    }

    #[test]
    fn tile_piece_removal_and_undo_preserve_chunk_boundaries() {
        let mut world = road_world();
        let mut road = placed("core:regional/dead_end", 15, 0);
        road.flags = 0b1000_0010;
        road.regional_id = 37;
        let expected = vec![(0, -1), (0, 0), (1, -1), (1, 0)];
        assert_eq!(world.place_road_pieces(&[road.clone()]).unwrap(), expected);
        world.release(0, 0);
        assert_eq!(world.road_pieces_at(15, 0).unwrap(), vec![road.clone()]);
        let before = world.modified_chunks();
        assert!(world.build_roads(&[(15, 0, 0)]).is_err());
        assert_eq!(world.modified_chunks(), before);

        assert_eq!(world.remove_roads(&[(15, 0)]).unwrap(), expected);
        assert!(world.road_pieces_at(15, 0).unwrap().is_empty());
        assert_eq!(world.undo().unwrap(), expected);
        assert_eq!(world.road_pieces_at(15, 0).unwrap(), vec![road]);
        assert_eq!(world.redo().unwrap(), expected);
        assert!(world.road_pieces_at(15, 0).unwrap().is_empty());
    }

    #[test]
    fn render_tiles_include_partial_roads_and_follow_history_on_negative_chunks() {
        let mut world = road_world();
        let half = placed("core:test_triangle/north_east_half", -1, 0);
        world.place_road_pieces(&[half]).unwrap();
        let tiles = |world: &mut ChunkWorld<FlatSource>| {
            render_road_tiles(-1, 0, world.get(-1, 0).unwrap()).unwrap()
        };
        assert_eq!(tiles(&mut world), vec![(-1, 0)]);
        world.remove_roads(&[(-1, 0)]).unwrap();
        assert!(tiles(&mut world).is_empty());
        world.undo().unwrap();
        assert_eq!(tiles(&mut world), vec![(-1, 0)]);
        world.redo().unwrap();
        assert!(tiles(&mut world).is_empty());
    }

    #[test]
    fn road_changes_invalidate_neighbor_chunks_for_merge_seams() {
        let mut world = road_world();
        let before = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let mut after = before.clone();
        after.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:street_oneway/straight".into()],
            pieces: vec![RoadPieceInstance {
                id_index: 0,
                x: 15,
                z: 15,
                rot_mirror: 0,
                base_height: 0,
                flags: 0,
                regional_id: 0,
                overrides_index: 0xffff,
            }],
            overrides: Vec::new(),
        })
        .unwrap();

        let changed = changed_road_chunks(world.bounds(), 0, 0, &before, &after).unwrap();
        assert!(changed.contains(&(0, 0)));
        assert!(changed.contains(&(1, 0)));
        assert!(changed.contains(&(0, 1)));
        assert!(changed.contains(&(1, 1)));
    }

    #[test]
    fn removing_and_undoing_a_parallel_road_recomputes_its_merge_group() {
        let mut world = road_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:highway/straight".into()],
            pieces: (0..3)
                .map(|x| RoadPieceInstance {
                    id_index: 0,
                    x,
                    z: 0,
                    rot_mirror: 0,
                    base_height: 0,
                    flags: 0,
                    regional_id: 0,
                    overrides_index: 0xffff,
                })
                .collect(),
            overrides: Vec::new(),
        })
        .unwrap();
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let collect = |world: &mut ChunkWorld<FlatSource>| {
            [0, 1, 2]
                .into_iter()
                .flat_map(|x| world.road_pieces_at(x, 0).unwrap())
                .collect::<Vec<_>>()
        };
        let placed = collect(&mut world);
        assert_eq!(placed.len(), 3, "{placed:?}");
        let original = compute_road_merges(&placed).unwrap();
        assert_eq!(original.seams.len(), 2, "{placed:?}");

        world.remove_roads(&[(1, 0)]).unwrap();
        assert!(compute_road_merges(&collect(&mut world))
            .unwrap()
            .seams
            .is_empty());
        world.undo().unwrap();
        assert_eq!(compute_road_merges(&collect(&mut world)).unwrap(), original);
    }

    #[test]
    fn connector_matching_checks_position_profile_height_and_lane_directions() {
        let a = placed("core:street/straight", 0, 0);
        let mut b = placed("core:street/straight", 0, 1);
        assert!(roads_connected(&a, &b).unwrap());
        b.base_height = 1;
        assert!(!roads_connected(&a, &b).unwrap());
        b.base_height = 0;
        b.x = 1;
        assert!(!roads_connected(&a, &b).unwrap());
        b.x = 0;
        b.id = "core:street_oneway/straight".into();
        assert!(!roads_connected(&a, &b).unwrap());

        let mut a = placed("core:street_oneway/straight", 0, 0);
        assert!(roads_connected(&a, &b).unwrap());
        b.flags |= ONEWAY_REVERSE;
        assert!(!roads_connected(&a, &b).unwrap());
        a.flags |= ONEWAY_REVERSE;
        assert!(roads_connected(&a, &b).unwrap());
    }

    #[test]
    fn autotiling_matches_every_neighbor_combination_on_a_five_by_five_grid() {
        let neighbors = [
            (0, 1, RoadSide::North),
            (1, 0, RoadSide::East),
            (0, -1, RoadSide::South),
            (-1, 0, RoadSide::West),
        ];
        for mask in 0usize..(1 << neighbors.len()) {
            let mut world = road_world();
            let mut tiles = vec![(2, 2, 0)];
            for (index, &(dx, dz, _)) in neighbors.iter().enumerate() {
                if mask & (1 << index) != 0 {
                    tiles.push((2 + dx, 2 + dz, 0));
                }
            }
            world.build_roads(&tiles).unwrap();
            let center = world.road_pieces_at(2, 2).unwrap().pop().unwrap();
            let shape = definition(catalog().unwrap(), &center).unwrap();
            if mask == 0 {
                assert_eq!(shape.shape, "dead_end");
                continue;
            }
            assert_eq!(shape.connectors.len(), mask.count_ones() as usize);
            for (index, &(dx, dz, side)) in neighbors.iter().enumerate() {
                let expected = mask & (1 << index) != 0;
                assert_eq!(
                    shape
                        .connectors
                        .iter()
                        .any(|connector| connector.side == side),
                    expected,
                    "mask {mask:04b}, side {side:?}, piece {}, rotation {}, connectors {:?}",
                    center.id,
                    center.rot_mirror,
                    shape
                        .connectors
                        .iter()
                        .map(|connector| connector.side)
                        .collect::<Vec<_>>(),
                );
                if expected {
                    let adjacent = world.road_pieces_at(2 + dx, 2 + dz).unwrap();
                    assert!(roads_connected(&center, &adjacent[0]).unwrap());
                }
            }
        }
    }

    #[test]
    fn local_autotiling_connects_street_tiles_and_updates_after_removal() {
        let mut world = road_world();
        world
            .build_roads(&[(0, 0, 0), (0, 1, 0), (0, 2, 0)])
            .unwrap();
        let middle = world.road_pieces_at(0, 1).unwrap().pop().unwrap();
        assert_eq!(middle.id, "core:street/straight");
        world.remove_roads(&[(0, 0)]).unwrap();
        let middle = world.road_pieces_at(0, 1).unwrap().pop().unwrap();
        assert_eq!(middle.id, "core:street/dead_end");
        assert!(roads_connected(&middle, &world.road_pieces_at(0, 2).unwrap()[0]).unwrap());
    }

    #[test]
    fn occupancy_enforces_clearance_and_number_of_levels_atomically() {
        let mut world = road_world();
        let mut roads = Vec::new();
        for height in [0, 2, 4] {
            let mut road = placed("core:ramp/straight", 0, 0);
            road.base_height = height;
            roads.push(road);
        }
        assert!(world.place_road_pieces(&roads).is_err());
        assert!(world.modified_chunks().is_empty());
        world.place_road_pieces(&roads[..2]).unwrap();
        assert_eq!(world.road_pieces_at(0, 0).unwrap().len(), 2);
        let before = world.modified_chunks();
        assert!(world.place_road_pieces(&roads[2..]).is_err());
        assert_eq!(world.modified_chunks(), before);

        let mut other_world = road_world();
        other_world.place_road_pieces(&roads[1..]).unwrap();
        assert_eq!(other_world.road_pieces_at(0, 0).unwrap().len(), 2);
        other_world = road_world();
        let mut too_close = placed("core:ramp/straight", 0, 0);
        too_close.base_height = 1;
        assert!(other_world
            .place_road_pieces(&[roads[0].clone(), too_close])
            .is_err());
        assert!(other_world.modified_chunks().is_empty());

        let slope = placed("core:ramp/slope", 0, 0);
        let mut above = placed("core:ramp/straight", 0, 0);
        above.base_height = 2;
        assert!(other_world
            .place_road_pieces(&[slope.clone(), above.clone()])
            .is_err());
        above.base_height = 3;
        assert!(other_world.place_road_pieces(&[slope, above]).is_ok());
    }

    #[test]
    fn third_road_level_on_a_tile_fails_atomically() {
        let mut world = road_world();
        let lower = placed("core:ramp/straight", 16, -1);
        let mut upper = lower.clone();
        upper.base_height = 2;
        world.place_road_pieces(&[lower, upper]).unwrap();
        let before = world.modified_chunks();
        let mut third = placed("core:ramp/straight", 16, -1);
        third.base_height = 4;
        assert!(world.place_road_pieces(&[third]).is_err());
        assert_eq!(world.modified_chunks(), before);
    }

    #[test]
    fn removal_selects_levels_per_tile_and_removes_pieces_atomically() {
        let mut world = road_world();
        let mut upper = placed("core:regional/dead_end", 16, -1);
        upper.base_height = 2;
        let lower = placed("core:ramp/dead_end", 16, -1);
        world
            .place_road_pieces(&[upper.clone(), lower.clone()])
            .unwrap();
        let before = world.modified_chunks();
        assert!(world
            .remove_roads_selected(&[(16, -1), (64, 0)], false)
            .is_err());
        assert_eq!(world.modified_chunks(), before);

        assert_eq!(
            world.remove_roads(&[(16, -1), (15, 0)]).unwrap(),
            vec![(0, -1), (0, 0), (1, -1), (1, 0)]
        );
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![lower.clone()]);
        world.undo().unwrap();
        assert_eq!(
            world.road_pieces_at(16, -1).unwrap(),
            vec![lower.clone(), upper.clone()]
        );
        world.redo().unwrap();
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![lower.clone()]);
        world.undo().unwrap();

        world.remove_roads_selected(&[(16, -1)], true).unwrap();
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![upper.clone()]);
        world.remove_roads_selected(&[(15, 0)], true).unwrap();
        assert!(world.road_pieces_at(15, 0).unwrap().is_empty());
    }

    #[test]
    fn regional_highways_protect_gates_and_respect_the_world_lock() {
        let mut locked = road_world();
        let mut regional = placed("core:regional/dead_end", 0, 0);
        regional.flags |= crate::constants::world_format::ROAD_REGIONAL_FLAG as u8;
        regional.regional_id = 37;
        locked.place_road_pieces(&[regional.clone()]).unwrap();
        locked.set_regional_locked(true);
        let before = locked.modified_chunks();
        assert_eq!(
            locked.remove_roads(&[(0, 0)]),
            Err(WorldError::EditRejected(EditRejection::RegionalLocked))
        );
        assert_eq!(locked.modified_chunks(), before);

        let mut gate = road_world();
        regional.x = -64;
        gate.place_road_pieces(&[regional]).unwrap();
        gate.set_regional_locked(true);
        let before = gate.modified_chunks();
        assert_eq!(
            gate.remove_roads(&[(-64, 0)]),
            Err(WorldError::EditRejected(EditRejection::RegionalGate))
        );
        assert_eq!(gate.modified_chunks(), before);

        let mut unlocked = road_world();
        let mut regional = placed("core:regional/dead_end", 0, 0);
        regional.flags |= crate::constants::world_format::ROAD_REGIONAL_FLAG as u8;
        regional.regional_id = 37;
        unlocked.place_road_pieces(&[regional]).unwrap();
        assert!(!unlocked.remove_roads(&[(0, 0)]).unwrap().is_empty());
    }

    #[test]
    fn oneway_selection_preserves_other_levels_and_supports_undo_redo() {
        let mut world = road_world();
        let mut roads = Vec::new();
        for x in [0, 1] {
            for height in [0, 2] {
                let mut road = placed("core:street_oneway/straight", x, 0);
                road.base_height = height;
                road.flags = 0b1000_0010;
                roads.push(road);
            }
        }
        world.place_road_pieces(&roads).unwrap();
        world
            .set_road_oneway_at_tiles(&[(0, 0), (1, 0)], true)
            .unwrap();
        for x in [0, 1] {
            let mut pieces = world.road_pieces_at(x, 0).unwrap();
            pieces.sort_by_key(|road| road.base_height);
            assert_eq!(pieces[0].flags, 0b1000_0010);
            assert_eq!(pieces[1].flags, 0b1000_0010 | ONEWAY_REVERSE);
        }
        world.undo().unwrap();
        assert!(world
            .road_pieces_at(0, 0)
            .unwrap()
            .iter()
            .all(|road| road.flags == 0b1000_0010));
        world.redo().unwrap();
        world
            .set_road_oneway_selected(&[(0, 0)], true, true)
            .unwrap();
        let mut pieces = world.road_pieces_at(0, 0).unwrap();
        pieces.sort_by_key(|road| road.base_height);
        assert_eq!(pieces[0].flags, 0b1000_0010 | ONEWAY_REVERSE);
        assert_eq!(pieces[1].flags, 0b1000_0010 | ONEWAY_REVERSE);
        world.remove_roads_selected(&[(0, 0)], false).unwrap();
        world
            .set_road_oneway_selected(&[(0, 0)], false, true)
            .unwrap();
        assert_eq!(world.road_pieces_at(0, 0).unwrap()[0].flags, 0b1000_0010);
    }

    #[test]
    fn highway_can_intersect_another_piece_at_the_same_level() {
        let mut world = road_world();
        world
            .preview_road(&[(0, -2), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(0, -2), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let crossing = world
            .preview_road(&[(-2, 0), (2, 0)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(crossing.status, "yellow");
        assert_eq!(crossing.reasons[0].code, "highway_at_grade");
    }

    #[test]
    fn oneway_command_reverses_oneway_profiles_and_preserves_unknown_metadata() {
        let mut world = road_world();
        let mut one_way = placed("core:street_oneway/straight", 0, 0);
        one_way.base_height = 2;
        world.place_road_pieces(&[one_way]).unwrap();
        world.set_road_oneway_at_tiles(&[(0, 0)], true).unwrap();
        assert_ne!(
            world.road_pieces_at(0, 0).unwrap()[0].flags & ONEWAY_REVERSE,
            0
        );

        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:street/straight".into()],
            pieces: vec![RoadPieceInstance {
                id_index: 0,
                x: 4,
                z: 4,
                rot_mirror: 0b1000_0000,
                base_height: 0,
                flags: 0b1000_0010,
                regional_id: 37,
                overrides_index: 0,
            }],
            overrides: vec!["{\"future\":true}".into()],
        })
        .unwrap();
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        world.build_roads(&[(4, 5, 0), (5, 4, 0)]).unwrap();
        let road = &world.road_pieces_at(4, 4).unwrap()[0];
        assert_eq!(road.flags, 0b1000_0010);
        assert_eq!(road.rot_mirror & 0b1000_0000, 0b1000_0000);
        assert_eq!(road.regional_id, 37);
        assert_eq!(road.overrides_index, 0);
        let stored = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert_eq!(
            decode_roads_section(&stored.roads).unwrap().overrides,
            vec!["{\"future\":true}"]
        );
    }

    #[test]
    fn intersection_on_slope_and_unknown_footprints_fail_without_edits() {
        let mut world = road_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.heights[0] = 1;
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let before = world.modified_chunks();
        assert!(world
            .place_road_pieces(&[placed("core:street/x", 0, 0)])
            .is_err());
        assert_eq!(world.modified_chunks(), before);

        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["mod:unknown".into()],
            pieces: vec![RoadPieceInstance {
                id_index: 0,
                x: 1,
                z: 0,
                rot_mirror: 0,
                base_height: 0,
                flags: 0,
                regional_id: 0,
                overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
            }],
            overrides: Vec::new(),
        })
        .unwrap();
        let before = world.modified_chunks();
        assert!(matches!(
            world.put(0, 0, encode_chunk(&chunk).unwrap()),
            Err(WorldError::InvalidChunk(_))
        ));
        assert_eq!(world.modified_chunks(), before);
    }

    #[test]
    fn unverified_source_cannot_assume_a_distant_unknown_footprint_is_free() {
        struct Unverified {
            flat: FlatSource,
            unknown: Vec<u8>,
        }
        impl ChunkSource for Unverified {
            fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
                if (cx, cz) == (0, 0) {
                    Ok(self.unknown.clone())
                } else {
                    self.flat.load(cx, cz)
                }
            }
        }
        let flat = FlatSource::new().unwrap();
        let mut unknown = decode_chunk(&flat.load(0, 0).unwrap()).unwrap();
        unknown.roads = encode_roads_section(&RoadSection {
            ids: vec!["mod:unknown".into()],
            pieces: vec![RoadPieceInstance {
                id_index: 0,
                x: 0,
                z: 0,
                rot_mirror: 0,
                base_height: 0,
                flags: 0,
                regional_id: 0,
                overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
            }],
            overrides: Vec::new(),
        })
        .unwrap();
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: -64,
                min_z: -64,
                max_x: 63,
                max_z: 63,
            },
            Unverified {
                flat,
                unknown: encode_chunk(&unknown).unwrap(),
            },
        )
        .unwrap();
        assert!(world.build_roads(&[(50, 50, 0)]).is_err());
        assert!(world.road_pieces_at(50, 50).is_err());
        assert!(world.modified_chunks().is_empty());
    }

    #[test]
    fn source_failure_rejects_multichunk_edit_without_partial_changes() {
        struct MissingChunk(FlatSource);
        impl ChunkSource for MissingChunk {
            fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
                if (cx, cz) == (1, 0) {
                    return Err(WorldError::Source("missing chunk".into()));
                }
                self.0.load(cx, cz)
            }

            fn roads_use_builtin_catalog(&self) -> bool {
                true
            }
        }
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: -32,
                min_z: -32,
                max_x: 31,
                max_z: 31,
            },
            MissingChunk(FlatSource::new().unwrap()),
        )
        .unwrap();
        assert!(matches!(
            world.build_roads(&[(0, 0, 0), (16, 0, 0)]),
            Err(WorldError::Source(_))
        ));
        assert!(world.modified_chunks().is_empty());
        assert!(world.undo().unwrap().is_empty());
    }

    #[test]
    fn autotiles_5x5_neighbors_and_crosses_chunk_border() {
        let mut world = road_world();
        let builds: Vec<(i32, i32, i16)> = (0..5)
            .flat_map(|z| (0..5).map(move |x| (x, z, 0)))
            .collect();
        world.build_roads(&builds).unwrap();
        let left = road_ids(&mut world, 0, 0);
        assert_eq!(left.len(), 25);
        assert!(left.iter().all(|(_, _, _, id)| id.contains("core:street/")));

        let mut border_world = road_world();
        border_world.build_roads(&[(15, 0, 0), (16, 0, 0)]).unwrap();
        assert_eq!(road_ids(&mut border_world, 0, 0).len(), 1);
        assert_eq!(road_ids(&mut border_world, 1, 0).len(), 1);
        border_world.remove_roads(&[(15, 0)]).unwrap();
        assert!(road_ids(&mut border_world, 0, 0).is_empty());
        assert_eq!(road_ids(&mut border_world, 1, 0).len(), 1);
    }

    #[test]
    fn autotiles_5x5_grids_for_every_profile() {
        for profile in crate::road_profiles::ROAD_PROFILES
            .iter()
            .filter(|profile| profile.id != "highway")
        {
            let mut world = road_world();
            let roads = (0..5)
                .flat_map(|z| {
                    (0..5).map(move |x| placed(&format!("core:{}/straight", profile.id), x, z))
                })
                .collect::<Vec<_>>();
            world.place_road_pieces(&roads).unwrap();

            let roads = road_ids(&mut world, 0, 0);
            assert_eq!(roads.len(), 25, "{}", profile.id);
            assert_eq!(
                roads.iter().filter(|road| road.3.ends_with("/x")).count(),
                9,
                "{}",
                profile.id
            );
            assert_eq!(
                roads.iter().filter(|road| road.3.ends_with("/t")).count(),
                12,
                "{}",
                profile.id
            );
            assert_eq!(
                roads
                    .iter()
                    .filter(|road| road.3.ends_with("/turn_90"))
                    .count(),
                4,
                "{}",
                profile.id
            );
        }

        let mut world = road_world();
        let highways = [0, 2, 4]
            .into_iter()
            .flat_map(|z| (0..5).map(move |x| placed("core:highway/straight", x, z)))
            .collect::<Vec<_>>();
        world.place_road_pieces(&highways).unwrap();
        let highways = road_ids(&mut world, 0, 0);
        assert_eq!(highways.len(), 15);
        assert!(highways
            .iter()
            .all(|road| road.3 == "core:highway/straight"));
        assert_eq!(
            tile_piece_for_neighbors("highway", [true, true, true, false])
                .unwrap()
                .0,
            "core:highway/t"
        );
        assert_eq!(
            tile_piece_for_neighbors("highway", [true, true, true, true])
                .unwrap()
                .0,
            "core:highway/x"
        );
    }

    #[test]
    fn road_build_remove_and_undo_redo_are_deterministic() {
        let mut world = road_world();
        let mut encoded_steps = Vec::new();
        for x in 0..20 {
            world.build_roads(&[(x, 0, 0)]).unwrap();
            let chunk = world.get(0, 0).unwrap().to_vec();
            encoded_steps.push(chunk);
        }
        for _ in 0..20 {
            world.undo().unwrap();
        }
        assert!(
            decode_roads_section(&decode_chunk(world.get(0, 0).unwrap()).unwrap().roads)
                .unwrap()
                .pieces
                .is_empty()
        );
        for _ in 0..20 {
            world.redo().unwrap();
        }
        assert_eq!(world.get(0, 0).unwrap().to_vec(), encoded_steps[19]);
    }

    #[test]
    fn oneway_autotiling_preserves_unknown_flags() {
        let mut world = road_world();
        world
            .place_road_pieces(
                &[(0, 0), (0, 1)]
                    .into_iter()
                    .map(|(x, z)| {
                        let mut road = placed("core:street_oneway/straight", x, z);
                        road.flags = 0b1000_0000;
                        road
                    })
                    .collect::<Vec<_>>(),
            )
            .unwrap();
        world.set_road_oneway(&[(0, 0)], 0, true).unwrap();
        world.remove_roads(&[(0, 1)]).unwrap();
        let road = world.road_pieces_at(0, 0).unwrap().pop().unwrap();
        assert_eq!(road.id, "core:street_oneway/dead_end");
        assert_ne!(road.flags & 0b1000_0000, 0);
    }

    #[test]
    fn autotiling_handles_extreme_tile_coordinates() {
        let mut world = ChunkWorld::new(
            WorldBounds {
                min_x: i32::MAX - 2,
                min_z: 0,
                max_x: i32::MAX,
                max_z: 2,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap();
        world.build_roads(&[(i32::MAX, 1, 0)]).unwrap();
    }

    #[test]
    fn occupied_tile_rejects_build_without_partial_changes() {
        let mut world = road_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:ramp/straight".to_owned()],
            pieces: vec![RoadPieceInstance {
                id_index: 0,
                x: 0,
                z: 0,
                rot_mirror: 0,
                base_height: 0,
                flags: 0,
                regional_id: 0,
                overrides_index: 0xffff,
            }],
            overrides: Vec::new(),
        })
        .unwrap();
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let before = world.get(0, 0).unwrap().to_vec();
        assert!(world.build_roads(&[(1, 0, 0), (0, 0, 0)]).is_err());
        assert_eq!(world.get(0, 0).unwrap(), before);
    }

    #[test]
    fn sparse_edits_load_only_nearby_chunks() {
        let mut world = road_world();
        let tiles = [(-56, -56), (56, 56)];
        world
            .place_road_pieces(&[
                placed("core:street_oneway/straight", -56, -56),
                placed("core:street_oneway/straight", 56, 56),
            ])
            .unwrap();
        assert_eq!(world.resident.len(), 2);
        world.release(-4, -4);
        world.release(3, 3);

        world.set_road_oneway(&tiles, 0, true).unwrap();
        assert_eq!(world.resident.len(), 2);
        world.release(-4, -4);
        world.release(3, 3);

        world.remove_roads(&tiles).unwrap();
        assert_eq!(world.resident.len(), 2);
        assert!(road_ids(&mut world, -4, -4).is_empty());
        assert!(road_ids(&mut world, 3, 3).is_empty());
    }

    #[test]
    fn removal_reads_neighbors_of_affected_tiles_across_chunk_boundary() {
        let mut world = road_world();
        world
            .build_roads(&[(15, 0, 0), (16, 0, 0), (17, 0, 0)])
            .unwrap();
        world.remove_roads(&[(15, 0)]).unwrap();
        let pieces = road_ids(&mut world, 1, 0);
        assert_eq!(
            pieces.iter().find(|piece| piece.0 == 16).unwrap().3,
            "core:street/dead_end"
        );
    }
}
