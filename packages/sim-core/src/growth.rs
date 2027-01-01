//! Automatic zone growth: game catalog, step clock, chunk updates and history interplay.
//!
//! The lot search itself lives in `growth_plan`; it runs on a snapshot of the modified chunks
//! in bounded units, so the result does not depend on the speed of the device.
// spec: 17#рост, 17#украшения-остатков

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;
use world_format::{
    decode_buildings_section, decode_chunk, decode_zones_section, encode_buildings_section,
    encode_chunk, BuildingInstance, BuildingSection, ChunkData, TripMarker, ZoneSection,
    CHUNK_SIDE,
};

use crate::buildings::PlacedBuilding;
use crate::constants::{terrain, zone_growth};
use crate::growth_plan::{footprint, Balance, Cell, Grid, Mode, Occupant, Plan, Planner};
use crate::roads::chunk_road_tiles;
use crate::terrain_edit::ChunkEdit;
use crate::world::{ChunkSource, ChunkWorld, WorldError};

const SIDE: i32 = CHUNK_SIDE as i32;
type Key = (i32, i32);

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum ZoneKind {
    Residential,
    Commercial,
    Office,
    Industrial,
    Logistics,
    Mixed,
}

/// Catalog record the game passes to the core at world start.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GrowthAsset {
    pub id: String,
    pub category: String,
    pub footprint: [u8; 2],
    pub growable: bool,
    pub approved: bool,
    /// Accepted income levels; an omitted list accepts every income.
    pub income: Vec<String>,
    pub residents: u32,
    pub jobs: u32,
    pub students: u32,
    /// Resolved catalog profile that makes the building a source of trips.
    pub trip_profile: TripProfile,
    pub decor: Option<Decor>,
    /// Resident places per income (`low`, `medium`, `high`).
    pub homes_by_income: Option<[u32; 3]>,
    /// Workplaces per income level.
    pub jobs_by_income: Option<[u32; 3]>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct TripProfile {
    pub residents: u32,
    pub jobs: u32,
    pub visitors: u32,
    pub freight: u32,
    /// Shares of `car_a`, `car_b`, `truck` and `bus`.
    pub vehicle_mix: Option<BTreeMap<String, f64>>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Decor {
    pub radius_tiles: i32,
    pub strength: f64,
}

impl TripProfile {
    /// The catalog mix in vehicle type order; `None` keeps the passenger default.
    pub(crate) fn vehicle_mix(&self) -> Option<[f64; 4]> {
        let mix = self.vehicle_mix.as_ref()?;
        let shares = ["car_a", "car_b", "truck", "bus"]
            .map(|name| mix.get(name).copied().unwrap_or(0.0).max(0.0));
        let total: f64 = shares.iter().sum();
        (total > 0.0 && total.is_finite()).then(|| shares.map(|share| share / total))
    }
}

impl GrowthAsset {
    pub(crate) fn study_level(&self) -> Option<usize> {
        match self.category.as_str() {
            "civic/education/school" => Some(0),
            "civic/education/college" => Some(1),
            "civic/education/university" => Some(2),
            _ => None,
        }
    }

    pub(crate) fn shop_places(&self) -> u32 {
        match self.category_zone() {
            Some((ZoneKind::Commercial | ZoneKind::Mixed, _)) => self.trip_profile.visitors,
            _ => 0,
        }
    }

    /// Resident capacity per income; a catalog without levels houses the middle income.
    pub(crate) fn homes(&self) -> [u32; 3] {
        self.homes_by_income
            .filter(|levels| *levels != [0; 3])
            .unwrap_or([0, self.trip_profile.residents, 0])
    }

    pub(crate) fn workplaces(&self) -> [u32; 3] {
        self.jobs_by_income
            .filter(|levels| *levels != [0; 3])
            .unwrap_or([0, self.trip_profile.jobs, 0])
    }

    pub(crate) fn oriented(&self, rotation: u8) -> (i32, i32) {
        let (width, depth) = (i32::from(self.footprint[0]), i32::from(self.footprint[1]));
        if rotation % 2 == 0 {
            (width, depth)
        } else {
            (depth, width)
        }
    }

    fn is_filler(&self) -> bool {
        self.category.starts_with("filler/")
    }

    /// Zone kind and density level of a building the game may construct.
    pub(crate) fn building_zone(&self) -> Option<(ZoneKind, u8)> {
        if !self.growable || !self.approved {
            return None;
        }
        self.category_zone()
    }

    /// Zone classification also applies to manually placed, non-growable assets.
    pub(crate) fn category_zone(&self) -> Option<(ZoneKind, u8)> {
        Some(match self.category.as_str() {
            "residential/low" => (ZoneKind::Residential, 0),
            "residential/medium" => (ZoneKind::Residential, 1),
            "residential/high" => (ZoneKind::Residential, 2),
            "commercial/low" => (ZoneKind::Commercial, 0),
            "commercial/high" => (ZoneKind::Commercial, 2),
            "office/low" => (ZoneKind::Office, 0),
            "office/high" => (ZoneKind::Office, 2),
            "industrial/light" => (ZoneKind::Industrial, 0),
            "industrial/heavy" => (ZoneKind::Industrial, 2),
            "logistics" => (ZoneKind::Logistics, 0),
            "mixed" => (ZoneKind::Mixed, 0),
            _ => return None,
        })
    }

    /// Whether this is a filler of the zone kind.
    pub(crate) fn fills(&self, kind: ZoneKind) -> bool {
        let Some(name) = self.category.strip_prefix("filler/") else {
            return false;
        };
        self.approved
            && match kind {
                ZoneKind::Residential => name == "residential",
                ZoneKind::Commercial => name == "commercial",
                ZoneKind::Office => name == "office",
                ZoneKind::Industrial => name == "industrial",
                ZoneKind::Logistics => name == "logistics",
                ZoneKind::Mixed => matches!(name, "mixed" | "residential" | "commercial"),
            }
    }
}

/// Parsed view of one modified chunk, reused while its bytes stay the same.
struct Parsed {
    bytes: Vec<u8>,
    /// Road tiles and whether lots may use that road to get out.
    roads: Vec<(Key, bool)>,
    buildings: Vec<PlacedBuilding>,
    /// Zoned tiles of the chunk.
    cells: Vec<(Key, Cell)>,
}

struct Task {
    revision: u64,
    mode: Mode,
    pending: Vec<Key>,
    grid: Option<Grid>,
    plan: Option<Box<Plan>>,
}

#[derive(Default)]
pub(crate) struct Growth {
    /// Sorted by id.
    assets: Vec<GrowthAsset>,
    seed: u64,
    /// Number of applied growth steps.
    step: u64,
    due: u64,
    accumulator: f64,
    state: GrowthHistoryState,
    parsed: BTreeMap<Key, Parsed>,
    task: Option<Task>,
    /// Catalog hash of the save while the rearrangement it requires is pending.
    rearrange_from: Option<String>,
}

/// Part of the growth state that a rejected player edit must restore.
#[derive(Clone, Default)]
pub(crate) struct GrowthHistoryState {
    /// Tile to the first step allowed to build on it again.
    cooldown: BTreeMap<Key, u64>,
    /// Step that built this lot, including fillers.
    born: BTreeMap<Key, u64>,
    /// Continuous eligibility since a given step, per origin and target density.
    since: BTreeMap<(Key, u8), u64>,
    /// Player-changed zone codes under existing automatic buildings.
    rezoned: BTreeMap<Key, u8>,
    /// Chunks whose buildings changed outside the player's own edits.
    changed: BTreeSet<Key>,
}

fn invalid(error: impl std::fmt::Display) -> WorldError {
    WorldError::InvalidChunk(error.to_string())
}

fn chunk_of((x, z): Key) -> Key {
    (x.div_euclid(SIDE), z.div_euclid(SIDE))
}

fn tile_bit((x, z): Key) -> (usize, u8) {
    let index = (z.rem_euclid(SIDE) * SIDE + x.rem_euclid(SIDE)) as usize;
    (index / 8, 1 << (index % 8))
}

pub(crate) fn instances(
    cx: i32,
    cz: i32,
    data: &ChunkData,
) -> Result<Vec<PlacedBuilding>, WorldError> {
    let BuildingSection::V1 { ids, instances } =
        decode_buildings_section(&data.buildings).map_err(invalid)?
    else {
        return Ok(Vec::new());
    };
    Ok(instances
        .into_iter()
        .map(|instance| PlacedBuilding {
            asset_id: ids[usize::from(instance.id_index)].clone(),
            origin: (
                cx * SIDE + i32::from(instance.x),
                cz * SIDE + i32::from(instance.z),
            ),
            size: (instance.width, instance.depth),
            rotation: instance.rotation,
            base_height: instance.base_height,
            flags: instance.flags,
        })
        .collect())
}

fn write_instances(data: &mut ChunkData, buildings: &[PlacedBuilding]) -> Result<(), WorldError> {
    let mut ids = Vec::<String>::new();
    let mut instances = Vec::with_capacity(buildings.len());
    for placed in buildings {
        let id_index = match ids.iter().position(|id| *id == placed.asset_id) {
            Some(index) => index,
            None => {
                ids.push(placed.asset_id.clone());
                ids.len() - 1
            }
        };
        instances.push(BuildingInstance {
            id_index: u16::try_from(id_index).map_err(invalid)?,
            x: placed.origin.0.rem_euclid(SIDE) as u8,
            z: placed.origin.1.rem_euclid(SIDE) as u8,
            width: placed.size.0,
            depth: placed.size.1,
            rotation: placed.rotation,
            base_height: placed.base_height,
            flags: placed.flags,
        });
    }
    data.buildings =
        encode_buildings_section(&BuildingSection::V1 { ids, instances }).map_err(invalid)?;
    Ok(())
}

fn is_auto(placed: &PlacedBuilding) -> bool {
    placed.flags & crate::constants::building::AUTO_FLAG as u8 != 0
}

fn parse(cx: i32, cz: i32, bytes: &[u8]) -> Result<Parsed, WorldError> {
    let data = decode_chunk(bytes).map_err(invalid)?;
    let mut cells = Vec::new();
    if let ZoneSection::V1(codes) = decode_zones_section(&data.zones).map_err(invalid)? {
        for (index, &code) in codes.iter().enumerate() {
            if code == 0 {
                continue;
            }
            let corners = terrain::CORNERS_PER_TILE as usize;
            let heights = &data.heights[index * corners..(index + 1) * corners];
            cells.push((
                (
                    cx * SIDE + (index % CHUNK_SIDE) as i32,
                    cz * SIDE + (index / CHUNK_SIDE) as i32,
                ),
                Cell {
                    code,
                    blocked: data.water_mask[index / 8] & (1 << (index % 8)) != 0,
                    low: heights.iter().copied().min().unwrap_or_default(),
                    high: heights.iter().copied().max().unwrap_or_default(),
                },
            ));
        }
    }
    Ok(Parsed {
        bytes: bytes.to_vec(),
        roads: chunk_road_tiles(cx, cz, &data)?,
        buildings: instances(cx, cz, &data)?,
        cells,
    })
}

/// Merges a history step with buildings the game has added or removed since it was recorded.
///
/// `expected` is the state the step left behind and `target` the one it returns to.
pub(crate) fn reconcile_history(
    key: Key,
    current: &[u8],
    expected: &[u8],
    target: &[u8],
) -> Result<Vec<u8>, WorldError> {
    if current == expected {
        return Ok(target.to_vec());
    }
    let now = decode_chunk(current).map_err(invalid)?;
    let was = decode_chunk(expected).map_err(invalid)?;
    let mut data = decode_chunk(target).map_err(invalid)?;
    if now.buildings == was.buildings && now.vegetation_suppression == was.vegetation_suppression {
        return Ok(target.to_vec());
    }
    let (cx, cz) = key;
    let after = instances(cx, cz, &was)?;
    let before = instances(cx, cz, &data)?;
    let mut merged = instances(cx, cz, &now)?;
    merged.retain(|placed| !after.contains(placed) || before.contains(placed));
    for placed in &before {
        if !after.contains(placed) && !merged.contains(placed) {
            merged.push(placed.clone());
        }
    }
    write_instances(&mut data, &merged)?;
    for (bit, value) in data.vegetation_suppression.iter_mut().enumerate() {
        *value |= now.vegetation_suppression[bit] & !was.vegetation_suppression[bit];
    }
    encode_chunk(&data).map_err(invalid)
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn set_growth_catalog(&mut self, mut assets: Vec<GrowthAsset>) {
        assets.sort_by(|a, b| a.id.cmp(&b.id));
        assets.dedup_by(|a, b| a.id == b.id);
        self.growth.assets = assets;
        self.growth.task = None;
        self.trip_cache.get_mut().forget_sites();
    }

    pub(crate) fn growth_assets(&self) -> &[GrowthAsset] {
        &self.growth.assets
    }

    pub(crate) fn growth_asset(&self, id: &str) -> Option<&GrowthAsset> {
        let assets = &self.growth.assets;
        let index = assets.binary_search_by(|asset| asset.id.as_str().cmp(id));
        Some(&assets[index.ok()?])
    }

    pub fn set_growth_seed(&mut self, seed: u64) {
        self.growth.seed = seed;
    }

    /// Hash of the growable buildings; a different value in a save triggers rearrangement.
    pub fn growth_catalog_hash(&self) -> String {
        let mut hash = 0xcbf2_9ce4_8422_2325_u64;
        for asset in &self.growth.assets {
            if asset.building_zone().is_none() {
                continue;
            }
            let record = format!(
                "{}|{}|{}x{}|{}|{};",
                asset.id,
                asset.category,
                asset.footprint[0],
                asset.footprint[1],
                asset.residents,
                asset.jobs
            );
            for byte in record.bytes() {
                hash = (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3);
            }
        }
        format!("{hash:016x}")
    }

    /// Takes the hash stored in the loaded save.
    pub fn restore_growth_catalog_hash(&mut self, saved: Option<&str>) {
        self.growth.rearrange_from = saved
            .filter(|&hash| hash != self.growth_catalog_hash())
            .map(str::to_owned);
        self.growth.task = None;
    }

    /// Hash to store in the save: the old one until the rearrangement has been applied.
    pub fn saved_growth_catalog_hash(&self) -> String {
        self.growth
            .rearrange_from
            .clone()
            .unwrap_or_else(|| self.growth_catalog_hash())
    }

    /// Adds elapsed game time; growth does not advance while the game is paused.
    pub fn advance_growth(&mut self, seconds: f64) {
        if !seconds.is_finite() || seconds <= 0.0 || self.growth.assets.is_empty() {
            return;
        }
        let step = f64::from(zone_growth::STEP_SECONDS);
        self.growth.accumulator += seconds;
        while self.growth.accumulator >= step - 1e-9 {
            self.growth.accumulator -= step;
            self.growth.due += 1;
        }
    }

    pub fn has_growth_work(&self) -> bool {
        !self.growth.assets.is_empty()
            && (self.growth.due > 0 || self.growth.rearrange_from.is_some())
    }

    /// Performs one bounded unit of the current growth step; `false` when nothing is left to do.
    pub fn growth_work(&mut self) -> Result<bool, WorldError> {
        if !self.has_growth_work() {
            return Ok(false);
        }
        let mode = if self.growth.rearrange_from.is_some() {
            Mode::Rearrange
        } else {
            Mode::Step
        };
        let mut task = match self.growth.task.take() {
            Some(task) if task.revision == self.revision && task.mode == mode => task,
            _ => {
                let mut pending: Vec<Key> = self.modified.keys().copied().collect();
                pending.sort_unstable_by(|a, b| b.cmp(a));
                self.growth
                    .parsed
                    .retain(|key, _| self.modified.contains_key(key));
                Task {
                    revision: self.revision,
                    mode,
                    pending,
                    grid: None,
                    plan: None,
                }
            }
        };
        if let Some(key) = task.pending.pop() {
            let bytes = &self.modified[&key];
            if self
                .growth
                .parsed
                .get(&key)
                .is_none_or(|parsed| parsed.bytes != *bytes)
            {
                let parsed = parse(key.0, key.1, bytes)?;
                self.growth.parsed.insert(key, parsed);
            }
            self.growth.task = Some(task);
            return Ok(true);
        }
        if task.grid.is_none() && task.plan.is_none() {
            self.sync_population()?;
        }
        let planner = Planner {
            assets: &self.growth.assets,
            seed: self.growth.seed,
            step: self.growth.step + 1,
            cooldown: &self.growth.state.cooldown,
            born: &self.growth.state.born,
            since: &self.growth.state.since,
            rezoned: &self.growth.state.rezoned,
        };
        let done = match task.plan.as_mut() {
            Some(plan) => plan.work(&planner),
            // Collecting the grid and preparing the search are separate units.
            None => {
                match task.grid.take() {
                    Some(grid) => {
                        let mut plan = Plan::new(&planner, grid, task.mode);
                        plan.balance.city = self.city_summary().map(|city| city.demand);
                        task.plan = Some(Box::new(plan));
                    }
                    None => task.grid = Some(self.growth_grid(&planner)),
                }
                false
            }
        };
        if !done {
            self.growth.task = Some(task);
            return Ok(true);
        }
        let plan = task.plan.take().expect("plan was just finished");
        if !self.apply_growth(&plan)? {
            // Residents changed while this snapshot was being searched: retry the step.
            return Ok(true);
        }
        match task.mode {
            Mode::Rearrange => self.growth.rearrange_from = None,
            Mode::Step => {
                self.growth.state.since = plan.since;
                self.growth.due -= 1;
                self.growth.step += 1;
                let step = self.growth.step;
                self.growth.state.cooldown.retain(|_, until| *until > step);
            }
        }
        Ok(self.has_growth_work())
    }

    /// Advances by whole steps and computes them; used by tests and benchmarks.
    pub fn run_growth_steps(&mut self, steps: u32) -> Result<(), WorldError> {
        self.advance_growth(f64::from(zone_growth::STEP_SECONDS) * f64::from(steps));
        while self.growth_work()? {}
        Ok(())
    }

    fn growth_grid(&self, planner: &Planner) -> Grid {
        let mut grid = Grid::default();
        let mut covered = BTreeSet::new();
        for parsed in self.growth.parsed.values() {
            for &(tile, usable) in &parsed.roads {
                covered.insert(tile);
                if usable {
                    grid.roads.insert(tile);
                }
            }
        }
        for parsed in self.growth.parsed.values() {
            for &(tile, mut cell) in &parsed.cells {
                if self.require_editable_tile(tile.0, tile.1).is_err() {
                    continue;
                }
                cell.blocked |= covered.contains(&tile);
                grid.cells.insert(tile, cell);
            }
            for placed in &parsed.buildings {
                let filler = planner
                    .asset(&placed.asset_id)
                    .is_some_and(GrowthAsset::is_filler);
                if let Some(population) = &self.population {
                    grid.sites
                        .insert(placed.origin, population.growth_site(placed.origin));
                }
                grid.insert(Occupant {
                    auto: is_auto(placed),
                    filler,
                    placed: placed.clone(),
                });
            }
        }
        for marker in &self.markers {
            if let Some(cell) = grid.cells.get_mut(&(marker.x, marker.z)) {
                cell.blocked = true;
            }
        }
        grid
    }

    pub(crate) fn note_density_change(&mut self, tile: Key, code: u8) {
        self.growth.state.rezoned.insert(tile, code);
    }

    fn apply_growth(&mut self, plan: &Plan) -> Result<bool, WorldError> {
        let added: Vec<&PlacedBuilding> = plan
            .added
            .iter()
            .filter_map(|&index| plan.grid.buildings[index].as_ref())
            .map(|occupant| &occupant.placed)
            .collect();
        let removed: Vec<&PlacedBuilding> = plan
            .removed
            .iter()
            .map(|occupant| &occupant.placed)
            .collect();
        if let (Some(change), Some(population)) = (&plan.replacement, &self.population) {
            if !population.can_move(change) {
                return Ok(false);
            }
        }
        self.rewrite_buildings(&removed, &added)?;
        if let Some(change) = &plan.replacement {
            self.move_to_replacement(change)?;
        }
        for placed in &removed {
            self.growth.state.born.remove(&placed.origin);
            for tile in footprint(placed) {
                self.growth.state.rezoned.remove(&tile);
            }
        }
        for placed in added {
            self.growth
                .state
                .born
                .insert(placed.origin, self.growth.step + 1);
            for tile in footprint(placed) {
                self.growth.state.rezoned.remove(&tile);
            }
        }
        Ok(true)
    }

    /// Changes building instances and clears nature under new ones, without touching history.
    fn rewrite_buildings(
        &mut self,
        removed: &[&PlacedBuilding],
        added: &[&PlacedBuilding],
    ) -> Result<(), WorldError> {
        let mut chunks = BTreeSet::new();
        for placed in removed.iter().chain(added) {
            chunks.insert(chunk_of(placed.origin));
        }
        let mut suppress = BTreeMap::<Key, Vec<Key>>::new();
        for placed in added {
            for tile in footprint(placed) {
                suppress.entry(chunk_of(tile)).or_default().push(tile);
            }
        }
        chunks.extend(suppress.keys().copied());
        for (cx, cz) in chunks {
            let resident = self.is_resident(cx, cz);
            let bytes = self.get(cx, cz)?.to_vec();
            let mut data = decode_chunk(&bytes).map_err(invalid)?;
            let mut buildings = instances(cx, cz, &data)?;
            let count = buildings.len();
            buildings.retain(|placed| !removed.contains(&placed));
            let mut touched = buildings.len() != count;
            for &placed in added {
                if chunk_of(placed.origin) == (cx, cz) {
                    buildings.push(placed.clone());
                    touched = true;
                }
            }
            if touched {
                write_instances(&mut data, &buildings)?;
            }
            for &tile in suppress.get(&(cx, cz)).into_iter().flatten() {
                let (byte, bit) = tile_bit(tile);
                data.vegetation_suppression[byte] |= bit;
            }
            let after = encode_chunk(&data).map_err(invalid)?;
            if after != bytes {
                self.put(cx, cz, after)?;
            }
            if !resident {
                self.release(cx, cz);
            }
        }
        for placed in removed.iter().chain(added) {
            self.growth
                .state
                .changed
                .extend(footprint(placed).map(chunk_of));
        }
        Ok(())
    }

    /// Chunks whose buildings the game changed by itself since the last call.
    pub fn take_building_changes(&mut self) -> Vec<Key> {
        std::mem::take(&mut self.growth.state.changed)
            .into_iter()
            .collect()
    }

    pub(crate) fn growth_history_state(&self) -> GrowthHistoryState {
        self.growth.state.clone()
    }

    pub(crate) fn restore_growth_history_state(&mut self, state: GrowthHistoryState) {
        self.growth.state = state;
        self.growth.task = None;
    }

    /// A filler gives way to any construction of the player.
    pub(crate) fn is_filler(&self, placed: &PlacedBuilding) -> bool {
        is_auto(placed)
            && self
                .growth
                .assets
                .binary_search_by(|asset| asset.id.as_str().cmp(&placed.asset_id))
                .is_ok_and(|index| self.growth.assets[index].is_filler())
    }

    /// An automatic building removed by the player does not come back for a while.
    pub(crate) fn note_player_removal(&mut self, placed: &PlacedBuilding) {
        if !is_auto(placed) {
            return;
        }
        let until = self.growth.step
            + self.growth.due
            + (zone_growth::REGROW_COOLDOWN_SECONDS / zone_growth::STEP_SECONDS) as u64;
        for tile in footprint(placed) {
            self.growth.state.cooldown.insert(tile, until);
        }
        self.growth.state.born.remove(&placed.origin);
    }

    /// Demolishes automatic buildings on tiles that an edit (`before` → `after`) now needs.
    ///
    /// Player construction (`fillers_only`) only silently replaces fillers; undo and redo
    /// displace every automatic building.
    pub(crate) fn evict_automatic(
        &mut self,
        edits: &[ChunkEdit],
        markers: &[TripMarker],
        fillers_only: bool,
    ) -> Result<(), WorldError> {
        if self.growth.assets.is_empty() {
            return Ok(());
        }
        let mut required: BTreeSet<Key> =
            markers.iter().map(|marker| (marker.x, marker.z)).collect();
        let mut restored = Vec::new();
        for edit in edits {
            let before = decode_chunk(&edit.before).map_err(invalid)?;
            let after = decode_chunk(&edit.after).map_err(invalid)?;
            if before.roads != after.roads {
                let old: BTreeSet<_> = chunk_road_tiles(edit.cx, edit.cz, &before)?
                    .into_iter()
                    .map(|(tile, _)| tile)
                    .collect();
                required.extend(
                    chunk_road_tiles(edit.cx, edit.cz, &after)?
                        .into_iter()
                        .map(|(tile, _)| tile)
                        .filter(|tile| !old.contains(tile)),
                );
            }
            if before.water_mask != after.water_mask {
                for index in 0..CHUNK_SIDE * CHUNK_SIDE {
                    let bit = 1 << (index % 8);
                    if after.water_mask[index / 8] & bit != 0
                        && before.water_mask[index / 8] & bit == 0
                    {
                        required.insert((
                            edit.cx * SIDE + (index % CHUNK_SIDE) as i32,
                            edit.cz * SIDE + (index / CHUNK_SIDE) as i32,
                        ));
                    }
                }
            }
            if before.buildings != after.buildings {
                let old = instances(edit.cx, edit.cz, &before)?;
                for placed in instances(edit.cx, edit.cz, &after)? {
                    if !old.contains(&placed) {
                        required.extend(footprint(&placed));
                        restored.push(placed);
                    }
                }
            }
        }
        if required.is_empty() {
            return Ok(());
        }
        // Cooldown of a demolished building ends when it is brought back.
        for placed in &restored {
            for tile in footprint(placed) {
                self.growth.state.cooldown.remove(&tile);
            }
        }
        let reach = crate::constants::building::MAX_FOOTPRINT_TILES - 1;
        let mut origins = BTreeSet::new();
        for &(x, z) in &required {
            for cz in (z - reach).div_euclid(SIDE)..=z.div_euclid(SIDE) {
                for cx in (x - reach).div_euclid(SIDE)..=x.div_euclid(SIDE) {
                    origins.insert((cx, cz));
                }
            }
        }
        let mut evicted = Vec::new();
        for key in origins {
            let Some(bytes) = self.modified.get(&key) else {
                continue;
            };
            let data = decode_chunk(bytes).map_err(invalid)?;
            for placed in instances(key.0, key.1, &data)? {
                if is_auto(&placed)
                    && (!fillers_only || self.is_filler(&placed))
                    && !restored.contains(&placed)
                    && footprint(&placed).any(|tile| required.contains(&tile))
                {
                    evicted.push(placed);
                }
            }
        }
        self.evict_buildings(&evicted)
    }

    pub(crate) fn evict_buildings(&mut self, evicted: &[PlacedBuilding]) -> Result<(), WorldError> {
        for placed in evicted {
            self.growth.state.born.remove(&placed.origin);
        }
        self.rewrite_buildings(&evicted.iter().collect::<Vec<_>>(), &[])
    }

    /// Signed city demand, or the full-occupancy fixture balance without population.
    pub fn zone_demand(&mut self) -> Result<[(ZoneKind, f64); 6], WorldError> {
        if let Some(city) = self.city_summary() {
            return Ok([
                ZoneKind::Residential,
                ZoneKind::Commercial,
                ZoneKind::Office,
                ZoneKind::Industrial,
                ZoneKind::Logistics,
                ZoneKind::Mixed,
            ]
            .map(|kind| (kind, city.demand.value(kind))));
        }
        let mut balance = Balance::default();
        for (&(cx, cz), bytes) in &self.modified {
            let data = decode_chunk(bytes).map_err(invalid)?;
            for placed in instances(cx, cz, &data)? {
                if let Ok(index) = self
                    .growth
                    .assets
                    .binary_search_by(|asset| asset.id.as_str().cmp(&placed.asset_id))
                {
                    balance.apply(&self.growth.assets[index], 1.0);
                }
            }
        }
        Ok([
            ZoneKind::Residential,
            ZoneKind::Commercial,
            ZoneKind::Office,
            ZoneKind::Industrial,
            ZoneKind::Logistics,
            ZoneKind::Mixed,
        ]
        .map(|kind| (kind, balance.demand(kind))))
    }
}

#[cfg(test)]
#[path = "growth_tests.rs"]
mod tests;
