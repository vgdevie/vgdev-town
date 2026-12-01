use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use world_format::{
    decode_chunk, decode_roads_section, encode_chunk, encode_roads_section, ChunkData,
    RoadPieceInstance, RoadSection, CHUNK_SIDE,
};

use crate::road_catalog::{
    load_builtin_road_catalog, RoadConnector, RoadLaneType, RoadPiece, RoadSide, RoadTriangle,
};
use crate::terrain::TerrainChunk;
use crate::terrain_edit::ChunkEdit;
use crate::world::{ChunkSource, ChunkWorld, WorldError};

#[path = "road_planner.rs"]
mod planner;
pub use planner::{RoadHeightMode, RoadPreview, RoadPreviewReason};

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

struct CatalogIndex {
    variants: BTreeMap<String, Vec<RoadPiece>>,
    max_width: i64,
    max_depth: i64,
}

fn validate_supported_footprint(piece: &RoadPiece) -> Result<(), String> {
    if let Some(triangles) = &piece.footprint.triangles {
        let sides = [
            RoadTriangle::North,
            RoadTriangle::East,
            RoadTriangle::South,
            RoadTriangle::West,
        ];
        if triangles.len() != piece.footprint.mask.len() * sides.len()
            || piece
                .footprint
                .mask
                .iter()
                .any(|&[x, z]| sides.iter().any(|&side| !triangles.contains(&(x, z, side))))
        {
            return Err(format!(
                "partial triangle occupancy is not yet supported for {}",
                piece.id
            ));
        }
    }
    Ok(())
}

fn catalog() -> Result<&'static CatalogIndex, WorldError> {
    static CATALOG: OnceLock<Result<CatalogIndex, String>> = OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let source = load_builtin_road_catalog().map_err(|error| error.to_string())?;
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

fn definition<'a>(index: &'a CatalogIndex, road: &PlacedRoad) -> Result<&'a RoadPiece, WorldError> {
    let rotation = road.rot_mirror & ((1 << 3) - 1);
    index
        .variants
        .get(&road.id)
        .and_then(|variants| variants.get(usize::from(rotation)))
        .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road piece {}", road.id)))
}

pub(crate) fn validate_loaded_roads(chunk: &ChunkData) -> Result<(), WorldError> {
    if chunk.roads.is_empty() {
        return Ok(());
    }
    let section = decode_roads_section(&chunk.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    for piece in &section.pieces {
        let id = section
            .ids
            .get(usize::from(piece.id_index))
            .ok_or_else(|| WorldError::InvalidChunk("road piece has an invalid id index".into()))?;
        if !catalog()?.variants.contains_key(id) {
            return Err(WorldError::InvalidChunk(format!(
                "road piece {id} is not in the built-in catalog"
            )));
        }
    }
    Ok(())
}

fn footprint(index: &CatalogIndex, road: &PlacedRoad) -> Result<Vec<(i32, i32)>, WorldError> {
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

fn local2_id_for(neighbors: [bool; 4]) -> (&'static str, u8) {
    let count = neighbors.iter().filter(|&&present| present).count();
    match count {
        0 | 1 => {
            let direction = neighbors
                .iter()
                .position(|&present| present)
                .unwrap_or(SOUTH);
            let rotation = match direction {
                NORTH => 2,
                EAST => 3,
                SOUTH => 0,
                WEST => 1,
                _ => 0,
            };
            ("core:local_2/dead_end", rotation)
        }
        2 if neighbors[NORTH] && neighbors[SOUTH] => ("core:local_2/straight", 0),
        2 if neighbors[EAST] && neighbors[WEST] => ("core:local_2/straight", 1),
        2 => {
            let pair = [
                neighbors[NORTH] && neighbors[EAST],
                neighbors[EAST] && neighbors[SOUTH],
                neighbors[SOUTH] && neighbors[WEST],
                neighbors[WEST] && neighbors[NORTH],
            ];
            let rotation = pair.iter().position(|&present| present).unwrap_or(0) as u8;
            ("core:local_2/turn_90", rotation)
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
            ("core:local_2/t", rotation)
        }
        _ => ("core:local_2/x", 0),
    }
}

fn is_local2(id: &str) -> bool {
    id == "core:local_2/straight"
        || id == "core:local_2/dead_end"
        || id == "core:local_2/turn_90"
        || id == "core:local_2/t"
        || id == "core:local_2/x"
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn road_pieces_at(&mut self, x: i32, z: i32) -> Result<Vec<PlacedRoad>, WorldError> {
        self.require_road_catalog()?;
        if !self.bounds().contains_tile(x, z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
        let index = catalog()?;
        let tiles = BTreeSet::from([(x, z)]);
        let keys = candidate_anchor_chunks(index, self.bounds(), &tiles);
        let (_, pieces) = existing_global_pieces(self, &keys)?;
        let occupied = occupancy(index, &pieces, &tiles)?;
        let mut result = occupied
            .get(&(x, z))
            .into_iter()
            .flatten()
            .map(|&piece| pieces[piece].placed())
            .collect::<Vec<_>>();
        result.sort();
        Ok(result)
    }

    pub fn place_road_pieces(
        &mut self,
        placements: &[PlacedRoad],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        if placements.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        let index = catalog()?;
        let bounds = self.bounds();
        let mut tiles = BTreeSet::new();
        for road in placements {
            if !bounds.contains_tile(road.x, road.z) {
                return Err(WorldError::InvalidEdit(
                    "road anchor is outside the world".into(),
                ));
            }
            for tile in footprint(index, road)? {
                if !bounds.contains_tile(tile.0, tile.1) {
                    return Err(WorldError::InvalidEdit(
                        "road footprint is outside the world".into(),
                    ));
                }
                tiles.insert(tile);
            }
            road_height_range(index, road)?;
        }
        let changed_tiles = tiles.iter().copied().collect::<Vec<_>>();
        let affected = affected_tiles(&changed_tiles);
        let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
        let keys = candidate_anchor_chunks(index, bounds, &query);
        let (original_chunks, mut pieces) = existing_global_pieces(self, &keys)?;
        let mut occupied = occupancy(index, &pieces, &tiles)?;
        for road in placements {
            let shape = definition(index, road)?;
            if matches!(shape.shape.as_str(), "t" | "x") {
                if shape.profile.starts_with("highway_") {
                    return Err(WorldError::InvalidEdit(
                        "highway intersection is not allowed".into(),
                    ));
                }
                if shape
                    .connectors
                    .iter()
                    .any(|connector| connector.height_steps != shape.heights.base_steps)
                {
                    return Err(WorldError::InvalidEdit(
                        "intersection connectors must be at one height".into(),
                    ));
                }
                require_flat_intersection(&original_chunks, index, road)?;
            }
            for tile in footprint(index, road)? {
                let existing = occupied.entry(tile).or_default();
                require_clearance(index, &pieces, existing, road)?;
                existing.push(pieces.len());
            }
            pieces.push(GlobalRoadPiece::from_placed(road));
        }
        recalc_local_pieces(index, &mut pieces, &affected)?;
        validate_local_intersections(index, &original_chunks, &pieces, &affected)?;
        commit_road_changes(self, &original_chunks, &pieces, &keys)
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
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        apply_removal_patch(self, tiles, under_bridge)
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
        apply_oneway_patch(self, tiles, RoadSelection::Height(base_height), reversed)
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
        if tiles.is_empty() {
            return Ok(Vec::new());
        }
        self.require_road_catalog()?;
        apply_oneway_patch(
            self,
            tiles,
            RoadSelection::from_under_bridge(under_bridge),
            reversed,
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

impl GlobalRoadPiece {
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
        for piece in section.pieces {
            let id = section
                .ids
                .get(usize::from(piece.id_index))
                .ok_or_else(|| {
                    WorldError::InvalidChunk("road piece has an invalid id index".into())
                })?;
            pieces.push(GlobalRoadPiece {
                cx,
                cz,
                id: id.to_owned(),
                piece: RoadPieceInstance {
                    x: piece.x,
                    z: piece.z,
                    ..piece
                },
            });
        }
        chunks.insert((cx, cz), data);
    }
    Ok((chunks, pieces))
}

fn occupancy(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
    tiles: &BTreeSet<(i32, i32)>,
) -> Result<BTreeMap<(i32, i32), Vec<usize>>, WorldError> {
    let mut result: BTreeMap<(i32, i32), Vec<usize>> = BTreeMap::new();
    for (piece_index, piece) in pieces.iter().enumerate() {
        for tile in footprint(index, &piece.placed())? {
            if tiles.contains(&tile) {
                result.entry(tile).or_default().push(piece_index);
            }
        }
    }
    Ok(result)
}

#[derive(Clone, Copy)]
enum RoadSelection {
    Upper,
    Lower,
    Height(i16),
}

impl RoadSelection {
    fn from_under_bridge(under_bridge: bool) -> Self {
        if under_bridge {
            Self::Lower
        } else {
            Self::Upper
        }
    }
}

fn select_road_pieces(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
    tiles: &BTreeSet<(i32, i32)>,
    selection: RoadSelection,
) -> Result<BTreeSet<PlacedRoad>, WorldError> {
    let mut selected = BTreeSet::new();
    for candidates in occupancy(index, pieces, tiles)?.values() {
        let mut chosen: Option<(i32, PlacedRoad)> = None;
        for &piece in candidates {
            let road = pieces[piece].placed();
            if let RoadSelection::Height(height) = selection {
                if road.base_height == height {
                    selected.insert(road);
                }
                continue;
            }
            let (height, _) = road_height_range(index, &road)?;
            let replace = match &chosen {
                None => true,
                Some((previous, _)) => match selection {
                    RoadSelection::Upper => height > *previous,
                    RoadSelection::Lower => height < *previous,
                    RoadSelection::Height(_) => unreachable!(),
                },
            };
            if replace {
                chosen = Some((height, road));
            }
        }
        if let Some((_, road)) = chosen {
            selected.insert(road);
        }
    }
    Ok(selected)
}

fn require_clearance(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
    existing: &[usize],
    road: &PlacedRoad,
) -> Result<(), WorldError> {
    if existing.len() >= crate::constants::roads::MAX_ROADS_PER_TILE as usize {
        return Err(WorldError::InvalidEdit(
            "too many road levels on a tile".into(),
        ));
    }
    let (low, high) = road_height_range(index, road)?;
    for &piece in existing {
        let (other_low, other_high) = road_height_range(index, &pieces[piece].placed())?;
        let clearance = if high < other_low {
            other_low - high
        } else if other_high < low {
            low - other_high
        } else {
            0
        };
        if clearance < crate::constants::roads::BRIDGE_CLEARANCE_STEPS {
            return Err(WorldError::InvalidEdit(
                "road tile is occupied or lacks vertical clearance".into(),
            ));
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
        .ok_or_else(|| WorldError::InvalidEdit("road height is out of range".into()))?;
    high = high
        .checked_add(i32::from(road.base_height))
        .ok_or_else(|| WorldError::InvalidEdit("road height is out of range".into()))?;
    if i16::try_from(low).is_err() || i16::try_from(high).is_err() {
        return Err(WorldError::InvalidEdit(
            "road height is out of range".into(),
        ));
    }
    Ok((low, high))
}

fn require_flat_intersection(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<(), WorldError> {
    let mut height = None;
    for (x, z) in footprint(index, road)? {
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
                    return Err(WorldError::InvalidEdit(
                        "intersection requires flat terrain".into(),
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
            && matches!(road.id.as_str(), "core:local_2/t" | "core:local_2/x")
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
        for (x, z) in footprint(catalog()?, road)? {
            if bounds.contains_tile(x, z) {
                changed.insert((
                    x.div_euclid(CHUNK_SIDE as i32),
                    z.div_euclid(CHUNK_SIDE as i32),
                ));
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

fn neighbors_for_local(
    index: &CatalogIndex,
    pieces: &[GlobalRoadPiece],
    occupied: &BTreeMap<(i32, i32), Vec<usize>>,
    current: &PlacedRoad,
) -> Result<[bool; 4], WorldError> {
    let mut result = [false; 4];
    let candidate = PlacedRoad {
        id: "core:local_2/x".into(),
        rot_mirror: 0,
        ..current.clone()
    };
    let shape = definition(index, &candidate)?;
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
        let Some(connector) = shape.connectors.iter().find(|c| c.side == desired_side) else {
            return Err(WorldError::InvalidEdit(
                "local intersection lacks a required connector".into(),
            ));
        };
        for &piece in occupied.get(&(nx, nz)).into_iter().flatten() {
            let mut other = pieces[piece].placed();
            if other.x == current.x && other.z == current.z {
                continue;
            }
            if is_local2(&other.id) {
                other.id = "core:local_2/x".into();
                other.rot_mirror &= !((1 << 3) - 1);
            }
            let other_shape = definition(index, &other)?;
            if other_shape.connectors.iter().any(|other_connector| {
                connectors_match(
                    &candidate,
                    shape,
                    connector,
                    &other,
                    other_shape,
                    other_connector,
                )
            }) {
                result[direction] = true;
                break;
            }
        }
    }
    Ok(result)
}

fn recalc_local_pieces(
    index: &CatalogIndex,
    pieces: &mut [GlobalRoadPiece],
    affected: &BTreeSet<(i32, i32)>,
) -> Result<(), WorldError> {
    let snapshot = pieces.to_vec();
    let neighbors = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let occupied = occupancy(index, &snapshot, &neighbors)?;
    for global in pieces {
        let (x, z) = global_position(global.cx, global.cz, &global.piece);
        if !is_local2(&global.id) || !affected.contains(&(x, z)) {
            continue;
        }
        let neighbors = neighbors_for_local(index, &snapshot, &occupied, &global.placed())?;
        let (id, rotation) = local2_id_for(neighbors);
        global.id = id.to_owned();
        global.piece.rot_mirror = (global.piece.rot_mirror & !((1 << 3) - 1)) | rotation;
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

fn prepare_road_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    original_chunks: &BTreeMap<(i32, i32), ChunkData>,
    pieces: &[GlobalRoadPiece],
    touched: &BTreeSet<(i32, i32)>,
) -> Result<PreparedRoadChanges, WorldError> {
    let mut edits = Vec::new();
    let mut changed = BTreeSet::new();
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
        if current == section_placements(cx, cz, &original_section)? {
            continue;
        }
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
                .map_err(|_| WorldError::InvalidEdit("too many road ids".into()))?;
            encoded_pieces.push(RoadPieceInstance {
                id_index,
                ..global.piece
            });
        }
        encoded_pieces.sort_by_key(|piece| (piece.z, piece.x, piece.base_height, piece.id_index));
        let section = RoadSection {
            ids,
            pieces: encoded_pieces,
            overrides: original_section.overrides,
        };
        let roads =
            encode_roads_section(&section).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let mut next = original.clone();
        next.roads = roads;
        TerrainChunk::from_chunk_data(next.clone())
            .map_err(|error| WorldError::InvalidChunk(format!("{error:?}")))?;
        let after = encode_chunk(&next).map_err(|e| WorldError::InvalidChunk(e.to_string()))?;
        let was_resident = world.is_resident(cx, cz);
        let before = world.get(cx, cz)?.to_vec();
        if !was_resident {
            world.release(cx, cz);
        }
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

fn apply_prepared_road_changes<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    edits: Vec<ChunkEdit>,
) -> Result<(), WorldError> {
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
        if !bounds.contains_tile(build.x, build.z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
        tiles.push((build.x, build.z));
    }
    let index = catalog()?;
    let affected = affected_tiles(&tiles);
    let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let touched = candidate_anchor_chunks(index, bounds, &query);
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;
    let target_tiles = tiles.iter().copied().collect();
    let mut occupied = occupancy(index, &pieces, &target_tiles)?;

    for build in builds {
        let existing = occupied.entry((build.x, build.z)).or_default();
        let same_level = existing.iter().any(|&piece| {
            let global = &pieces[piece];
            global.piece.base_height == build.base_height && is_local2(&global.id)
        });
        if same_level {
            continue;
        }
        let road = PlacedRoad {
            id: "core:local_2/straight".into(),
            x: build.x,
            z: build.z,
            rot_mirror: 0,
            base_height: build.base_height,
            flags: if build.one_way || one_way.unwrap_or(false) {
                ONEWAY_REVERSE
            } else {
                0
            },
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        require_clearance(index, &pieces, existing, &road)?;
        existing.push(pieces.len());
        pieces.push(GlobalRoadPiece::from_placed(&road));
    }

    recalc_local_pieces(index, &mut pieces, &affected)?;
    validate_local_intersections(index, &original_chunks, &pieces, &affected)?;

    commit_road_changes(world, &original_chunks, &pieces, &touched)
}

fn apply_removal_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
    under_bridge: bool,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    for &(x, z) in tiles {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
    }
    let index = catalog()?;
    let targets: BTreeSet<_> = tiles.iter().copied().collect();
    let initial_keys = candidate_anchor_chunks(index, bounds, &targets);
    let (_, initial) = existing_global_pieces(world, &initial_keys)?;
    let selected = select_road_pieces(
        index,
        &initial,
        &targets,
        RoadSelection::from_under_bridge(under_bridge),
    )?;
    let mut removed_tiles = BTreeSet::new();
    for global in &initial {
        if selected.contains(&global.placed()) {
            removed_tiles.extend(footprint(index, &global.placed())?);
        }
    }
    if removed_tiles.is_empty() {
        return Ok(Vec::new());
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
    recalc_local_pieces(index, &mut retained, &affected)?;
    validate_local_intersections(index, &original_chunks, &retained, &affected)?;
    commit_road_changes(world, &original_chunks, &retained, &keys)
}

fn apply_oneway_patch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: &[(i32, i32)],
    selection: RoadSelection,
    reversed: bool,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let bounds = world.bounds();
    for &(x, z) in tiles {
        if !bounds.contains_tile(x, z) {
            return Err(WorldError::InvalidEdit(
                "road edit tile is outside the world".into(),
            ));
        }
    }
    let index = catalog()?;
    let targets: BTreeSet<_> = tiles.iter().copied().collect();
    let touched = candidate_anchor_chunks(index, bounds, &targets);
    let (original_chunks, mut pieces) = existing_global_pieces(world, &touched)?;
    let selected = select_road_pieces(index, &pieces, &targets, selection)?;
    for global in &mut pieces {
        let road = global.placed();
        let shape = definition(index, &road)?;
        if selected.contains(&road)
            && (is_local2(&road.id)
                || (!shape.connectors.is_empty()
                    && shape.connectors.iter().all(connector_is_oneway)))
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
    fn rejects_partial_triangle_occupancy_until_tile_layer_supports_it() {
        let mut piece = load_builtin_road_catalog()
            .unwrap()
            .pieces
            .into_iter()
            .find(|piece| piece.id == "core:local_2/straight")
            .unwrap();
        assert!(validate_supported_footprint(&piece).is_ok());
        piece.footprint.triangles = Some(vec![
            (0, 0, RoadTriangle::North),
            (0, 0, RoadTriangle::East),
            (0, 0, RoadTriangle::South),
            (0, 0, RoadTriangle::West),
        ]);
        assert!(validate_supported_footprint(&piece).is_ok());
        piece.footprint.triangles.as_mut().unwrap().pop();
        assert!(validate_supported_footprint(&piece)
            .unwrap_err()
            .contains("partial triangle occupancy"));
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
    fn wide_footprint_crosses_chunks_and_removes_as_one_undoable_piece() {
        let mut world = road_world();
        let mut wide = placed("core:avenue_4/turn_90", 15, 0);
        wide.flags = 0b1000_0010;
        wide.regional_id = 37;
        let expected = vec![(0, -1), (0, 0), (1, -1), (1, 0)];
        assert_eq!(world.place_road_pieces(&[wide.clone()]).unwrap(), expected);
        world.release(0, 0);
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![wide.clone()]);
        let before = world.modified_chunks();
        assert!(world.build_roads(&[(16, -1, 0)]).is_err());
        assert_eq!(world.modified_chunks(), before);

        assert_eq!(world.remove_roads(&[(16, -1)]).unwrap(), expected);
        assert!(world.road_pieces_at(15, 0).unwrap().is_empty());
        assert_eq!(world.undo().unwrap(), expected);
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![wide]);
        assert_eq!(world.redo().unwrap(), expected);
        assert!(world.road_pieces_at(16, -1).unwrap().is_empty());
    }

    #[test]
    fn connector_matching_checks_position_profile_height_and_lane_directions() {
        let a = placed("core:local_2/straight", 0, 0);
        let mut b = placed("core:local_2/straight", 0, 1);
        assert!(roads_connected(&a, &b).unwrap());
        b.base_height = 1;
        assert!(!roads_connected(&a, &b).unwrap());
        b.base_height = 0;
        b.x = 1;
        assert!(!roads_connected(&a, &b).unwrap());
        b.x = 0;
        b.id = "core:local_2_oneway/straight".into();
        assert!(!roads_connected(&a, &b).unwrap());

        let mut a = placed("core:local_2_oneway/straight", 0, 0);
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
                    "mask {mask:04b}, side {side:?}",
                );
                if expected {
                    let adjacent = world.road_pieces_at(2 + dx, 2 + dz).unwrap();
                    assert!(roads_connected(&center, &adjacent[0]).unwrap());
                }
            }
        }
    }

    #[test]
    fn local_autotiling_connects_transition_and_updates_when_it_is_removed() {
        let mut world = road_world();
        let transition = placed("core:avenue_4/transition_local_2", 0, 0);
        world.place_road_pieces(&[transition.clone()]).unwrap();
        world.build_roads(&[(0, 1, 0), (0, 2, 0)]).unwrap();
        let local = world.road_pieces_at(0, 1).unwrap().pop().unwrap();
        assert_eq!(local.id, "core:local_2/straight");
        assert!(roads_connected(&local, &transition).unwrap());
        world.remove_roads(&[(1, -1)]).unwrap();
        let local = world.road_pieces_at(0, 1).unwrap().pop().unwrap();
        assert_eq!(local.id, "core:local_2/dead_end");
        assert!(roads_connected(&local, &world.road_pieces_at(0, 2).unwrap()[0]).unwrap());
    }

    #[test]
    fn occupancy_enforces_clearance_and_number_of_levels_atomically() {
        let mut world = road_world();
        let mut roads = Vec::new();
        for height in [0, 2, 4] {
            let mut road = placed("core:ramp_1/straight", 0, 0);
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
        let mut too_close = placed("core:ramp_1/straight", 0, 0);
        too_close.base_height = 1;
        assert!(other_world
            .place_road_pieces(&[roads[0].clone(), too_close])
            .is_err());
        assert!(other_world.modified_chunks().is_empty());

        let slope = placed("core:ramp_1/slope", 0, 0);
        let mut above = placed("core:ramp_1/straight", 0, 0);
        above.base_height = 2;
        assert!(other_world
            .place_road_pieces(&[slope.clone(), above.clone()])
            .is_err());
        above.base_height = 3;
        assert!(other_world.place_road_pieces(&[slope, above]).is_ok());
    }

    #[test]
    fn third_level_on_wide_footprint_across_chunks_fails_atomically() {
        let mut world = road_world();
        let lower = placed("core:ramp_1/straight", 16, -1);
        let mut wide = placed("core:avenue_4/turn_90", 15, 0);
        wide.base_height = 2;
        world.place_road_pieces(&[lower, wide]).unwrap();
        let before = world.modified_chunks();
        let mut third = placed("core:ramp_1/straight", 16, -1);
        third.base_height = 4;
        assert!(world.place_road_pieces(&[third]).is_err());
        assert_eq!(world.modified_chunks(), before);
    }

    #[test]
    fn removal_selects_levels_per_tile_and_removes_wide_pieces_atomically() {
        let mut world = road_world();
        let mut upper = placed("core:avenue_4/turn_90", 15, 0);
        upper.base_height = 2;
        let lower = placed("core:ramp_1/straight", 16, -1);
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
        assert_eq!(world.road_pieces_at(15, 0).unwrap(), vec![upper.clone()]);
        world.redo().unwrap();
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![lower.clone()]);
        world.undo().unwrap();

        world.remove_roads_selected(&[(16, -1)], true).unwrap();
        assert_eq!(world.road_pieces_at(16, -1).unwrap(), vec![upper.clone()]);
        world.remove_roads_selected(&[(15, 0)], true).unwrap();
        assert!(world.road_pieces_at(15, 0).unwrap().is_empty());
    }

    #[test]
    fn oneway_selection_preserves_other_levels_and_supports_undo_redo() {
        let mut world = road_world();
        let mut roads = Vec::new();
        for x in [0, 1] {
            for height in [0, 2] {
                let mut road = placed("core:ramp_1/straight", x, 0);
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
    fn highway_cannot_intersect_another_piece_at_the_same_level() {
        let mut world = road_world();
        world
            .place_road_pieces(&[placed("core:highway_4/straight", 0, 0)])
            .unwrap();
        let before = world.modified_chunks();
        let mut crossing = placed("core:local_2/straight", 1, 0);
        assert!(world.place_road_pieces(&[crossing.clone()]).is_err());
        assert_eq!(world.modified_chunks(), before);
        crossing.base_height = crate::constants::roads::BRIDGE_CLEARANCE_STEPS as i16;
        assert!(world.place_road_pieces(&[crossing]).is_ok());
    }

    #[test]
    fn oneway_command_reverses_oneway_profiles_and_preserves_unknown_metadata() {
        let mut world = road_world();
        let mut one_way = placed("core:local_2_oneway/straight", 0, 0);
        one_way.base_height = 2;
        world.place_road_pieces(&[one_way]).unwrap();
        world.set_road_oneway_at_tiles(&[(0, 0)], true).unwrap();
        assert_ne!(
            world.road_pieces_at(0, 0).unwrap()[0].flags & ONEWAY_REVERSE,
            0
        );

        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.roads = encode_roads_section(&RoadSection {
            ids: vec!["core:local_2/straight".into()],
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
            .place_road_pieces(&[placed("core:local_2/x", 0, 0)])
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
        assert!(left
            .iter()
            .all(|(_, _, _, id)| id.contains("core:local_2/")));

        let mut border_world = road_world();
        border_world.build_roads(&[(15, 0, 0), (16, 0, 0)]).unwrap();
        assert_eq!(road_ids(&mut border_world, 0, 0).len(), 1);
        assert_eq!(road_ids(&mut border_world, 1, 0).len(), 1);
        border_world.remove_roads(&[(15, 0)]).unwrap();
        assert!(road_ids(&mut border_world, 0, 0).is_empty());
        assert_eq!(road_ids(&mut border_world, 1, 0).len(), 1);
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
    fn autotiling_uses_all_neighbors_and_preserves_flags() {
        let mut world = road_world();
        world
            .build_roads(&[(0, 0, 0), (0, 1, 0), (1, 0, 0), (0, -1, 0), (-1, 0, 0)])
            .unwrap();
        let center_id = |world: &mut ChunkWorld<FlatSource>| {
            road_ids(world, 0, 0)
                .into_iter()
                .find(|(x, z, _, _)| *x == 0 && *z == 0)
                .unwrap()
                .3
        };
        assert_eq!(center_id(&mut world), "core:local_2/x");
        world.set_road_oneway(&[(0, 0)], 0, true).unwrap();
        world.remove_roads(&[(0, -1)]).unwrap();
        assert_eq!(center_id(&mut world), "core:local_2/t");
        let chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let section = decode_roads_section(&chunk.roads).unwrap();
        let center = section
            .pieces
            .iter()
            .find(|piece| piece.x == 0 && piece.z == 0)
            .unwrap();
        assert_ne!(center.flags & ONEWAY_REVERSE, 0);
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
            ids: vec!["core:ramp_1/straight".to_owned()],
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
        world.build_roads(&[(-56, -56, 0), (56, 56, 0)]).unwrap();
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
            "core:local_2/dead_end"
        );
    }
}
