use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;

use map_core::generator::Generator;
use world_format::{decode_chunk, encode_chunk, EdgeOverride, EdgeSide, EdgeWallType, CHUNK_SIDE};

use crate::terrain::TerrainChunk;
use crate::terrain_edit::ChunkEdit;
use crate::water::prepare_changes;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WorldBounds {
    pub min_x: i32,
    pub min_z: i32,
    pub max_x: i32,
    pub max_z: i32,
}

impl WorldBounds {
    pub fn with_fog_ring(self) -> Result<Self, WorldError> {
        let ring_tiles = i64::from(
            crate::constants::map_generator::FOG_RING_CHUNKS
                * crate::constants::grid::TILES_PER_CHUNK_EDGE,
        );
        Ok(Self {
            min_x: i32::try_from(i64::from(self.min_x) - ring_tiles)
                .map_err(|_| WorldError::InvalidBounds)?,
            min_z: i32::try_from(i64::from(self.min_z) - ring_tiles)
                .map_err(|_| WorldError::InvalidBounds)?,
            max_x: i32::try_from(i64::from(self.max_x) + ring_tiles)
                .map_err(|_| WorldError::InvalidBounds)?,
            max_z: i32::try_from(i64::from(self.max_z) + ring_tiles)
                .map_err(|_| WorldError::InvalidBounds)?,
        })
    }

    pub fn contains_tile(self, x: i32, z: i32) -> bool {
        x >= self.min_x && x <= self.max_x && z >= self.min_z && z <= self.max_z
    }

    pub fn contains_chunk(self, cx: i32, cz: i32) -> bool {
        let side = CHUNK_SIDE as i64;
        let x = i64::from(cx) * side;
        let z = i64::from(cz) * side;
        x <= i64::from(self.max_x)
            && x + side > i64::from(self.min_x)
            && z <= i64::from(self.max_z)
            && z + side > i64::from(self.min_z)
    }
}

pub fn canonical_edge_address(
    bounds: WorldBounds,
    x: i32,
    z: i32,
    side: EdgeSide,
) -> Option<(i32, i32, EdgeSide)> {
    if !bounds.contains_tile(x, z) {
        return None;
    }
    let neighbor = match side {
        EdgeSide::North => z.checked_add(1).map(|nz| (x, nz)),
        EdgeSide::East => x.checked_add(1).map(|nx| (nx, z)),
        EdgeSide::South => z.checked_sub(1).map(|nz| (x, nz)),
        EdgeSide::West => x.checked_sub(1).map(|nx| (nx, z)),
    };
    match (
        side,
        neighbor.filter(|&(nx, nz)| bounds.contains_tile(nx, nz)),
    ) {
        (EdgeSide::South, Some((nx, nz))) => Some((nx, nz, EdgeSide::North)),
        (EdgeSide::West, Some((nx, nz))) => Some((nx, nz, EdgeSide::East)),
        _ => Some((x, z, side)),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BuildingErrorCode {
    OutsideWorld,
    FootprintOccupied,
    RoadOnFootprint,
    WaterOnFootprint,
    TerraceNotSupported,
    ChunkNotLoaded,
    UnsupportedVersion,
}

impl BuildingErrorCode {
    pub fn code(self) -> &'static str {
        match self {
            Self::OutsideWorld => "outside_world",
            Self::FootprintOccupied => "footprint_occupied",
            Self::RoadOnFootprint => "road_on_footprint",
            Self::WaterOnFootprint => "water_on_footprint",
            Self::TerraceNotSupported => "terrace_not_supported",
            Self::ChunkNotLoaded => "chunk_not_loaded",
            Self::UnsupportedVersion => "unsupported_buildings_version",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EditRejection {
    InvalidBuilding,
    TooManyBuildings,
    TooManyBuildingTypes,
    TooManyRoadTypes,
    TerrainHeightOutOfRange,
    RoadHeightOutOfRange,
    EdgeWithoutWall,
    TemplateRequiresFlat,
    TemplateOnWater,
    RoadLevelsFull,
    RoadTriangleOccupied,
    RoadNoClearance,
    IntersectionHeight,
    IntersectionRequiresFlat,
    NotIntersection,
    DebugAreaTooLarge,
    DemolishAreaTooLarge,
    DemolishLastConnection,
    UnsupportedPropsVersion,
    InvalidMarker,
    TooManyMarkers,
    RegionalLocked,
    RegionalGate,
}

impl EditRejection {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidBuilding => "invalid_building",
            Self::TooManyBuildings => "too_many_buildings",
            Self::TooManyBuildingTypes => "too_many_building_types",
            Self::TooManyRoadTypes => "too_many_road_types",
            Self::TerrainHeightOutOfRange => "terrain_height_out_of_range",
            Self::RoadHeightOutOfRange => "road_height_out_of_range",
            Self::EdgeWithoutWall => "edge_without_wall",
            Self::TemplateRequiresFlat => "template_requires_flat",
            Self::TemplateOnWater => "template_on_water",
            Self::RoadLevelsFull | Self::RoadTriangleOccupied | Self::RoadNoClearance => {
                "footprint_occupied"
            }
            Self::IntersectionHeight => "height_mismatch",
            Self::IntersectionRequiresFlat => "intersection_requires_flat",
            Self::NotIntersection => "not_an_intersection",
            Self::DebugAreaTooLarge => "debug_area_too_large",
            Self::DemolishAreaTooLarge => "demolish_area_too_large",
            Self::DemolishLastConnection => "demolish_last_connection",
            Self::UnsupportedPropsVersion => "unsupported_props_version",
            Self::InvalidMarker => "invalid_marker",
            Self::TooManyMarkers => "too_many_markers",
            Self::RegionalLocked => "regional_locked",
            Self::RegionalGate => "demolish_regional_gate",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::InvalidBuilding => "invalid building instance",
            Self::TooManyBuildings => "too many buildings in chunk",
            Self::TooManyBuildingTypes => "too many building ids",
            Self::TooManyRoadTypes => "too many road ids",
            Self::TerrainHeightOutOfRange => "terrain height is out of range",
            Self::RoadHeightOutOfRange => "road height is out of range",
            Self::EdgeWithoutWall => "cannot override an edge without a wall",
            Self::TemplateRequiresFlat => "road template requires flat terrain",
            Self::TemplateOnWater => "road template cannot be placed on water",
            Self::RoadLevelsFull => "too many road levels on a tile",
            Self::RoadTriangleOccupied => "road triangle is already occupied",
            Self::RoadNoClearance => "road tile is occupied or lacks vertical clearance",
            Self::IntersectionHeight => "intersection connectors must be at one height",
            Self::IntersectionRequiresFlat => "intersection requires flat terrain",
            Self::NotIntersection => "tile is not part of an intersection",
            Self::DebugAreaTooLarge => "lane graph area must fit in one simulation region",
            Self::DemolishAreaTooLarge => "demolition area exceeds the maximum size",
            Self::DemolishLastConnection => "demolition would remove the last external connection",
            Self::UnsupportedPropsVersion => "cannot edit unknown prop data",
            Self::InvalidMarker => "invalid trip marker",
            Self::TooManyMarkers => "too many trip markers",
            Self::RegionalLocked => "regional highway is locked",
            Self::RegionalGate => "regional highway gate cannot be removed",
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum WorldError {
    InvalidBounds,
    OutsideWorld(i32, i32),
    Source(String),
    InvalidChunk(String),
    InvalidEdit(String),
    Building(BuildingErrorCode),
    EditRejected(EditRejection),
    RoadRejected(crate::roads::RoadPreviewReason),
}

pub type RejectionDetails<'a> = (&'static str, Option<&'a [(i32, i32)]>);

impl WorldError {
    pub fn rejection(&self) -> Option<RejectionDetails<'_>> {
        match self {
            Self::OutsideWorld(_, _) => Some(("outside_world", None)),
            Self::Building(code) => Some((code.code(), None)),
            Self::EditRejected(reason) => Some((reason.code(), None)),
            Self::RoadRejected(reason) => Some((reason.code, Some(&reason.tiles))),
            _ => None,
        }
    }
}

impl fmt::Display for WorldError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBounds => write!(f, "invalid world bounds"),
            Self::OutsideWorld(cx, cz) => write!(f, "chunk ({cx}, {cz}) is outside the world"),
            Self::Source(message) => write!(f, "chunk source failed: {message}"),
            Self::InvalidChunk(message) => write!(f, "invalid chunk: {message}"),
            Self::InvalidEdit(message) => write!(f, "invalid edit: {message}"),
            Self::Building(code) => write!(f, "{}", code.code()),
            Self::EditRejected(reason) => write!(f, "invalid edit: {}", reason.message()),
            Self::RoadRejected(reason) => write!(
                f,
                "invalid edit: road build rejected: {} at {:?}",
                reason.code, reason.tiles
            ),
        }
    }
}

pub trait ChunkSource {
    fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError>;

    /// Guarantees that unloaded chunks only reference the built-in road catalog.
    fn roads_use_builtin_catalog(&self) -> bool {
        false
    }
}

pub struct FlatSource {
    encoded: Vec<u8>,
}

impl FlatSource {
    pub fn new() -> Result<Self, WorldError> {
        Ok(Self {
            encoded: TerrainChunk::default()
                .encoded()
                .map_err(|error| WorldError::Source(error.to_string()))?,
        })
    }
}

impl ChunkSource for FlatSource {
    fn load(&self, _cx: i32, _cz: i32) -> Result<Vec<u8>, WorldError> {
        Ok(self.encoded.clone())
    }

    fn roads_use_builtin_catalog(&self) -> bool {
        true
    }
}

pub struct GeneratedSource {
    generator: Generator,
}

impl GeneratedSource {
    pub fn new(
        seed: u64,
        bounds: WorldBounds,
        preset: &str,
        sea_level_steps: i16,
    ) -> Result<Self, WorldError> {
        let map_bounds = world_format::MapBounds {
            min_x: bounds.min_x,
            min_z: bounds.min_z,
            max_x: bounds.max_x,
            max_z: bounds.max_z,
        };
        let generator = Generator::new(seed, map_bounds, preset, sea_level_steps)
            .map_err(|error| WorldError::Source(error.to_string()))?;
        Ok(Self { generator })
    }

    pub fn regional_highway_count(&self, playable_bounds: WorldBounds) -> u8 {
        self.generator
            .regional_highway_count_for_bounds(world_format::MapBounds {
                min_x: playable_bounds.min_x,
                min_z: playable_bounds.min_z,
                max_x: playable_bounds.max_x,
                max_z: playable_bounds.max_z,
            })
    }
}

impl ChunkSource for GeneratedSource {
    fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
        let chunk = self
            .generator
            .generate_chunk(cx, cz)
            .map_err(|error| WorldError::Source(error.to_string()))?;
        world_format::encode_chunk(&world_format::ChunkData::from(&chunk))
            .map_err(|error| WorldError::Source(error.to_string()))
    }

    fn roads_use_builtin_catalog(&self) -> bool {
        true
    }
}

pub struct ChunkWorld<S: ChunkSource> {
    bounds: WorldBounds,
    source: S,
    regional_locked: bool,
    pub(crate) regional_gate_roads: Option<Vec<crate::roads::PlacedRoad>>,
    pub(crate) resident: HashMap<(i32, i32), Vec<u8>>,
    pub(crate) modified: HashMap<(i32, i32), Vec<u8>>,
    pub(crate) lane_graph_cache: crate::roads::LaneGraphCache,
    pub(crate) markers: Vec<world_format::TripMarker>,
    undo: Vec<HistoryEdit>,
    redo: Vec<HistoryEdit>,
}

#[derive(Clone)]
pub(crate) struct MarkerEdit {
    pub(crate) index: usize,
    pub(crate) marker: world_format::TripMarker,
    pub(crate) added: bool,
}

#[derive(Clone)]
struct HistoryEdit {
    chunks: Vec<ChunkEdit>,
    markers: Vec<MarkerEdit>,
}

#[derive(Default)]
pub(crate) struct HistoryDelta {
    pub(crate) terrain: BTreeSet<(i32, i32)>,
    pub(crate) roads: BTreeSet<(i32, i32)>,
    pub(crate) buildings: BTreeSet<(i32, i32)>,
    pub(crate) props: BTreeSet<(i32, i32)>,
    pub(crate) markers: BTreeSet<(i32, i32)>,
}

impl HistoryDelta {
    fn chunks(self) -> Vec<(i32, i32)> {
        self.terrain
            .union(&self.roads)
            .copied()
            .chain(self.buildings)
            .chain(self.props)
            .chain(self.markers)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn new(bounds: WorldBounds, source: S) -> Result<Self, WorldError> {
        if bounds.min_x > bounds.max_x || bounds.min_z > bounds.max_z {
            return Err(WorldError::InvalidBounds);
        }
        Ok(Self {
            bounds,
            source,
            regional_locked: false,
            regional_gate_roads: None,
            resident: HashMap::new(),
            modified: HashMap::new(),
            lane_graph_cache: crate::roads::LaneGraphCache::default(),
            markers: Vec::new(),
            undo: Vec::new(),
            redo: Vec::new(),
        })
    }

    pub fn is_resident(&self, cx: i32, cz: i32) -> bool {
        self.resident.contains_key(&(cx, cz))
    }

    pub(crate) fn push_history(&mut self, edits: Vec<ChunkEdit>) {
        self.push_combined_history(edits, Vec::new());
    }

    pub(crate) fn push_combined_history(
        &mut self,
        chunks: Vec<ChunkEdit>,
        markers: Vec<MarkerEdit>,
    ) {
        self.undo.push(HistoryEdit { chunks, markers });
        self.redo.clear();
    }

    pub(crate) fn apply_atomic_edit<T>(
        &mut self,
        operation: impl FnOnce(&mut Self) -> Result<T, WorldError>,
    ) -> Result<T, WorldError> {
        let undo_len = self.undo.len();
        let snapshot = (
            self.resident.clone(),
            self.modified.clone(),
            self.markers.clone(),
            self.undo.clone(),
            self.redo.clone(),
        );
        match operation(self) {
            Ok(result) => {
                let new_history = self.undo.split_off(undo_len);
                let mut chunks = BTreeMap::<(i32, i32), ChunkEdit>::new();
                let mut markers = Vec::new();
                for step in new_history {
                    for edit in step.chunks {
                        chunks
                            .entry((edit.cx, edit.cz))
                            .and_modify(|previous| previous.after = edit.after.clone())
                            .or_insert(edit);
                    }
                    markers.extend(step.markers);
                }
                let chunks = chunks
                    .into_values()
                    .filter(|edit| edit.before != edit.after)
                    .collect::<Vec<_>>();
                if !chunks.is_empty() || !markers.is_empty() {
                    self.push_combined_history(chunks, markers);
                }
                Ok(result)
            }
            Err(error) => {
                self.resident = snapshot.0;
                self.modified = snapshot.1;
                self.markers = snapshot.2;
                self.undo = snapshot.3;
                self.redo = snapshot.4;
                self.lane_graph_cache = crate::roads::LaneGraphCache::default();
                self.regional_gate_roads = None;
                Err(error)
            }
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// Reverts the latest edit; returns the chunks it changed (empty if none).
    pub fn undo(&mut self) -> Result<Vec<(i32, i32)>, WorldError> {
        self.undo_detailed().map(HistoryDelta::chunks)
    }

    pub fn redo(&mut self) -> Result<Vec<(i32, i32)>, WorldError> {
        self.redo_detailed().map(HistoryDelta::chunks)
    }

    pub(crate) fn undo_detailed(&mut self) -> Result<HistoryDelta, WorldError> {
        self.step_history(true)
    }

    pub(crate) fn redo_detailed(&mut self) -> Result<HistoryDelta, WorldError> {
        self.step_history(false)
    }

    fn step_history(&mut self, undo: bool) -> Result<HistoryDelta, WorldError> {
        let edits = if undo {
            self.undo.last()
        } else {
            self.redo.last()
        };
        let Some(edit) = edits.cloned() else {
            return Ok(HistoryDelta::default());
        };
        let edits = &edit.chunks;
        if self.regional_locked {
            crate::roads::validate_regional_history(self, edits, undo)?;
        }
        let mut changed = HistoryDelta {
            terrain: prepare_changes(self, edits, !undo)?.into_iter().collect(),
            roads: BTreeSet::new(),
            buildings: BTreeSet::new(),
            props: BTreeSet::new(),
            markers: BTreeSet::new(),
        };
        for edit in edits {
            let before = decode_chunk(&edit.before)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let after = decode_chunk(&edit.after)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            if before.vegetation_suppression != after.vegetation_suppression {
                changed.terrain.insert((edit.cx, edit.cz));
            }
            if before.edge_overrides != after.edge_overrides {
                changed.terrain.insert((edit.cx, edit.cz));
            }
            if before.manual_props != after.manual_props {
                changed.props.insert((edit.cx, edit.cz));
            }
            changed.roads.extend(crate::roads::changed_road_chunks(
                self.bounds,
                edit.cx,
                edit.cz,
                &before,
                &after,
            )?);
            changed
                .buildings
                .extend(crate::buildings::changed_building_chunks(
                    self.bounds,
                    edit.cx,
                    edit.cz,
                    &before,
                    &after,
                )?);
        }
        for edit in edits {
            let data = if undo { &edit.before } else { &edit.after };
            let was_resident = self.is_resident(edit.cx, edit.cz);
            self.put(edit.cx, edit.cz, data.clone())?;
            if !was_resident {
                self.release(edit.cx, edit.cz);
            }
        }
        let marker_edits: Box<dyn Iterator<Item = &MarkerEdit>> = if undo {
            Box::new(edit.markers.iter().rev())
        } else {
            Box::new(edit.markers.iter())
        };
        for marker in marker_edits {
            if marker.added != undo {
                self.markers.insert(marker.index, marker.marker.clone());
            } else {
                self.markers.remove(marker.index);
            }
            changed.markers.insert((
                marker.marker.x.div_euclid(CHUNK_SIDE as i32),
                marker.marker.z.div_euclid(CHUNK_SIDE as i32),
            ));
        }
        if undo {
            self.undo.pop();
            self.redo.push(edit);
        } else {
            self.redo.pop();
            self.undo.push(edit);
        }
        Ok(changed)
    }

    pub fn bounds(&self) -> WorldBounds {
        self.bounds
    }

    fn invalidate_regional_gate_roads(&mut self, cx: i32, cz: i32) {
        let min_cx = self.bounds.min_x.div_euclid(CHUNK_SIDE as i32);
        let max_cx = self.bounds.max_x.div_euclid(CHUNK_SIDE as i32);
        let min_cz = self.bounds.min_z.div_euclid(CHUNK_SIDE as i32);
        let max_cz = self.bounds.max_z.div_euclid(CHUNK_SIDE as i32);
        if cx == min_cx || cx == max_cx || cz == min_cz || cz == max_cz {
            self.regional_gate_roads = None;
        }
    }

    pub fn regional_locked(&self) -> bool {
        self.regional_locked
    }

    pub fn set_regional_locked(&mut self, locked: bool) {
        self.regional_locked = locked;
    }

    pub(crate) fn clear_history(&mut self) {
        self.undo.clear();
        self.redo.clear();
    }

    pub(crate) fn require_road_catalog(&self) -> Result<(), WorldError> {
        if self.source.roads_use_builtin_catalog() {
            Ok(())
        } else {
            Err(WorldError::InvalidEdit(
                "chunk source cannot guarantee a complete road catalog".into(),
            ))
        }
    }

    pub fn get(&mut self, cx: i32, cz: i32) -> Result<&[u8], WorldError> {
        if !self.bounds.contains_chunk(cx, cz) {
            return Err(WorldError::OutsideWorld(cx, cz));
        }
        let key = (cx, cz);
        if let std::collections::hash_map::Entry::Vacant(entry) = self.resident.entry(key) {
            let encoded = match self.modified.get(&key) {
                Some(data) => data.clone(),
                None => self.source.load(cx, cz)?,
            };
            let mut data = decode_chunk(&encoded)
                .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
            let old_roads = data.roads.clone();
            let warnings = crate::roads::migrate_loaded_roads(&mut data)?;
            crate::roads::log_road_migration_warnings(&warnings);
            let migrated = if data.roads == old_roads {
                encoded
            } else {
                let encoded = encode_chunk(&data)
                    .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
                self.modified.insert(key, encoded.clone());
                encoded
            };
            entry.insert(migrated);
        }
        Ok(&self.resident[&key])
    }

    pub fn put(&mut self, cx: i32, cz: i32, encoded: Vec<u8>) -> Result<(), WorldError> {
        if !self.bounds.contains_chunk(cx, cz) {
            return Err(WorldError::OutsideWorld(cx, cz));
        }
        let mut data =
            decode_chunk(&encoded).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let old_roads = data.roads.clone();
        let warnings = crate::roads::migrate_loaded_roads(&mut data)?;
        crate::roads::log_road_migration_warnings(&warnings);
        let encoded = if data.roads == old_roads {
            encoded
        } else {
            encode_chunk(&data).map_err(|e| WorldError::InvalidChunk(e.to_string()))?
        };
        TerrainChunk::from_chunk_data(data)
            .map_err(|e| WorldError::InvalidChunk(format!("{e:?}")))?;
        self.lane_graph_cache.invalidate_chunk(cx, cz);
        self.invalidate_regional_gate_roads(cx, cz);
        self.modified.insert((cx, cz), encoded.clone());
        self.resident.insert((cx, cz), encoded);
        Ok(())
    }

    pub fn put_generated_if_changed(
        &mut self,
        cx: i32,
        cz: i32,
        encoded: Vec<u8>,
    ) -> Result<(), WorldError> {
        if !self.bounds.contains_chunk(cx, cz) {
            return Err(WorldError::OutsideWorld(cx, cz));
        }
        let mut data =
            decode_chunk(&encoded).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let old_roads = data.roads.clone();
        let warnings = crate::roads::migrate_loaded_roads(&mut data)?;
        crate::roads::log_road_migration_warnings(&warnings);
        let encoded = if data.roads == old_roads {
            encoded
        } else {
            encode_chunk(&data).map_err(|e| WorldError::InvalidChunk(e.to_string()))?
        };
        TerrainChunk::from_chunk_data(data)
            .map_err(|e| WorldError::InvalidChunk(format!("{e:?}")))?;
        if self.source.load(cx, cz)? == encoded {
            self.modified.remove(&(cx, cz));
        } else {
            self.modified.insert((cx, cz), encoded.clone());
        }
        self.lane_graph_cache.invalidate_chunk(cx, cz);
        self.invalidate_regional_gate_roads(cx, cz);
        self.resident.insert((cx, cz), encoded);
        Ok(())
    }

    pub fn modified_chunks(&self) -> Vec<(i32, i32, Vec<u8>)> {
        let mut chunks: Vec<_> = self
            .modified
            .iter()
            .map(|((cx, cz), data)| (*cx, *cz, data.clone()))
            .collect();
        chunks.sort_by_key(|(cx, cz, _)| (*cx, *cz));
        chunks
    }

    pub fn set_edge_override(
        &mut self,
        x: i32,
        z: i32,
        side: EdgeSide,
        wall_type: Option<EdgeWallType>,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let Some((x, z, side)) = canonical_edge_address(self.bounds, x, z, side) else {
            return Err(WorldError::OutsideWorld(x, z));
        };
        let cx = x.div_euclid(CHUNK_SIDE as i32);
        let cz = z.div_euclid(CHUNK_SIDE as i32);
        let was_resident = self.is_resident(cx, cz);
        let before = self.get(cx, cz)?.to_vec();
        let mut data =
            decode_chunk(&before).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        let tile_index = (z.rem_euclid(CHUNK_SIDE as i32) * CHUNK_SIDE as i32
            + x.rem_euclid(CHUNK_SIDE as i32)) as u16;
        let bit_width = crate::constants::terrain::EDGE_BITS_PER_SIDE as usize;
        let side_mask = (1u8 << bit_width) - 1;
        let edge_flag =
            (data.edges[usize::from(tile_index)] >> (side as usize * bit_width)) & side_mask;
        if edge_flag == 0 {
            if !was_resident {
                self.release(cx, cz);
            }
            return Err(WorldError::EditRejected(EditRejection::EdgeWithoutWall));
        }

        let existing = data
            .edge_overrides
            .iter()
            .position(|entry| entry.tile_index == tile_index && entry.side == side);
        match (existing, wall_type) {
            (Some(index), Some(wall_type)) if data.edge_overrides[index].wall_type == wall_type => {
                if !was_resident {
                    self.release(cx, cz);
                }
                return Ok(Vec::new());
            }
            (Some(index), Some(wall_type)) => data.edge_overrides[index].wall_type = wall_type,
            (Some(index), None) => {
                data.edge_overrides.remove(index);
            }
            (None, Some(wall_type)) => data.edge_overrides.push(EdgeOverride {
                tile_index,
                side,
                wall_type,
            }),
            (None, None) => {
                if !was_resident {
                    self.release(cx, cz);
                }
                return Ok(Vec::new());
            }
        }
        let after =
            encode_chunk(&data).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        self.put(cx, cz, after.clone())?;
        if !was_resident {
            self.release(cx, cz);
        }
        self.push_history(vec![crate::terrain_edit::ChunkEdit {
            cx,
            cz,
            before,
            after,
        }]);
        Ok(vec![(cx, cz)])
    }

    /// Выгрузка не меняет данных чанка, поэтому кэш графа полос (ограниченный
    /// `LANE_GRAPH_CACHE_ENTRIES`) не сбрасывается; его сбрасывают только правки.
    pub fn release(&mut self, cx: i32, cz: i32) {
        self.resident.remove(&(cx, cz));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_availability_follows_actual_edits_and_rejections() {
        let bounds = WorldBounds {
            min_x: 0,
            min_z: 0,
            max_x: 15,
            max_z: 15,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let original = world.get(0, 0).unwrap().to_vec();
        assert!(!world.can_undo() && !world.can_redo());
        let edge_error = world
            .set_edge_override(0, 0, EdgeSide::North, Some(EdgeWallType::Cliff))
            .unwrap_err();
        assert_eq!(
            edge_error,
            WorldError::EditRejected(EditRejection::EdgeWithoutWall)
        );
        assert_eq!(edge_error.rejection(), Some(("edge_without_wall", None)));
        assert_eq!(world.get(0, 0).unwrap(), original);
        assert!(!world.can_undo() && !world.can_redo());
        assert!(world.undo().unwrap().is_empty());
        assert!(world.redo().unwrap().is_empty());

        world.paint_water(&[(0, 0)], true).unwrap();
        let edited = world.get(0, 0).unwrap().to_vec();
        assert_ne!(original, edited);
        assert!(world.can_undo() && !world.can_redo());
        world.undo().unwrap();
        assert_eq!(world.get(0, 0).unwrap(), original);
        assert!(!world.can_undo() && world.can_redo());

        assert!(world.paint_water(&[(0, 0)], false).unwrap().is_empty());
        assert!(world.paint_water(&[(16, 0)], true).is_err());
        assert!(!world.can_undo() && world.can_redo());
        world.redo().unwrap();
        assert_eq!(world.get(0, 0).unwrap(), edited);
        assert!(world.can_undo() && !world.can_redo());

        world.undo().unwrap();
        world.paint_water(&[(1, 0)], true).unwrap();
        assert!(world.can_undo() && !world.can_redo());
    }

    #[test]
    fn canonical_edge_addresses_are_shared_across_chunk_seams() {
        let bounds = WorldBounds {
            min_x: 0,
            min_z: 0,
            max_x: 31,
            max_z: 31,
        };
        assert_eq!(
            canonical_edge_address(bounds, 15, 4, EdgeSide::East),
            canonical_edge_address(bounds, 16, 4, EdgeSide::West)
        );
        assert_eq!(
            canonical_edge_address(bounds, 5, 15, EdgeSide::North),
            canonical_edge_address(bounds, 5, 16, EdgeSide::South)
        );
        assert_eq!(
            canonical_edge_address(bounds, 0, 4, EdgeSide::West),
            Some((0, 4, EdgeSide::West))
        );
        assert_eq!(
            canonical_edge_address(bounds, 31, 4, EdgeSide::East),
            Some((31, 4, EdgeSide::East))
        );
        assert_eq!(canonical_edge_address(bounds, 32, 4, EdgeSide::West), None);
    }

    #[test]
    fn bounds_and_chunk_access_are_lazy_and_preserve_changes() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        assert!(bounds.contains_tile(-64, 63));
        assert!(!bounds.contains_tile(-65, 63));
        assert!(world.resident.is_empty());
        let flat = world.get(-4, -4).unwrap().to_vec();
        assert!(matches!(
            world.get(-5, -4),
            Err(WorldError::OutsideWorld(-5, -4))
        ));
        assert!(world.get(3, 3).is_ok());
        assert!(matches!(
            world.get(4, 3),
            Err(WorldError::OutsideWorld(4, 3))
        ));
        world.release(-4, -4);
        assert!(!world.resident.contains_key(&(-4, -4)));
        assert_eq!(world.get(-4, -4).unwrap(), flat);
        let mut data = decode_chunk(&flat).unwrap();
        data.heights[0] = 1;
        let modified = world_format::encode_chunk(&data).unwrap();
        world.put(-4, -4, modified.clone()).unwrap();
        world.release(-4, -4);
        assert_eq!(world.get(-4, -4).unwrap(), modified);
        assert_eq!(world.modified.len(), 1);
    }

    #[test]
    fn supports_partial_chunks_extreme_coordinates_and_source_errors() {
        struct Missing;
        impl ChunkSource for Missing {
            fn load(&self, _: i32, _: i32) -> Result<Vec<u8>, WorldError> {
                Err(WorldError::Source("missing imported chunk".into()))
            }
        }
        let bounds = WorldBounds {
            min_x: i32::MIN,
            min_z: -1,
            max_x: -1,
            max_z: 0,
        };
        let mut world = ChunkWorld::new(bounds, Missing).unwrap();
        assert!(bounds.contains_chunk(i32::MIN / CHUNK_SIDE as i32, -1));
        assert!(bounds.contains_chunk(-1, 0));
        assert!(!bounds.contains_chunk(0, 0));
        assert_eq!(
            world.get(-1, -1),
            Err(WorldError::Source("missing imported chunk".into()))
        );
        assert!(world.resident.is_empty());
        assert!(matches!(
            ChunkWorld::new(
                WorldBounds {
                    min_x: 1,
                    max_x: 0,
                    ..bounds
                },
                Missing
            ),
            Err(WorldError::InvalidBounds)
        ));
    }
}
