#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;

pub mod buildings;
pub mod constants;
mod demolition;
pub mod growth;
mod growth_plan;
pub mod layers;
pub mod markers;
pub mod population;
pub mod props;
pub mod regional_highways;
pub mod road_catalog;
pub mod road_profiles;
pub mod roads;
pub use world_format;
pub mod terrain;
pub mod terrain_edit;
pub mod traffic;
pub mod vegetation;
pub mod water;
pub mod world;
pub mod zones;

use crate::road_catalog::RoadTriangle;
use terrain::TerrainChunk;
use terrain_edit::{TerrainEditOperation, TileArea};
use water::{DropKind, WaterSurface, WaterTile};
use world::{
    ChunkSource, ChunkWorld, FlatSource, GeneratedSource, HistoryDelta, WorldBounds, WorldError,
};
use world_format::{EdgeSide, EdgeWallType, TripMarker, TripMarkerKind};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TrafficDebugGate {
    id: String,
    x: f64,
    z: f64,
    base_height: i16,
}

fn set_js_property(target: &JsValue, key: &str, value: &JsValue) {
    assert!(
        js_sys::Reflect::set(target, &JsValue::from_str(key), value)
            .expect("Could not encode world error"),
        "Could not set world error property"
    );
}

fn wasm_world_error(error: WorldError) -> JsValue {
    let message = error.to_string();
    let reason = error.rejection();
    let source_failure = matches!(&error, WorldError::Source(_));
    if reason.is_none() && !source_failure {
        return JsValue::from_str(&message);
    }

    let result: JsValue = js_sys::Error::new(&message).into();
    if source_failure {
        set_js_property(&result, "worldSourceFailure", &JsValue::TRUE);
    }
    if let Some((code, tiles)) = reason {
        let detail = js_sys::Object::new();
        set_js_property(detail.as_ref(), "code", &JsValue::from_str(code));
        if let Some(tiles) = tiles {
            let coordinates = js_sys::Array::new();
            for &(x, z) in tiles {
                coordinates.push(&js_sys::Array::of2(
                    &JsValue::from_f64(f64::from(x)),
                    &JsValue::from_f64(f64::from(z)),
                ));
            }
            set_js_property(detail.as_ref(), "tiles", coordinates.as_ref());
        }
        set_js_property(&result, "reason", detail.as_ref());
    }
    result
}

/// Zone growth and fillers: generated cities only.
#[wasm_bindgen]
impl GeneratedWorld {
    /// Enables zone growth; `saved_hash` is the catalog hash stored in the save.
    #[wasm_bindgen(js_name = setGrowthCatalog)]
    pub fn set_growth_catalog(
        &mut self,
        catalog_json: &str,
        saved_hash: Option<String>,
    ) -> Result<(), JsValue> {
        let assets: Vec<growth::GrowthAsset> = serde_json::from_str(catalog_json)
            .map_err(|error| JsValue::from_str(&format!("invalid growth catalog: {error}")))?;
        self.world.set_growth_seed(self.seed);
        self.world.set_growth_catalog(assets);
        self.world
            .restore_growth_catalog_hash(saved_hash.as_deref());
        Ok(())
    }

    /// Catalog hash to store in the save.
    #[wasm_bindgen(js_name = growthCatalogHash)]
    pub fn growth_catalog_hash(&self) -> String {
        self.world.saved_growth_catalog_hash()
    }

    #[wasm_bindgen(js_name = advanceGrowth)]
    pub fn advance_growth(&mut self, seconds: f64) {
        self.world.advance_growth(seconds);
    }

    /// One bounded unit of zone growth; `true` while more work is pending.
    #[wasm_bindgen(js_name = growthWork)]
    pub fn growth_work(&mut self) -> Result<bool, JsValue> {
        self.world.growth_work().map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = takeBuildingChanges)]
    pub fn take_building_changes(&mut self) -> Vec<i32> {
        flatten_chunks(self.world.take_building_changes())
    }
}

/// Residents of houses; call `enablePopulation` before the first `rebuildTransit`.
#[wasm_bindgen]
impl GeneratedWorld {
    /// `saved` is `city.bin` of the save. Returns `false` when it could not be used.
    #[wasm_bindgen(js_name = enablePopulation)]
    pub fn enable_population(&mut self, saved: Option<Vec<u8>>) -> Result<bool, JsValue> {
        self.world
            .enable_population(saved.as_deref())
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = exportPopulation)]
    pub fn export_population(&mut self) -> Result<Option<Vec<u8>>, JsValue> {
        self.world.export_population().map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = advancePopulation)]
    pub fn advance_population(&mut self, seconds: f64) {
        self.world.advance_population(seconds);
    }

    /// One bounded unit of arrivals and relocation; `true` while more work is pending.
    #[wasm_bindgen(js_name = populationWork)]
    pub fn population_work(&mut self) -> Result<bool, JsValue> {
        // Without trip demand nothing is known about which houses a road reaches.
        let Some(transit) = &mut self.transit else {
            return Ok(false);
        };
        self.world
            .serve_population(transit)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = layerPeople)]
    pub fn layer_people(&self, cx: i32, cz: i32, source: &[i32]) -> String {
        let origin = match source {
            [x, z] => Some((*x, *z)),
            _ => None,
        };
        serde_json::to_string(&self.world.layer_people((cx, cz), origin)).expect("display data")
    }

    /// `[population, free housing x3, rating, unemployment, jobs x3, eligible homes x3, values/need/supply x5, education/shortage x4, enrolled/waiting/income x3]`; empty without population.
    #[wasm_bindgen(js_name = citySummary)]
    pub fn city_summary(&self) -> Vec<f64> {
        self.world.city_summary().map_or_else(Vec::new, |summary| {
            std::iter::once(summary.population)
                .chain(summary.free_housing)
                .chain([u64::from(summary.average_rating), summary.demand.unemployed])
                .chain(summary.demand.free_jobs)
                .chain(summary.demand.eligible)
                .map(|value| value as f64)
                .chain(summary.demand.values.map(f64::round))
                .chain(summary.demand.needed.map(f64::round))
                .chain(summary.demand.supplied.map(f64::round))
                .chain(summary.display.education.map(|v| v as f64))
                .chain(summary.display.shortage.map(|v| v as f64))
                .chain(summary.display.enrolled.map(|v| v as f64))
                .chain(summary.display.waiting.map(|v| v as f64))
                .chain(summary.display.income.map(|v| v as f64))
                .collect()
        })
    }
}

fn trip_marker_kind(kind: &str) -> Result<TripMarkerKind, JsValue> {
    match kind {
        "home" => Ok(TripMarkerKind::Home),
        "work" => Ok(TripMarkerKind::Work),
        "shop" => Ok(TripMarkerKind::Shop),
        "depot" => Ok(TripMarkerKind::Depot),
        _ => Err(JsValue::from_str("unsupported trip marker kind")),
    }
}

fn serialize_trip_markers<S: ChunkSource>(world: &ChunkWorld<S>) -> Result<String, JsValue> {
    serde_json::to_string(&world.trip_markers())
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

fn restore_trip_markers<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    markers: &str,
) -> Result<(), JsValue> {
    let markers: Vec<TripMarker> =
        serde_json::from_str(markers).map_err(|error| JsValue::from_str(&error.to_string()))?;
    world
        .restore_trip_markers(markers)
        .map_err(wasm_world_error)
}

fn place_trip_marker<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    x: i32,
    z: i32,
    kind: &str,
    size: u8,
) -> Result<Vec<i32>, JsValue> {
    let marker = TripMarker {
        x,
        z,
        kind: trip_marker_kind(kind)?,
        size,
    };
    world
        .place_trip_marker(marker)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn flatten_chunks(chunks: Vec<(i32, i32)>) -> Vec<i32> {
    chunks.into_iter().flat_map(|(cx, cz)| [cx, cz]).collect()
}

/// JSON of the building over a tile, or `null` for an empty one.
fn building_info<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    x: i32,
    z: i32,
) -> Result<String, JsValue> {
    let building = world.building_at(x, z).map_err(wasm_world_error)?;
    let Some(placed) = building else {
        return Ok("null".into());
    };
    let mut value = placed.info_value();
    if let Some(data) = world.card_data(placed.origin) {
        value["population"] = data;
    }
    Ok(value.to_string())
}

fn place_building<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    asset_id: &str,
    width: u8,
    depth: u8,
    x: i32,
    z: i32,
    rotation: u8,
) -> Result<Vec<i32>, JsValue> {
    world
        .place_building(asset_id, (width, depth), (x, z), rotation)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn preview_building<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    asset_id: &str,
    width: u8,
    depth: u8,
    x: i32,
    z: i32,
    rotation: u8,
) -> Result<i16, JsValue> {
    world
        .preview_building(asset_id, (width, depth), (x, z), rotation)
        .map(|building| building.base_height)
        .map_err(wasm_world_error)
}

fn set_edge_override<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    x: i32,
    z: i32,
    side: u8,
    wall_type: u8,
) -> Result<Vec<i32>, JsValue> {
    let side = EdgeSide::try_from(side).map_err(|error| JsValue::from_str(&error.to_string()))?;
    let wall_type = if wall_type == 0 {
        None
    } else {
        Some(
            EdgeWallType::try_from(wall_type)
                .map_err(|error| JsValue::from_str(&error.to_string()))?,
        )
    };
    world
        .set_edge_override(x, z, side, wall_type)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn demolish_area<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    min_x: i32,
    min_z: i32,
    max_x: i32,
    max_z: i32,
    layer: &str,
) -> Result<String, JsValue> {
    let layer = layers::TileLayer::parse(layer)
        .ok_or_else(|| JsValue::from_str(&format!("unknown demolition layer: {layer}")))?;
    let result = world
        .demolish_area((min_x, min_z), (max_x, max_z), layer)
        .map_err(wasm_world_error)?;
    serde_json::to_string(&result).map_err(|error| JsValue::from_str(&error.to_string()))
}

fn flatten_history(delta: HistoryDelta) -> Vec<i32> {
    let mut chunks = std::collections::BTreeMap::new();
    for chunk in delta.terrain {
        *chunks.entry(chunk).or_insert(0) |= 1;
    }
    for chunk in delta.roads {
        *chunks.entry(chunk).or_insert(0) |= 2;
    }
    for chunk in delta.buildings {
        *chunks.entry(chunk).or_insert(0) |= 4;
    }
    for chunk in delta.props {
        *chunks.entry(chunk).or_insert(0) |= 8;
    }
    for chunk in delta.zones {
        *chunks.entry(chunk).or_insert(0) |= 32;
    }
    for chunk in delta.markers {
        *chunks.entry(chunk).or_insert(0) |= 16;
    }
    chunks
        .into_iter()
        .flat_map(|((cx, cz), kinds)| [cx, cz, kinds])
        .collect()
}

fn place_named_roads<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    placements: &str,
) -> Result<Vec<i32>, JsValue> {
    let placements: Vec<roads::PlacedRoad> = serde_json::from_str(placements)
        .map_err(|error| JsValue::from_str(&format!("invalid road pieces: {error}")))?;
    world
        .place_road_pieces(&placements)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn place_road_template<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    placements: &str,
    origin_x: i32,
    origin_z: i32,
) -> Result<Vec<i32>, JsValue> {
    let placements: Vec<roads::PlacedRoad> = serde_json::from_str(placements)
        .map_err(|error| JsValue::from_str(&format!("invalid road template: {error}")))?;
    world
        .place_road_template(&placements, (origin_x, origin_z))
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn road_path_inputs(
    tiles: Vec<i32>,
    height_mode: &str,
) -> Result<(Vec<(i32, i32)>, roads::RoadHeightMode), JsValue> {
    if tiles.len() % 2 != 0 {
        return Err(JsValue::from_str("road path coordinates must be pairs"));
    }
    let mode = match height_mode {
        "follow" => roads::RoadHeightMode::Follow,
        "hold" => roads::RoadHeightMode::Hold,
        "fixed" => roads::RoadHeightMode::Fixed,
        _ => return Err(JsValue::from_str("invalid road height mode")),
    };
    Ok((tiles.chunks_exact(2).map(|p| (p[0], p[1])).collect(), mode))
}

fn preview_road_path<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: Vec<i32>,
    profile: &str,
    height_mode: &str,
    level: f64,
) -> Result<String, JsValue> {
    let (path, mode) = road_path_inputs(tiles, height_mode)?;
    let preview = world
        .preview_road(&path, profile, mode, level)
        .map_err(wasm_world_error)?;
    serde_json::to_string(&preview)
        .map_err(|error| JsValue::from_str(&format!("invalid road preview: {error}")))
}

fn build_road_path<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: Vec<i32>,
    profile: &str,
    height_mode: &str,
    level: f64,
) -> Result<Vec<i32>, JsValue> {
    let (path, mode) = road_path_inputs(tiles, height_mode)?;
    world
        .build_road_path(&path, profile, mode, level)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn road_level_path_inputs(tiles: Vec<i32>) -> Result<Vec<(i32, i32)>, JsValue> {
    if tiles.len() % 2 != 0 {
        return Err(JsValue::from_str("road path coordinates must be pairs"));
    }
    Ok(tiles
        .chunks_exact(2)
        .map(|pair| (pair[0], pair[1]))
        .collect())
}

fn road_level_options(
    start_level: i32,
    end_level: i32,
    constant_height: bool,
    join: bool,
) -> roads::RoadLevelOptions {
    roads::RoadLevelOptions {
        start_level,
        end_level,
        constant_height,
        join,
    }
}

fn preview_road_levels<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: Vec<i32>,
    profile: &str,
    start_level: i32,
    end_level: i32,
    constant_height: bool,
    join: bool,
) -> Result<String, JsValue> {
    let path = road_level_path_inputs(tiles)?;
    let preview = world
        .preview_road_levels(
            &path,
            profile,
            road_level_options(start_level, end_level, constant_height, join),
        )
        .map_err(wasm_world_error)?;
    serde_json::to_string(&preview)
        .map_err(|error| JsValue::from_str(&format!("invalid road preview: {error}")))
}

fn build_road_path_levels<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: Vec<i32>,
    profile: &str,
    start_level: i32,
    end_level: i32,
    constant_height: bool,
    join: bool,
) -> Result<Vec<i32>, JsValue> {
    let path = road_level_path_inputs(tiles)?;
    world
        .build_road_path_levels(
            &path,
            profile,
            road_level_options(start_level, end_level, constant_height, join),
        )
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoadBatchItem {
    path: Vec<i32>,
    profile: String,
    start_level: i32,
    end_level: i32,
    constant_height: bool,
    join: bool,
}

fn build_road_paths_batch<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    roads_json: &str,
) -> Result<Vec<i32>, JsValue> {
    let items: Vec<RoadBatchItem> = serde_json::from_str(roads_json)
        .map_err(|error| JsValue::from_str(&format!("invalid road batch: {error}")))?;
    let mut roads = Vec::with_capacity(items.len());
    for item in &items {
        roads.push((
            road_level_path_inputs(item.path.clone())?,
            item.profile.as_str(),
            road_level_options(
                item.start_level,
                item.end_level,
                item.constant_height,
                item.join,
            ),
        ));
    }
    world
        .build_road_paths_levels_batch(&roads)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn road_rulers<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    start_x: i32,
    start_z: i32,
    profile: &str,
    options: roads::RoadLevelOptions,
) -> Result<String, JsValue> {
    let result = world
        .road_rulers((start_x, start_z), profile, options)
        .map_err(wasm_world_error)?;
    serde_json::to_string(&result)
        .map_err(|error| JsValue::from_str(&format!("invalid road rulers: {error}")))
}

fn lane_graph_json<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    min_x: i32,
    min_z: i32,
    max_x: i32,
    max_z: i32,
) -> Result<String, JsValue> {
    let graph = world
        .lane_graph_in_area(min_x, min_z, max_x, max_z)
        .map_err(wasm_world_error)?;
    serde_json::to_string(&graph)
        .map_err(|error| JsValue::from_str(&format!("invalid lane graph: {error}")))
}

fn road_triangle(value: &str) -> Result<Option<RoadTriangle>, JsValue> {
    match value {
        "" => Ok(None),
        "n" => Ok(Some(RoadTriangle::North)),
        "e" => Ok(Some(RoadTriangle::East)),
        "s" => Ok(Some(RoadTriangle::South)),
        "w" => Ok(Some(RoadTriangle::West)),
        _ => Err(JsValue::from_str("invalid road triangle")),
    }
}

fn set_oneway_at_tiles<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: Vec<i32>,
    reversed: bool,
    under_bridge: bool,
    triangle: &str,
) -> Result<Vec<i32>, JsValue> {
    if tiles.len() % 2 != 0 {
        return Err(JsValue::from_str("road tile coordinates must be pairs"));
    }
    let tiles: Vec<_> = tiles
        .chunks_exact(2)
        .map(|pair| (pair[0], pair[1]))
        .collect();
    world
        .set_road_oneway_triangle_selected(&tiles, reversed, under_bridge, road_triangle(triangle)?)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn remove_roads_at_tiles<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    tiles: Vec<i32>,
    under_bridge: bool,
    triangle: &str,
) -> Result<Vec<i32>, JsValue> {
    if tiles.len() % 2 != 0 {
        return Err(JsValue::from_str("road tile coordinates must be pairs"));
    }
    let tiles: Vec<_> = tiles
        .chunks_exact(2)
        .map(|pair| (pair[0], pair[1]))
        .collect();
    world
        .remove_roads_triangle_selected(&tiles, under_bridge, road_triangle(triangle)?)
        .map(flatten_chunks)
        .map_err(wasm_world_error)
}

fn flatten_water_tile(tile: WaterTile) -> Vec<i32> {
    let mut result = vec![
        i32::from(tile.surface == WaterSurface::Slope),
        i32::from(tile.flow.0),
        i32::from(tile.flow.1),
        i32::from(tile.depth),
    ];
    result.extend(tile.corners.map(i32::from));
    result.push(tile.drops.len() as i32);
    for edge in tile.drops {
        result.extend([edge.neighbor.0, edge.neighbor.1, edge.segments.len() as i32]);
        for segment in edge.segments {
            result.extend([
                segment.start.numerator,
                segment.start.denominator,
                segment.end.numerator,
                segment.end.denominator,
                i32::from(segment.own_is_higher),
                i32::from(segment.kind == DropKind::Waterfall),
            ]);
        }
    }
    result
}

#[wasm_bindgen]
pub struct FlatWorld {
    world: ChunkWorld<FlatSource>,
}

#[wasm_bindgen]
impl FlatWorld {
    #[wasm_bindgen(constructor)]
    pub fn new(min_x: i32, min_z: i32, max_x: i32, max_z: i32) -> Result<FlatWorld, JsValue> {
        let bounds = WorldBounds {
            min_x,
            min_z,
            max_x,
            max_z,
        };
        let source = FlatSource::new().map_err(|error| JsValue::from_str(&error.to_string()))?;
        let world = ChunkWorld::new(bounds, source)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Self { world })
    }

    #[wasm_bindgen(js_name = placementForecast)]
    pub fn placement_forecast(
        &self,
        id: &str,
        x: i32,
        z: i32,
        rotation: u8,
    ) -> Result<String, JsValue> {
        self.world
            .placement_forecast(id, (x, z), rotation, None)
            .map(|v| v.to_string())
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = buildingInfo)]
    pub fn building_info(&mut self, x: i32, z: i32) -> Result<String, JsValue> {
        building_info(&mut self.world, x, z)
    }

    #[wasm_bindgen(js_name = setRegionalLocked)]
    pub fn set_regional_locked(&mut self, locked: bool) {
        self.world.set_regional_locked(locked);
    }

    #[wasm_bindgen(js_name = getChunk)]
    pub fn get_chunk(&mut self, cx: i32, cz: i32) -> Result<Vec<u8>, JsValue> {
        self.world
            .get(cx, cz)
            .map(|data| data.to_vec())
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = putChunk)]
    pub fn put_chunk(&mut self, cx: i32, cz: i32, data: Vec<u8>) -> Result<(), JsValue> {
        self.world.put(cx, cz, data).map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = releaseChunk)]
    pub fn release_chunk(&mut self, cx: i32, cz: i32) {
        self.world.release(cx, cz);
    }

    #[wasm_bindgen(js_name = tripMarkers)]
    pub fn trip_markers(&self) -> Result<String, JsValue> {
        serialize_trip_markers(&self.world)
    }

    #[wasm_bindgen(js_name = restoreTripMarkers)]
    pub fn restore_trip_markers(&mut self, markers: &str) -> Result<(), JsValue> {
        restore_trip_markers(&mut self.world, markers)
    }

    #[wasm_bindgen(js_name = placeTripMarker)]
    pub fn place_trip_marker(
        &mut self,
        x: i32,
        z: i32,
        kind: &str,
        size: u8,
    ) -> Result<Vec<i32>, JsValue> {
        place_trip_marker(&mut self.world, x, z, kind, size)
    }

    #[wasm_bindgen(js_name = removeTripMarker)]
    pub fn remove_trip_marker(&mut self, x: i32, z: i32) -> Result<Vec<i32>, JsValue> {
        self.world
            .remove_trip_marker(x, z)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = previewBuilding)]
    pub fn preview_building(
        &mut self,
        asset_id: &str,
        width: u8,
        depth: u8,
        x: i32,
        z: i32,
        rotation: u8,
    ) -> Result<i16, JsValue> {
        preview_building(&mut self.world, asset_id, width, depth, x, z, rotation)
    }

    #[wasm_bindgen(js_name = placeBuilding)]
    pub fn place_building(
        &mut self,
        asset_id: &str,
        width: u8,
        depth: u8,
        x: i32,
        z: i32,
        rotation: u8,
    ) -> Result<Vec<i32>, JsValue> {
        place_building(&mut self.world, asset_id, width, depth, x, z, rotation)
    }

    #[wasm_bindgen(js_name = removeBuilding)]
    pub fn remove_building(&mut self, x: i32, z: i32) -> Result<Vec<i32>, JsValue> {
        self.world
            .remove_building(x, z)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = takeZoneChanges)]
    pub fn take_zone_changes(&mut self) -> Vec<i32> {
        flatten_chunks(self.world.take_zone_changes())
    }

    #[wasm_bindgen(js_name = setZone)]
    pub fn set_zone(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        zone: &str,
        density: &str,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .set_zone((min_x, min_z), (max_x, max_z), zone, density)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = clearZone)]
    pub fn clear_zone(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .clear_zone((min_x, min_z), (max_x, max_z))
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = demolishArea)]
    pub fn demolish_area(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        layer: &str,
    ) -> Result<String, JsValue> {
        demolish_area(&mut self.world, min_x, min_z, max_x, max_z, layer)
    }

    #[wasm_bindgen(js_name = buildingOccupancyMask)]
    pub fn building_occupancy_mask(&mut self, cx: i32, cz: i32) -> Result<Vec<u8>, JsValue> {
        self.world
            .building_occupancy_mask(cx, cz)
            .map_err(wasm_world_error)
    }

    /// Edits terrain in global tile coordinates; returns changed chunks as `[cx, cz, ...]`.
    #[wasm_bindgen(js_name = editTerrain)]
    #[allow(clippy::too_many_arguments)]
    pub fn edit_terrain(
        &mut self,
        operation: u8,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        amount: i16,
        sharp: bool,
    ) -> Result<Vec<i32>, JsValue> {
        let operation = match operation {
            0 => TerrainEditOperation::Raise,
            1 => TerrainEditOperation::Lower,
            2 => TerrainEditOperation::Flatten,
            3 => TerrainEditOperation::Smooth,
            _ => return Err(JsValue::from_str("unsupported terrain operation")),
        };
        let area = TileArea {
            min_x,
            min_z,
            max_x,
            max_z,
        };
        self.world
            .edit_terrain(operation, area, amount, sharp)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = paintSurface)]
    pub fn paint_surface(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        surface: u8,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .paint_surface(
                TileArea {
                    min_x,
                    min_z,
                    max_x,
                    max_z,
                },
                surface,
            )
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = paintWater)]
    pub fn paint_water(&mut self, tiles: Vec<i32>, add: bool) -> Result<Vec<i32>, JsValue> {
        if tiles.len() % 2 != 0 {
            return Err(JsValue::from_str("water tile coordinates must be pairs"));
        }
        let tiles: Vec<_> = tiles.chunks_exact(2).map(|p| (p[0], p[1])).collect();
        self.world
            .paint_water(&tiles, add)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = setEdgeOverride)]
    pub fn set_edge_override(
        &mut self,
        x: i32,
        z: i32,
        side: u8,
        wall_type: u8,
    ) -> Result<Vec<i32>, JsValue> {
        set_edge_override(&mut self.world, x, z, side, wall_type)
    }

    #[wasm_bindgen(js_name = buildRoads)]
    pub fn build_roads(&mut self, tiles: Vec<i32>, base_height: i16) -> Result<Vec<i32>, JsValue> {
        if tiles.len() % 2 != 0 {
            return Err(JsValue::from_str("road tile coordinates must be pairs"));
        }
        let tiles: Vec<(i32, i32, i16)> = tiles
            .chunks_exact(2)
            .map(|pair| (pair[0], pair[1], base_height))
            .collect();
        self.world
            .build_roads(&tiles)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = laneGraph)]
    pub fn lane_graph(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
    ) -> Result<String, JsValue> {
        lane_graph_json(&mut self.world, min_x, min_z, max_x, max_z)
    }

    #[wasm_bindgen(js_name = placeRoadPieces)]
    pub fn place_road_pieces(&mut self, placements: &str) -> Result<Vec<i32>, JsValue> {
        place_named_roads(&mut self.world, placements)
    }

    #[wasm_bindgen(js_name = placeRoadTemplate)]
    pub fn place_road_template(
        &mut self,
        placements: &str,
        origin_x: i32,
        origin_z: i32,
    ) -> Result<Vec<i32>, JsValue> {
        place_road_template(&mut self.world, placements, origin_x, origin_z)
    }

    #[wasm_bindgen(js_name = previewRoad)]
    pub fn preview_road(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        height_mode: &str,
        level: f64,
    ) -> Result<String, JsValue> {
        preview_road_path(&mut self.world, path, profile, height_mode, level)
    }

    #[wasm_bindgen(js_name = buildRoadPath)]
    pub fn build_road_path(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        height_mode: &str,
        level: f64,
    ) -> Result<Vec<i32>, JsValue> {
        build_road_path(&mut self.world, path, profile, height_mode, level)
    }

    #[wasm_bindgen(js_name = previewRoadLevels)]
    pub fn preview_road_levels(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        start_level: i32,
        end_level: i32,
        constant_height: bool,
        join: bool,
    ) -> Result<String, JsValue> {
        preview_road_levels(
            &mut self.world,
            path,
            profile,
            start_level,
            end_level,
            constant_height,
            join,
        )
    }

    #[wasm_bindgen(js_name = buildRoadPathLevels)]
    pub fn build_road_path_levels(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        start_level: i32,
        end_level: i32,
        constant_height: bool,
        join: bool,
    ) -> Result<Vec<i32>, JsValue> {
        build_road_path_levels(
            &mut self.world,
            path,
            profile,
            start_level,
            end_level,
            constant_height,
            join,
        )
    }

    #[wasm_bindgen(js_name = roadRulers)]
    #[allow(clippy::too_many_arguments)]
    pub fn road_rulers(
        &mut self,
        start_x: i32,
        start_z: i32,
        profile: &str,
        start_level: i32,
        end_level: i32,
        constant_height: bool,
        join: bool,
    ) -> Result<String, JsValue> {
        road_rulers(
            &mut self.world,
            start_x,
            start_z,
            profile,
            road_level_options(start_level, end_level, constant_height, join),
        )
    }

    #[wasm_bindgen(js_name = getIntersection)]
    pub fn get_intersection(&mut self, x: i32, z: i32) -> Result<String, JsValue> {
        let info = self
            .world
            .intersection_info(x, z)
            .map_err(wasm_world_error)?;
        serde_json::to_string(&info)
            .map_err(|error| JsValue::from_str(&format!("invalid intersection info: {error}")))
    }

    #[wasm_bindgen(js_name = setIntersectionCrosswalks)]
    pub fn set_intersection_crosswalks(
        &mut self,
        x: i32,
        z: i32,
        crosswalks: bool,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .set_intersection_crosswalks(x, z, crosswalks)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = removeRoads)]
    pub fn remove_roads(
        &mut self,
        tiles: Vec<i32>,
        under_bridge: bool,
        triangle: &str,
    ) -> Result<Vec<i32>, JsValue> {
        remove_roads_at_tiles(&mut self.world, tiles, under_bridge, triangle)
    }

    #[wasm_bindgen(js_name = setRoadOneway)]
    pub fn set_road_oneway(
        &mut self,
        tiles: Vec<i32>,
        base_height: i16,
        reversed: bool,
    ) -> Result<Vec<i32>, JsValue> {
        if tiles.len() % 2 != 0 {
            return Err(JsValue::from_str("road tile coordinates must be pairs"));
        }
        let tiles: Vec<(i32, i32)> = tiles
            .chunks_exact(2)
            .map(|pair| (pair[0], pair[1]))
            .collect();
        self.world
            .set_road_oneway(&tiles, base_height, reversed)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = setRoadOnewayAtTiles)]
    pub fn set_road_oneway_at_tiles(
        &mut self,
        tiles: Vec<i32>,
        reversed: bool,
        under_bridge: bool,
        triangle: &str,
    ) -> Result<Vec<i32>, JsValue> {
        set_oneway_at_tiles(&mut self.world, tiles, reversed, under_bridge, triangle)
    }

    /// Returns an empty array for dry tiles; wet tile data is documented in 12-water.md.
    #[wasm_bindgen(js_name = getWaterTile)]
    pub fn get_water_tile(&mut self, x: i32, z: i32) -> Result<Vec<i32>, JsValue> {
        let tile = self.world.water_tile(x, z).map_err(wasm_world_error)?;
        let Some(tile) = tile else {
            return Ok(Vec::new());
        };
        Ok(flatten_water_tile(tile))
    }

    #[wasm_bindgen(js_name = canUndo)]
    pub fn can_undo(&self) -> bool {
        self.world.can_undo()
    }

    #[wasm_bindgen(js_name = canRedo)]
    pub fn can_redo(&self) -> bool {
        self.world.can_redo()
    }

    pub fn undo(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .undo()
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    pub fn redo(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .redo()
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = undoWithKinds)]
    pub fn undo_with_kinds(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .undo_detailed()
            .map(flatten_history)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = redoWithKinds)]
    pub fn redo_with_kinds(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .redo_detailed()
            .map(flatten_history)
            .map_err(wasm_world_error)
    }
}

#[wasm_bindgen]
pub struct GeneratedWorld {
    world: ChunkWorld<GeneratedSource>,
    playable_bounds: WorldBounds,
    seed: u64,
    world_create_phase_ms: [f64; 2],
    transit: Option<traffic::TrafficSimulation>,
    transit_graph: Option<roads::LaneGraph>,
    transit_graph_build_ms: [f64; 2],
    disconnected_transit: Vec<u16>,
    transit_time_scale: u32,
    trip_intensity: f64,
}

impl GeneratedWorld {
    fn create(
        seed: &str,
        preset: &str,
        bounds: WorldBounds,
        sea_level_steps: i32,
    ) -> Result<Self, JsValue> {
        let seed = seed
            .parse::<u64>()
            .map_err(|error| JsValue::from_str(&format!("invalid seed: {error}")))?;
        let sea_level_steps = i16::try_from(sea_level_steps)
            .map_err(|_| JsValue::from_str("sea level must fit int16"))?;
        let generation_bounds = bounds
            .with_fog_ring()
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        let source_started = traffic::diagnostic_now_ms();
        let source = GeneratedSource::new(seed, generation_bounds, preset, sea_level_steps)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        let highway_count = source.regional_highway_count(bounds);
        let mut world = ChunkWorld::new(generation_bounds, source)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        let source_ms = traffic::diagnostic_now_ms() - source_started;
        let highways_ms = if preset != "islands" {
            let highways_started = traffic::diagnostic_now_ms();
            crate::regional_highways::generate(
                &mut world,
                seed,
                highway_count,
                bounds,
                i32::from(sea_level_steps),
            )
            .map_err(wasm_world_error)?;
            traffic::diagnostic_now_ms() - highways_started
        } else {
            0.0
        };
        world.set_editable_bounds(bounds);
        Ok(Self {
            world,
            playable_bounds: bounds,
            seed,
            world_create_phase_ms: [source_ms, highways_ms],
            transit: None,
            transit_graph: None,
            transit_graph_build_ms: [0.0; 2],
            disconnected_transit: Vec::new(),
            transit_time_scale: constants::traffic::TIME_SCALES[0] as u32,
            trip_intensity: f64::from(constants::traffic::trip_intensity::DEFAULT_MULTIPLIER),
        })
    }
}

#[wasm_bindgen]
impl GeneratedWorld {
    #[wasm_bindgen(constructor)]
    pub fn new(
        seed: &str,
        preset: &str,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        sea_level_steps: i32,
    ) -> Result<GeneratedWorld, JsValue> {
        Self::create(
            seed,
            preset,
            WorldBounds {
                min_x,
                min_z,
                max_x,
                max_z,
            },
            sea_level_steps,
        )
    }

    #[wasm_bindgen(js_name = fromSave)]
    pub fn from_save(
        seed: &str,
        preset: &str,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        sea_level_steps: i32,
    ) -> Result<GeneratedWorld, JsValue> {
        Self::create(
            seed,
            preset,
            WorldBounds {
                min_x,
                min_z,
                max_x,
                max_z,
            },
            sea_level_steps,
        )
    }

    /// Construction timings for the procedural source and regional highways, in order.
    #[wasm_bindgen(js_name = worldCreatePhaseMs)]
    pub fn world_create_phase_ms(&self) -> Vec<f64> {
        self.world_create_phase_ms.to_vec()
    }

    #[wasm_bindgen(js_name = placementForecast)]
    pub fn placement_forecast(
        &self,
        id: &str,
        x: i32,
        z: i32,
        rotation: u8,
    ) -> Result<String, JsValue> {
        self.world
            .placement_forecast(id, (x, z), rotation, self.transit.as_ref())
            .map(|v| v.to_string())
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = buildingInfo)]
    pub fn building_info(&mut self, x: i32, z: i32) -> Result<String, JsValue> {
        building_info(&mut self.world, x, z)
    }

    #[wasm_bindgen(js_name = setRegionalLocked)]
    pub fn set_regional_locked(&mut self, locked: bool) {
        self.world.set_regional_locked(locked);
    }

    #[wasm_bindgen(js_name = rebuildTransit)]
    pub fn rebuild_transit(&mut self) -> Result<Vec<u16>, JsValue> {
        let started = traffic::diagnostic_now_ms();
        let roads::TrafficNetwork {
            graph,
            gates,
            sites,
        } = self
            .world
            .traffic_network(
                self.seed,
                self.transit
                    .as_ref()
                    .is_some_and(|transit| transit.active_count() > 0),
            )
            .map_err(wasm_world_error)?;
        self.transit_graph_build_ms = [traffic::diagnostic_now_ms() - started, 0.0];
        if self.transit_graph.as_ref() == Some(&graph) {
            if let Some(transit) = &mut self.transit {
                transit.configure_city_trips(sites);
                return Ok(self.disconnected_transit.clone());
            }
        }
        let seed = (self.seed ^ (self.seed >> u32::BITS)) as u32;
        let traffic_error = |error: traffic::TrafficError| JsValue::from_str(&error.to_string());
        let mut transit = traffic::TrafficSimulation::new(
            graph.clone(),
            seed,
            constants::traffic::DEFAULT_AGENT_CAPACITY as usize,
        )
        .map_err(traffic_error)?;
        transit.set_active_regions([]).map_err(traffic_error)?;
        let disconnected = transit
            .configure_transit(&gates, self.world.bounds())
            .map_err(traffic_error)?;
        transit.configure_city_trips(sites);
        self.world.hand_commute_to(&mut transit);
        self.transit_graph_build_ms[1] = transit.road_graph_build_ms();
        if let Some(previous) = &self.transit {
            transit.inherit_transit_clock(previous);
        }

        transit
            .set_time_scale(self.transit_time_scale)
            .map_err(traffic_error)?;
        transit
            .set_trip_intensity(self.trip_intensity)
            .map_err(traffic_error)?;
        self.transit = Some(transit);
        self.transit_graph = Some(graph);
        self.disconnected_transit = disconnected.clone();
        Ok(disconnected)
    }

    /// Applies building changes to trip demand without rebuilding the lane graph.
    /// Returns `false` when there is no graph yet and `rebuildTransit` is needed.
    #[wasm_bindgen(js_name = refreshTripDemand)]
    pub fn refresh_trip_demand(&mut self) -> Result<bool, JsValue> {
        let Some(transit) = &mut self.transit else {
            return Ok(false);
        };
        if self.transit_graph.as_ref() == Some(&roads::LaneGraph::default()) {
            return Ok(false);
        }
        let sites = self.world.current_trip_sites().map_err(wasm_world_error)?;
        transit.configure_city_trips(sites);
        Ok(true)
    }

    /// Tile centres `[x, z, …]` of buildings that no trip can reach.
    #[wasm_bindgen(js_name = unlinkedBuildings)]
    pub fn unlinked_buildings(&self) -> Vec<f64> {
        self.transit
            .iter()
            .flat_map(traffic::TrafficSimulation::unlinked_buildings)
            .flat_map(|(x, z)| [x, z])
            .collect()
    }

    #[wasm_bindgen(js_name = transitGraphBuildMs)]
    pub fn transit_graph_build_ms(&self) -> Vec<f64> {
        self.transit_graph_build_ms.to_vec()
    }

    #[wasm_bindgen(js_name = setTransitActiveRegions)]
    pub fn set_transit_active_regions(&mut self, regions_json: &str) -> Result<(), JsValue> {
        let regions: Vec<[i32; 2]> = serde_json::from_str(regions_json)
            .map_err(|error| JsValue::from_str(&format!("invalid active regions: {error}")))?;
        if let Some(transit) = &mut self.transit {
            transit
                .set_active_regions(regions)
                .map_err(|error| JsValue::from_str(&error.to_string()))?;
        }
        Ok(())
    }

    #[wasm_bindgen(js_name = setTransitControls)]
    pub fn set_transit_controls(&mut self, scale: u32, intensity: f64) -> Result<(), JsValue> {
        let traffic_error = |error: traffic::TrafficError| JsValue::from_str(&error.to_string());
        traffic::validate_controls(scale, intensity).map_err(traffic_error)?;
        self.transit_time_scale = scale;
        self.trip_intensity = intensity;
        if let Some(transit) = &mut self.transit {
            transit.set_time_scale(scale).map_err(traffic_error)?;
            transit
                .set_trip_intensity(intensity)
                .map_err(traffic_error)?;
        }
        Ok(())
    }

    #[wasm_bindgen(js_name = transitGameTimeSeconds)]
    pub fn transit_game_time_seconds(&self) -> Result<f64, JsValue> {
        self.transit
            .as_ref()
            .map(traffic::TrafficSimulation::game_time_seconds)
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))
    }

    #[wasm_bindgen(js_name = transitFrame)]
    pub fn transit_frame(
        &mut self,
        elapsed_seconds: f64,
        origin_x: f64,
        origin_z: f64,
        regions: &[i32],
    ) -> Result<Vec<f64>, JsValue> {
        let transit = self
            .transit
            .as_mut()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        let pairs = regions.chunks_exact(2);
        if !pairs.remainder().is_empty() {
            return Err(JsValue::from_str("invalid active transit regions"));
        }
        let traffic_error = |error: traffic::TrafficError| JsValue::from_str(&error.to_string());
        transit
            .set_transit_regions(pairs.map(|pair| [pair[0], pair[1]]))
            .map_err(traffic_error)?;
        transit
            .advance(elapsed_seconds, [origin_x, 0.0, origin_z])
            .map_err(traffic_error)?;
        transit.interpolated_frame().map_err(traffic_error)
    }

    #[wasm_bindgen(js_name = transitVehicleIds)]
    pub fn transit_vehicle_ids(&self) -> Result<Vec<u64>, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        Ok(transit.frame_vehicle_ids())
    }

    #[wasm_bindgen(js_name = transitCongestionData)]
    pub fn transit_congestion_data(&self) -> Result<String, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(&transit.congestion_data())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitDebugCounters)]
    pub fn transit_debug_counters(&self) -> Result<String, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(&transit.debug_counters())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitTickStats)]
    pub fn transit_tick_stats(&mut self) -> Result<String, JsValue> {
        let stats = self
            .transit
            .as_mut()
            .map(traffic::TrafficSimulation::tick_stats)
            .unwrap_or_default();
        serde_json::to_string(&stats).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitActiveCount)]
    pub fn transit_active_count(&self) -> Result<u32, JsValue> {
        Ok(self
            .transit
            .as_ref()
            .map_or(0, |transit| transit.active_count() as u32))
    }

    #[wasm_bindgen(js_name = transitExportState)]
    pub fn transit_export_state(&self) -> Result<Vec<u8>, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        Ok(transit.export_traffic_state())
    }

    #[wasm_bindgen(js_name = transitExportTrafficState)]
    pub fn transit_export_traffic_state(&self) -> Result<Vec<u8>, JsValue> {
        self.transit_export_state()
    }

    #[wasm_bindgen(js_name = transitImportState)]
    pub fn transit_import_state(&mut self, bytes: &[u8]) -> Result<String, JsValue> {
        let transit = self
            .transit
            .as_mut()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        let reason = transit
            .import_traffic_state(bytes)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serde_json::to_string(&reason).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitImportTrafficState)]
    pub fn transit_import_traffic_state(&mut self, bytes: &[u8]) -> Result<String, JsValue> {
        self.transit_import_state(bytes)
    }

    #[wasm_bindgen(js_name = transitRouteMetrics)]
    pub fn transit_route_metrics(&self) -> Result<String, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(transit.route_search_metrics())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitFlowBalance)]
    pub fn transit_flow_balance(&self) -> Result<String, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(&transit.flow_balance())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitMergeMetrics)]
    pub fn transit_merge_metrics(&self) -> Result<String, JsValue> {
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(&transit.merge_metrics())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitDebugRoute)]
    pub fn transit_debug_route(&self, vehicle_id: &str) -> Result<String, JsValue> {
        let vehicle_id = vehicle_id
            .parse::<u64>()
            .map_err(|_| JsValue::from_str("invalid vehicle ID"))?;
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(&transit.debug_route(vehicle_id))
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitDebugVehicle)]
    pub fn transit_debug_vehicle(&self, vehicle_id: &str) -> Result<String, JsValue> {
        let vehicle_id = vehicle_id
            .parse::<u64>()
            .map_err(|_| JsValue::from_str("invalid vehicle ID"))?;
        let transit = self
            .transit
            .as_ref()
            .ok_or_else(|| JsValue::from_str("transit network has not been initialized"))?;
        serde_json::to_string(&transit.debug_vehicle(vehicle_id))
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitTripMarkers)]
    pub fn transit_trip_markers(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.world.trip_markers())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = transitGates)]
    pub fn transit_gates(&mut self) -> Result<String, JsValue> {
        let gates = self
            .world
            .regional_gates(self.seed)
            .map_err(wasm_world_error)?
            .into_iter()
            .filter_map(|gate| {
                let count = gate.roads.len();
                if count == 0 {
                    return None;
                }
                let count = count as f64;
                Some(TrafficDebugGate {
                    id: format!("{}:{}", gate.regional_id, gate.number),
                    x: gate.roads.iter().map(|road| f64::from(road.x)).sum::<f64>() / count,
                    z: gate.roads.iter().map(|road| f64::from(road.z)).sum::<f64>() / count,
                    base_height: gate.roads[0].base_height,
                })
            })
            .collect::<Vec<_>>();
        serde_json::to_string(&gates).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = getChunk)]
    pub fn get_chunk(&mut self, cx: i32, cz: i32) -> Result<Vec<u8>, JsValue> {
        self.world
            .get(cx, cz)
            .map(|data| data.to_vec())
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = putChunk)]
    pub fn put_chunk(&mut self, cx: i32, cz: i32, data: Vec<u8>) -> Result<(), JsValue> {
        self.world
            .put_generated_if_changed(cx, cz, data)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = releaseChunk)]
    pub fn release_chunk(&mut self, cx: i32, cz: i32) {
        self.world.release(cx, cz);
    }

    #[wasm_bindgen(js_name = tripMarkers)]
    pub fn trip_markers(&self) -> Result<String, JsValue> {
        serialize_trip_markers(&self.world)
    }

    #[wasm_bindgen(js_name = restoreTripMarkers)]
    pub fn restore_trip_markers(&mut self, markers: &str) -> Result<(), JsValue> {
        restore_trip_markers(&mut self.world, markers)
    }

    #[wasm_bindgen(js_name = placeTripMarker)]
    pub fn place_trip_marker(
        &mut self,
        x: i32,
        z: i32,
        kind: &str,
        size: u8,
    ) -> Result<Vec<i32>, JsValue> {
        place_trip_marker(&mut self.world, x, z, kind, size)
    }

    #[wasm_bindgen(js_name = removeTripMarker)]
    pub fn remove_trip_marker(&mut self, x: i32, z: i32) -> Result<Vec<i32>, JsValue> {
        self.world
            .remove_trip_marker(x, z)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = previewBuilding)]
    pub fn preview_building(
        &mut self,
        asset_id: &str,
        width: u8,
        depth: u8,
        x: i32,
        z: i32,
        rotation: u8,
    ) -> Result<i16, JsValue> {
        preview_building(&mut self.world, asset_id, width, depth, x, z, rotation)
    }

    #[wasm_bindgen(js_name = placeBuilding)]
    pub fn place_building(
        &mut self,
        asset_id: &str,
        width: u8,
        depth: u8,
        x: i32,
        z: i32,
        rotation: u8,
    ) -> Result<Vec<i32>, JsValue> {
        place_building(&mut self.world, asset_id, width, depth, x, z, rotation)
    }

    #[wasm_bindgen(js_name = removeBuilding)]
    pub fn remove_building(&mut self, x: i32, z: i32) -> Result<Vec<i32>, JsValue> {
        self.world
            .remove_building(x, z)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = takeZoneChanges)]
    pub fn take_zone_changes(&mut self) -> Vec<i32> {
        flatten_chunks(self.world.take_zone_changes())
    }

    #[wasm_bindgen(js_name = setZone)]
    pub fn set_zone(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        zone: &str,
        density: &str,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .set_zone((min_x, min_z), (max_x, max_z), zone, density)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = clearZone)]
    pub fn clear_zone(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .clear_zone((min_x, min_z), (max_x, max_z))
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = demolishArea)]
    pub fn demolish_area(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        layer: &str,
    ) -> Result<String, JsValue> {
        demolish_area(&mut self.world, min_x, min_z, max_x, max_z, layer)
    }

    #[wasm_bindgen(js_name = buildingOccupancyMask)]
    pub fn building_occupancy_mask(&mut self, cx: i32, cz: i32) -> Result<Vec<u8>, JsValue> {
        self.world
            .building_occupancy_mask(cx, cz)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = editTerrain)]
    #[allow(clippy::too_many_arguments)]
    pub fn edit_terrain(
        &mut self,
        operation: u8,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        amount: i16,
        sharp: bool,
    ) -> Result<Vec<i32>, JsValue> {
        let operation = match operation {
            0 => TerrainEditOperation::Raise,
            1 => TerrainEditOperation::Lower,
            2 => TerrainEditOperation::Flatten,
            3 => TerrainEditOperation::Smooth,
            _ => return Err(JsValue::from_str("unsupported terrain operation")),
        };
        let area = TileArea {
            min_x,
            min_z,
            max_x,
            max_z,
        };
        self.world
            .edit_terrain(operation, area, amount, sharp)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = paintSurface)]
    pub fn paint_surface(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        surface: u8,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .paint_surface(
                TileArea {
                    min_x,
                    min_z,
                    max_x,
                    max_z,
                },
                surface,
            )
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = paintWater)]
    pub fn paint_water(&mut self, tiles: Vec<i32>, add: bool) -> Result<Vec<i32>, JsValue> {
        if tiles.len() % 2 != 0 {
            return Err(JsValue::from_str("water tile coordinates must be pairs"));
        }
        let tiles: Vec<_> = tiles.chunks_exact(2).map(|p| (p[0], p[1])).collect();
        self.world
            .paint_water(&tiles, add)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = setEdgeOverride)]
    pub fn set_edge_override(
        &mut self,
        x: i32,
        z: i32,
        side: u8,
        wall_type: u8,
    ) -> Result<Vec<i32>, JsValue> {
        set_edge_override(&mut self.world, x, z, side, wall_type)
    }

    #[wasm_bindgen(js_name = buildRoads)]
    pub fn build_roads(&mut self, tiles: Vec<i32>, base_height: i16) -> Result<Vec<i32>, JsValue> {
        if tiles.len() % 2 != 0 {
            return Err(JsValue::from_str("road tile coordinates must be pairs"));
        }
        let tiles: Vec<(i32, i32, i16)> = tiles
            .chunks_exact(2)
            .map(|pair| (pair[0], pair[1], base_height))
            .collect();
        self.world
            .build_roads(&tiles)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = laneGraph)]
    pub fn lane_graph(
        &mut self,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
    ) -> Result<String, JsValue> {
        lane_graph_json(&mut self.world, min_x, min_z, max_x, max_z)
    }

    #[wasm_bindgen(js_name = placeRoadPieces)]
    pub fn place_road_pieces(&mut self, placements: &str) -> Result<Vec<i32>, JsValue> {
        place_named_roads(&mut self.world, placements)
    }

    #[wasm_bindgen(js_name = placeRoadTemplate)]
    pub fn place_road_template(
        &mut self,
        placements: &str,
        origin_x: i32,
        origin_z: i32,
    ) -> Result<Vec<i32>, JsValue> {
        place_road_template(&mut self.world, placements, origin_x, origin_z)
    }

    #[wasm_bindgen(js_name = previewRoad)]
    pub fn preview_road(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        height_mode: &str,
        level: f64,
    ) -> Result<String, JsValue> {
        preview_road_path(&mut self.world, path, profile, height_mode, level)
    }

    #[wasm_bindgen(js_name = buildRoadPath)]
    pub fn build_road_path(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        height_mode: &str,
        level: f64,
    ) -> Result<Vec<i32>, JsValue> {
        build_road_path(&mut self.world, path, profile, height_mode, level)
    }

    #[wasm_bindgen(js_name = previewRoadLevels)]
    pub fn preview_road_levels(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        start_level: i32,
        end_level: i32,
        constant_height: bool,
        join: bool,
    ) -> Result<String, JsValue> {
        preview_road_levels(
            &mut self.world,
            path,
            profile,
            start_level,
            end_level,
            constant_height,
            join,
        )
    }

    /// Builds roads one after another in a single call, sharing the planner cache.
    #[wasm_bindgen(js_name = buildRoadPathsBatch)]
    pub fn build_road_paths_batch(&mut self, roads_json: &str) -> Result<Vec<i32>, JsValue> {
        build_road_paths_batch(&mut self.world, roads_json)
    }

    #[wasm_bindgen(js_name = buildRoadPathLevels)]
    pub fn build_road_path_levels(
        &mut self,
        path: Vec<i32>,
        profile: &str,
        start_level: i32,
        end_level: i32,
        constant_height: bool,
        join: bool,
    ) -> Result<Vec<i32>, JsValue> {
        build_road_path_levels(
            &mut self.world,
            path,
            profile,
            start_level,
            end_level,
            constant_height,
            join,
        )
    }

    #[wasm_bindgen(js_name = roadRulers)]
    #[allow(clippy::too_many_arguments)]
    pub fn road_rulers(
        &mut self,
        start_x: i32,
        start_z: i32,
        profile: &str,
        start_level: i32,
        end_level: i32,
        constant_height: bool,
        join: bool,
    ) -> Result<String, JsValue> {
        road_rulers(
            &mut self.world,
            start_x,
            start_z,
            profile,
            road_level_options(start_level, end_level, constant_height, join),
        )
    }

    #[wasm_bindgen(js_name = getIntersection)]
    pub fn get_intersection(&mut self, x: i32, z: i32) -> Result<String, JsValue> {
        let info = self
            .world
            .intersection_info(x, z)
            .map_err(wasm_world_error)?;
        serde_json::to_string(&info)
            .map_err(|error| JsValue::from_str(&format!("invalid intersection info: {error}")))
    }

    #[wasm_bindgen(js_name = setIntersectionCrosswalks)]
    pub fn set_intersection_crosswalks(
        &mut self,
        x: i32,
        z: i32,
        crosswalks: bool,
    ) -> Result<Vec<i32>, JsValue> {
        self.world
            .set_intersection_crosswalks(x, z, crosswalks)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = removeRoads)]
    pub fn remove_roads(
        &mut self,
        tiles: Vec<i32>,
        under_bridge: bool,
        triangle: &str,
    ) -> Result<Vec<i32>, JsValue> {
        remove_roads_at_tiles(&mut self.world, tiles, under_bridge, triangle)
    }

    #[wasm_bindgen(js_name = setRoadOneway)]
    pub fn set_road_oneway(
        &mut self,
        tiles: Vec<i32>,
        base_height: i16,
        reversed: bool,
    ) -> Result<Vec<i32>, JsValue> {
        if tiles.len() % 2 != 0 {
            return Err(JsValue::from_str("road tile coordinates must be pairs"));
        }
        let tiles: Vec<(i32, i32)> = tiles
            .chunks_exact(2)
            .map(|pair| (pair[0], pair[1]))
            .collect();
        self.world
            .set_road_oneway(&tiles, base_height, reversed)
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = setRoadOnewayAtTiles)]
    pub fn set_road_oneway_at_tiles(
        &mut self,
        tiles: Vec<i32>,
        reversed: bool,
        under_bridge: bool,
        triangle: &str,
    ) -> Result<Vec<i32>, JsValue> {
        set_oneway_at_tiles(&mut self.world, tiles, reversed, under_bridge, triangle)
    }

    #[wasm_bindgen(js_name = canUndo)]
    pub fn can_undo(&self) -> bool {
        self.world.can_undo()
    }

    #[wasm_bindgen(js_name = canRedo)]
    pub fn can_redo(&self) -> bool {
        self.world.can_redo()
    }

    pub fn undo(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .undo()
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    pub fn redo(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .redo()
            .map(flatten_chunks)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = undoWithKinds)]
    pub fn undo_with_kinds(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .undo_detailed()
            .map(flatten_history)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = redoWithKinds)]
    pub fn redo_with_kinds(&mut self) -> Result<Vec<i32>, JsValue> {
        self.world
            .redo_detailed()
            .map(flatten_history)
            .map_err(wasm_world_error)
    }

    #[wasm_bindgen(js_name = modifiedChunks)]
    pub fn modified_chunks(&self) -> Vec<i32> {
        self.persisted_modified_chunks()
            .into_iter()
            .flat_map(|(cx, cz, _)| [cx, cz])
            .collect()
    }

    fn persisted_modified_chunks(&self) -> Vec<(i32, i32, Vec<u8>)> {
        self.world
            .modified_chunks()
            .into_iter()
            .filter(|(cx, cz, _)| self.playable_bounds.contains_chunk(*cx, *cz))
            .collect()
    }
}

struct MissingRenderChunk;

impl ChunkSource for MissingRenderChunk {
    fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
        Err(WorldError::Source(format!(
            "render chunk ({cx}, {cz}) is missing"
        )))
    }
}

#[wasm_bindgen]
pub struct WaterRenderWorld {
    world: ChunkWorld<MissingRenderChunk>,
    building_masks: std::collections::BTreeMap<(i32, i32), [u8; world_format::WATER_MASK_BYTES]>,
}

#[wasm_bindgen]
impl WaterRenderWorld {
    #[wasm_bindgen(constructor)]
    pub fn new(min_x: i32, min_z: i32, max_x: i32, max_z: i32) -> Result<Self, JsValue> {
        let bounds = WorldBounds {
            min_x,
            min_z,
            max_x,
            max_z,
        };
        let world = ChunkWorld::new(bounds, MissingRenderChunk)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Self {
            world,
            building_masks: std::collections::BTreeMap::new(),
        })
    }

    #[wasm_bindgen(js_name = storeChunk)]
    pub fn store_chunk(
        &mut self,
        cx: i32,
        cz: i32,
        data: Vec<u8>,
        building_mask: Vec<u8>,
    ) -> Result<(), JsValue> {
        let building_mask = building_mask
            .try_into()
            .map_err(|_| JsValue::from_str("invalid building occupancy mask"))?;
        self.world
            .put(cx, cz, data)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.building_masks.insert((cx, cz), building_mask);
        Ok(())
    }

    #[wasm_bindgen(js_name = removeChunk)]
    pub fn remove_chunk(&mut self, cx: i32, cz: i32) -> Result<(), JsValue> {
        let key = (cx, cz);
        if self.world.modified.remove(&key).is_none() {
            return Err(JsValue::from_str("render chunk is not stored"));
        }
        self.world.resident.remove(&key);
        self.building_masks.remove(&key);
        Ok(())
    }

    #[wasm_bindgen(js_name = getWaterChunk)]
    pub fn get_water_chunk(&mut self, cx: i32, cz: i32) -> Result<Vec<i32>, JsValue> {
        let tiles = self
            .world
            .water_render_tiles(cx, cz)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        let mut result = Vec::new();
        for (x, z, tile) in tiles {
            let data = flatten_water_tile(tile);
            result.extend([x, z, data.len() as i32]);
            result.extend(data);
        }
        Ok(result)
    }

    #[wasm_bindgen(js_name = getBridgeParts)]
    pub fn get_bridge_parts(&mut self, cx: i32, cz: i32) -> Result<String, JsValue> {
        let side = world_format::CHUNK_SIDE as i32;
        let masks = &self.building_masks;
        let parts = self
            .world
            .bridge_render_parts_with_occupancy(cx, cz, |_, (x, z)| {
                let key = (x.div_euclid(side), z.div_euclid(side));
                let Some(mask) = masks.get(&key) else {
                    // Pierce only tiles whose chunks (including their terrain) are available.
                    return Ok(true);
                };
                let offset = (z.rem_euclid(side) * side + x.rem_euclid(side)) as usize;
                let bits = u8::BITS as usize;
                Ok(mask[offset / bits] & (1 << (offset % bits)) != 0)
            })
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serde_json::to_string(&parts).map_err(|error| JsValue::from_str(&error.to_string()))
    }
}

#[wasm_bindgen(start)]
pub fn initialize() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[wasm_bindgen(js_name = echoBuffer)]
pub fn echo_buffer(buffer: Vec<u8>) -> Vec<u8> {
    buffer
}

#[wasm_bindgen(js_name = createFlatChunk)]
pub fn create_flat_chunk() -> Vec<u8> {
    TerrainChunk::default()
        .encoded()
        .expect("a default chunk must always be encodable")
}

#[wasm_bindgen(js_name = decodeTerrainHeights)]
pub fn decode_terrain_heights(encoded: Vec<u8>) -> Result<Vec<i16>, JsValue> {
    let chunk = decode_terrain_chunk(encoded)?;
    Ok(chunk.data().heights.to_vec())
}

#[wasm_bindgen(js_name = decodeTerrainSurfaces)]
pub fn decode_terrain_surfaces(encoded: Vec<u8>) -> Result<Vec<u8>, JsValue> {
    let chunk = decode_terrain_chunk(encoded)?;
    Ok(chunk.data().surface.to_vec())
}

#[wasm_bindgen(js_name = decodeVegetationSuppression)]
pub fn decode_vegetation_suppression(encoded: Vec<u8>) -> Result<Vec<u8>, JsValue> {
    let chunk = world_format::decode_chunk(&encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    Ok(chunk.vegetation_suppression.to_vec())
}

#[wasm_bindgen(js_name = decodeZones)]
pub fn decode_zones(encoded: Vec<u8>) -> Result<Vec<u8>, JsValue> {
    let chunk = world_format::decode_chunk(&encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    match world_format::decode_zones_section(&chunk.zones) {
        Ok(world_format::ZoneSection::V1(codes)) => Ok(codes.to_vec()),
        Ok(world_format::ZoneSection::Unknown(_)) => {
            Err(JsValue::from_str("unsupported_zones_version"))
        }
        Err(error) => Err(JsValue::from_str(&error.to_string())),
    }
}

#[wasm_bindgen(js_name = decodeTerrainWallMetadata)]
pub fn decode_terrain_wall_metadata(encoded: Vec<u8>) -> Result<Vec<i32>, JsValue> {
    let chunk = decode_terrain_chunk(encoded)?;
    let data = chunk.data();
    let mut result: Vec<i32> = data.edges.iter().map(|&value| i32::from(value)).collect();
    result.extend(data.water_mask.iter().map(|&value| i32::from(value)));
    result.push(data.edge_overrides.len() as i32);
    for entry in &data.edge_overrides {
        result.extend([
            i32::from(entry.tile_index),
            entry.side as i32,
            entry.wall_type as i32,
        ]);
    }
    Ok(result)
}

#[wasm_bindgen(js_name = decodeRoadRenderTiles)]
pub fn decode_road_render_tiles(cx: i32, cz: i32, encoded: Vec<u8>) -> Result<Vec<i32>, JsValue> {
    let tiles = roads::render_road_tiles(cx, cz, &encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    Ok(tiles.into_iter().flat_map(|(x, z)| [x, z]).collect())
}

#[wasm_bindgen(js_name = decodeRoadRenderPieces)]
pub fn decode_road_render_pieces(cx: i32, cz: i32, encoded: Vec<u8>) -> Result<String, JsValue> {
    let pieces = roads::render_road_placements(cx, cz, &encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    serde_json::to_string(&pieces)
        .map_err(|error| JsValue::from_str(&format!("invalid road render data: {error}")))
}

#[wasm_bindgen(js_name = roadRenderMergeSeams)]
pub fn road_render_merge_seams(placements: &str) -> Result<String, JsValue> {
    let placements: Vec<roads::RoadRenderPlacement> = serde_json::from_str(placements)
        .map_err(|error| JsValue::from_str(&format!("invalid road render data: {error}")))?;
    let seams = roads::render_road_merge_seams(&placements)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    serde_json::to_string(&seams)
        .map_err(|error| JsValue::from_str(&format!("invalid road merge data: {error}")))
}

#[wasm_bindgen(js_name = roadRenderLaneLayouts)]
pub fn road_render_lane_layouts(placements: &str) -> Result<String, JsValue> {
    let placements: Vec<roads::RoadRenderPlacement> = serde_json::from_str(placements)
        .map_err(|error| JsValue::from_str(&format!("invalid road render data: {error}")))?;
    let layouts = roads::render_road_lane_layouts(&placements)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    serde_json::to_string(&layouts)
        .map_err(|error| JsValue::from_str(&format!("invalid road layout data: {error}")))
}

fn decode_terrain_chunk(encoded: Vec<u8>) -> Result<TerrainChunk, JsValue> {
    let data = world_format::decode_chunk(&encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    TerrainChunk::from_chunk_data(data).map_err(|error| JsValue::from_str(&format!("{error:?}")))
}

#[cfg(test)]
mod tests {
    use super::{
        constants, core_version, decode_terrain_surfaces, decode_terrain_wall_metadata,
        echo_buffer, EdgeSide, EdgeWallType, FlatWorld, GeneratedWorld,
    };

    #[test]
    fn marker_edits_and_history_preserve_running_transit_frames() {
        let mut world = GeneratedWorld::new("42", "river-valley", -64, -64, 63, 63, 0).unwrap();
        world.rebuild_transit().unwrap();
        let regions: Vec<_> = (-2..=1)
            .flat_map(|x| (-2..=1).flat_map(move |z| [x, z]))
            .collect();
        world.transit_frame(1.05, 0.0, 0.0, &regions).unwrap();
        let before = world.transit.as_ref().unwrap();
        assert!(before.active_count() > 0);
        let hash = before.state_hash();
        let frame = before.interpolated_frame().unwrap();
        let time = before.game_time_seconds();

        for edit in 0..4 {
            match edit {
                0 => {
                    world.place_trip_marker(0, 0, "home", 1).unwrap();
                }
                1 => {
                    world.undo_with_kinds().unwrap();
                }
                2 => {
                    world.redo_with_kinds().unwrap();
                }
                _ => {
                    world.remove_trip_marker(0, 0).unwrap();
                }
            }
            world.rebuild_transit().unwrap();
            let after = world.transit.as_ref().unwrap();
            assert_eq!(after.state_hash(), hash);
            assert_eq!(after.interpolated_frame().unwrap(), frame);
            assert_eq!(after.game_time_seconds(), time);
        }
    }

    #[test]
    fn road_batch_matches_separate_builds() {
        let roads = [
            ([-40, -40, -40, 40], "street"),
            ([-32, -40, -32, 40], "transit"),
            ([-48, -24, 40, -24], "street"),
            ([-48, -16, 40, -16], "transit"),
            ([-48, 8, 40, 8], "street"),
        ];
        let mut separate = GeneratedWorld::new("42", "bench_plateau", -64, -64, 63, 63, 0).unwrap();
        let mut changed = std::collections::BTreeSet::new();
        for (path, profile) in roads {
            let chunks = separate
                .build_road_path_levels(path.to_vec(), profile, 0, 0, false, true)
                .unwrap();
            changed.extend(chunks.chunks(2).map(|key| (key[0], key[1])));
        }
        let mut batched = GeneratedWorld::new("42", "bench_plateau", -64, -64, 63, 63, 0).unwrap();
        let json = roads
            .iter()
            .map(|(path, profile)| {
                format!(
                    r#"{{"path":{path:?},"profile":"{profile}","startLevel":0,"endLevel":0,"constantHeight":false,"join":true}}"#
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let batch_changed = batched
            .build_road_paths_batch(&format!("[{json}]"))
            .unwrap();
        assert_eq!(
            batch_changed
                .chunks(2)
                .map(|key| (key[0], key[1]))
                .collect::<Vec<_>>(),
            changed.into_iter().collect::<Vec<_>>()
        );
        assert_eq!(
            batched.persisted_modified_chunks(),
            separate.persisted_modified_chunks()
        );
    }

    /// Startup profile of the 256 traffic benchmark city: `cargo test --release --lib
    /// profile_bench_256 -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn profile_bench_256() {
        let now = std::time::Instant::now;
        let t = now();
        let mut world =
            GeneratedWorld::new("42", "bench_plateau", -128, -128, 127, 127, 0).unwrap();
        eprintln!("create {:?}", t.elapsed());
        let (min, max) = (-124, 123);
        let t = now();
        let mut items = Vec::new();
        for axis in 0..2 {
            let mut c = min;
            while c <= max {
                let arterial = ((c - min) / 8) % 4 == 0;
                let path = if axis == 0 {
                    [c, min, c, max]
                } else {
                    [min, c, max, c]
                };
                let profile = if arterial { "transit" } else { "street" };
                items.push(format!(r#"{{"path":{path:?},"profile":"{profile}","startLevel":0,"endLevel":0,"constantHeight":false,"join":true}}"#));
                c += 8;
            }
        }
        items.push(format!(r#"{{"path":[{min},0,{max},0],"profile":"highway","startLevel":1,"endLevel":1,"constantHeight":false,"join":true}}"#));
        world
            .build_road_paths_batch(&format!("[{}]", items.join(",")))
            .unwrap();
        eprintln!("roads {:?}", t.elapsed());
        let t = now();
        let mut n = 0;
        let mut z = min + 4;
        while z < max && n < 955 {
            let mut x = min;
            while x + 4 < max && n < 955 {
                if z != 0 {
                    world
                        .place_trip_marker(
                            x + 1,
                            z,
                            ["home", "work", "shop", "depot"][n % 4],
                            1 + (n % 4) as u8,
                        )
                        .unwrap();
                    n += 1;
                }
                x += 8;
            }
            z += 8;
        }
        eprintln!("markers {n} {:?}", t.elapsed());
        let t = now();
        world.rebuild_transit().unwrap();
        eprintln!(
            "rebuild {:?} {:?}",
            t.elapsed(),
            world.transit_graph_build_ms()
        );
        let regions: Vec<_> = (-2..=1)
            .flat_map(|x| (-2..=1).flat_map(move |z| [x, z]))
            .collect();
        let t = now();
        world.transit_frame(0.0, 0.0, 0.0, &regions).unwrap();
        eprintln!("frame {:?}", t.elapsed());
    }

    #[test]
    fn exports_package_version() {
        assert_eq!(core_version(), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn echoes_transferred_buffer_contents() {
        assert_eq!(echo_buffer(vec![0, 1, 255]), vec![0, 1, 255]);
    }

    #[test]
    fn generated_world_restores_chunks_deterministically() {
        let mut world = GeneratedWorld::new("42", "plain", -64, -64, 63, 63, 0).unwrap();
        let first = world.get_chunk(0, 0).unwrap();
        world.release_chunk(0, 0);
        let restored = world.get_chunk(0, 0).unwrap();
        assert_eq!(first, restored);

        let saved_chunks = world.persisted_modified_chunks();
        assert!(!saved_chunks.is_empty());
        assert!(world.world.modified_chunks().len() > saved_chunks.len());
        assert!(saved_chunks
            .iter()
            .all(|(cx, cz, _)| world.playable_bounds.contains_chunk(*cx, *cz)));
        let gates = world.world.regional_gate_roads().unwrap();
        let mut loaded = GeneratedWorld::from_save("42", "plain", -64, -64, 63, 63, 0).unwrap();
        for (cx, cz, bytes) in &saved_chunks {
            loaded.put_chunk(*cx, *cz, bytes.clone()).unwrap();
        }
        assert_eq!(loaded.persisted_modified_chunks(), saved_chunks);
        assert_eq!(loaded.world.regional_gate_roads().unwrap(), gates);

        let ring = world.playable_bounds.with_fog_ring().unwrap();
        let ring_chunk = (ring.min_x.div_euclid(world_format::CHUNK_SIDE as i32), 0);
        assert_eq!(
            world.get_chunk(ring_chunk.0, ring_chunk.1).unwrap(),
            loaded.get_chunk(ring_chunk.0, ring_chunk.1).unwrap()
        );

        let gates = world.world.regional_gates(42).unwrap();
        assert!(gates.iter().all(|gate| {
            gate.roads.iter().any(|road| {
                road.x < world.playable_bounds.min_x
                    || road.x > world.playable_bounds.max_x
                    || road.z < world.playable_bounds.min_z
                    || road.z > world.playable_bounds.max_z
            })
        }));
    }

    #[test]
    fn saved_worlds_rebuild_ring_highways_but_islands_remain_unchanged() {
        let mut world = GeneratedWorld::from_save("42", "plain", -64, -64, 63, 63, 0).unwrap();
        let timings = world.world_create_phase_ms();
        assert_eq!(timings.len(), 2);
        assert!(timings.iter().all(|ms| ms.is_finite() && *ms >= 0.0));
        assert!(!world.persisted_modified_chunks().is_empty());
        assert!(!world.world.modified_chunks().is_empty());
        assert!(!world.world.regional_gate_roads().unwrap().is_empty());

        let mut islands = GeneratedWorld::from_save("42", "islands", -64, -64, 63, 63, 0).unwrap();
        assert_eq!(islands.world_create_phase_ms()[1], 0.0);
        assert!(islands.world.modified_chunks().is_empty());
        let mut chunk = world_format::decode_chunk(&islands.get_chunk(0, 0).unwrap()).unwrap();
        chunk.vegetation_suppression[0] |= 1;
        let saved = world_format::encode_chunk(&chunk).unwrap();
        islands.put_chunk(0, 0, saved.clone()).unwrap();
        islands.release_chunk(0, 0);
        assert_eq!(islands.get_chunk(0, 0).unwrap(), saved);
        assert_eq!(islands.world.modified_chunks(), vec![(0, 0, saved)]);
    }

    #[test]
    fn decodes_surface_ids_from_a_chunk() {
        let mut data = world_format::ChunkData::default();
        data.surface[0] = 3;
        let encoded = world_format::encode_chunk(&data).expect("encode chunk");
        assert_eq!(
            decode_terrain_surfaces(encoded).expect("decode surfaces")[0],
            3
        );
    }

    #[test]
    fn decodes_wall_flags_water_and_overrides_together() {
        let mut data = world_format::ChunkData::default();
        data.edges[0] = (constants::terrain::EDGE_CLIFF as u8)
            << (constants::edge::NORTH as usize * constants::terrain::EDGE_BITS_PER_SIDE as usize);
        data.water_mask[0] = 1;
        data.edge_overrides.push(world_format::EdgeOverride {
            tile_index: 0,
            side: EdgeSide::North,
            wall_type: EdgeWallType::Quay,
        });
        let encoded = world_format::encode_chunk(&data).expect("encode chunk");
        let metadata = decode_terrain_wall_metadata(encoded).expect("decode wall metadata");
        let mask_bytes = data.water_mask.len();
        assert_eq!(metadata[0], i32::from(data.edges[0]));
        assert_eq!(metadata[data.edges.len()], i32::from(data.water_mask[0]));
        assert_eq!(metadata[data.edges.len() + mask_bytes], 1);
        assert_eq!(
            &metadata[data.edges.len() + mask_bytes + 1..],
            &[0, constants::edge::NORTH, constants::edge::OVERRIDE_QUAY,]
        );
    }

    #[test]
    fn wasm_water_tile_exports_dry_and_wet_data() {
        let mut world = FlatWorld::new(-8, -8, 8, 8).unwrap();
        assert!(world.get_water_tile(0, 0).unwrap().is_empty());
        world.paint_water(vec![0, 0], true).unwrap();
        assert_eq!(
            world.get_water_tile(0, 0).unwrap(),
            vec![0, 0, 0, 1, 0, 0, 0, 0, 0]
        );
    }
}
