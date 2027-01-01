//! Planning grid of zone growth: lot search, fillers and rearrangement on a snapshot.
// spec: 17#рост, 17#украшения-остатков

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

use crate::buildings::PlacedBuilding;
use crate::constants::traffic::city_trips::ACCESS_RADIUS_TILES;
use crate::constants::{building, terrain, zone_growth, zones};
use crate::growth::{GrowthAsset, ZoneKind};

#[path = "density.rs"]
mod density;
pub(crate) use density::{Replacement, Site};

pub(crate) type Tile = (i32, i32);
/// Footprint as `(x, z, width, depth)`.
type Rect = (i32, i32, i32, i32);
/// Preference of a filler, then the asset, footprint and rotation.
type FillerChoice = ((usize, i32, bool, u64), usize, Rect, u8);

/// Outward direction of the facade per building rotation (0: −Z, then clockwise).
const FACING: [Tile; 4] = [(0, -1), (-1, 0), (0, 1), (1, 0)];
/// Cheap tiles processed by one work unit when no lot search is needed.
const TILES_PER_UNIT: usize = 8;

const ZONE_CODES: &[(i32, (ZoneKind, u8))] = &[
    (zones::RESIDENTIAL_LOW, (ZoneKind::Residential, 0)),
    (zones::RESIDENTIAL_MEDIUM, (ZoneKind::Residential, 1)),
    (zones::RESIDENTIAL_HIGH, (ZoneKind::Residential, 2)),
    (zones::COMMERCIAL_LOW, (ZoneKind::Commercial, 0)),
    (zones::COMMERCIAL_HIGH, (ZoneKind::Commercial, 2)),
    (zones::OFFICE_LOW, (ZoneKind::Office, 0)),
    (zones::OFFICE_HIGH, (ZoneKind::Office, 2)),
    (zones::INDUSTRIAL_LOW, (ZoneKind::Industrial, 0)),
    (zones::INDUSTRIAL_HIGH, (ZoneKind::Industrial, 2)),
    (zones::LOGISTICS, (ZoneKind::Logistics, 0)),
    (zones::MIXED, (ZoneKind::Mixed, 0)),
];

pub(crate) fn zone_code(zone: (ZoneKind, u8)) -> u8 {
    ZONE_CODES
        .iter()
        .find(|(_, pair)| *pair == zone)
        .expect("known building zone")
        .0 as u8
}

pub(crate) fn zone_of(code: u8) -> Option<(ZoneKind, u8)> {
    ZONE_CODES
        .iter()
        .find(|(id, _)| *id == i32::from(code))
        .map(|(_, pair)| *pair)
}

pub(crate) fn footprint(building: &PlacedBuilding) -> impl Iterator<Item = Tile> {
    let (width, depth) = building.size;
    let (width, depth) = if building.rotation % 2 == 0 {
        (width, depth)
    } else {
        (depth, width)
    };
    let (x, z) = building.origin;
    (0..i32::from(depth)).flat_map(move |dz| (0..i32::from(width)).map(move |dx| (x + dx, z + dz)))
}

pub(crate) fn mix(seed: u64, values: &[u64]) -> u64 {
    values
        .iter()
        .fold(seed ^ 0x9e37_79b9_7f4a_7c15, |hash, &value| {
            let mut next = hash.wrapping_add(value).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            next ^= next >> 31;
            next.wrapping_mul(0x94d0_49bb_1331_11eb) ^ (next >> 29)
        })
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Cell {
    pub code: u8,
    pub blocked: bool,
    pub low: i16,
    pub high: i16,
}

#[derive(Clone, Debug)]
pub(crate) struct Occupant {
    pub placed: PlacedBuilding,
    pub auto: bool,
    pub filler: bool,
}

#[derive(Default)]
pub(crate) struct Grid {
    pub sites: HashMap<Tile, Site>,
    pub cells: HashMap<Tile, Cell>,
    pub roads: BTreeSet<Tile>,
    pub buildings: Vec<Option<Occupant>>,
    pub occupied: HashMap<Tile, usize>,
    /// Instances per origin chunk, bounded by the section limit.
    pub per_chunk: HashMap<Tile, usize>,
}

impl Grid {
    pub fn insert(&mut self, occupant: Occupant) -> usize {
        let index = self.buildings.len();
        for tile in footprint(&occupant.placed) {
            self.occupied.insert(tile, index);
        }
        *self
            .per_chunk
            .entry(chunk_of(occupant.placed.origin))
            .or_default() += 1;
        self.buildings.push(Some(occupant));
        index
    }

    fn remove(&mut self, index: usize) -> Option<Occupant> {
        let occupant = self.buildings[index].take()?;
        for tile in footprint(&occupant.placed) {
            self.occupied.remove(&tile);
        }
        if let Some(count) = self.per_chunk.get_mut(&chunk_of(occupant.placed.origin)) {
            *count -= 1;
        }
        Some(occupant)
    }

    fn occupant(&self, tile: Tile) -> Option<&Occupant> {
        self.occupied
            .get(&tile)
            .and_then(|&index| self.buildings[index].as_ref())
    }
}

/// Footprint as `(x, z, width, depth)`.
fn bounds_of(building: &PlacedBuilding) -> (i32, i32, i32, i32) {
    let (width, depth) = (i32::from(building.size.0), i32::from(building.size.1));
    let (x, z) = building.origin;
    if building.rotation % 2 == 0 {
        (x, z, width, depth)
    } else {
        (x, z, depth, width)
    }
}

fn overlap(a: (i32, i32, i32, i32), b: (i32, i32, i32, i32)) -> bool {
    a.0 < b.0 + b.2 && b.0 < a.0 + a.2 && a.1 < b.1 + b.3 && b.1 < a.1 + a.3
}

fn chunk_of(tile: Tile) -> Tile {
    let side = world_format::CHUNK_SIDE as i32;
    (tile.0.div_euclid(side), tile.1.div_euclid(side))
}

/// Oriented footprint usable by at least one asset of the zone kind.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct Shape {
    width: i32,
    depth: i32,
    level: u8,
    rotation: u8,
}

#[derive(Default)]
struct Shapes {
    by_kind: BTreeMap<ZoneKind, Vec<Shape>>,
    max_side: i32,
}

impl Shapes {
    fn new(assets: &[GrowthAsset]) -> Self {
        let mut unique = BTreeMap::<ZoneKind, BTreeSet<Shape>>::new();
        let mut max_side = 1;
        for asset in assets {
            let Some((kind, level)) = asset.building_zone() else {
                continue;
            };
            for rotation in 0..4 {
                let (width, depth) = asset.oriented(rotation);
                max_side = max_side.max(width).max(depth);
                unique.entry(kind).or_default().insert(Shape {
                    width,
                    depth,
                    level,
                    rotation,
                });
            }
        }
        Self {
            by_kind: unique
                .into_iter()
                .map(|(kind, shapes)| (kind, shapes.into_iter().collect()))
                .collect(),
            max_side,
        }
    }

    fn of(&self, kind: ZoneKind) -> &[Shape] {
        self.by_kind.get(&kind).map_or(&[], Vec::as_slice)
    }
}

#[derive(Default)]
pub(crate) struct Balance {
    pub city: Option<crate::population::Demand>,
    pub residents: f64,
    pub jobs: f64,
    pub shop_jobs: f64,
}

impl Balance {
    /// Adds (`sign` 1) or removes (`sign` -1) a building from the city balance.
    pub fn apply(&mut self, asset: &GrowthAsset, sign: f64) {
        self.residents += sign * f64::from(asset.residents);
        self.jobs += sign * f64::from(asset.jobs);
        if matches!(
            asset.building_zone(),
            Some((ZoneKind::Commercial | ZoneKind::Mixed, _))
        ) {
            self.shop_jobs += sign * f64::from(asset.jobs);
        }
    }

    // spec: 17#рост
    pub fn demand(&self, kind: ZoneKind) -> f64 {
        if let Some(city) = self.city {
            return f64::from(u8::from(city.active[kind as usize]));
        }
        // Fixtures without population simulate occupancy at full capacity.
        let workers = self.residents * zone_growth::WORK_SHARE;
        let scale = f64::from(zone_growth::DEMAND_SCALE);
        let housing = (self.jobs + f64::from(zone_growth::HOUSING_BASE_JOBS) - workers) / scale;
        let work = (workers - self.jobs) / scale;
        let shops = (self.residents * zone_growth::SHOP_JOBS_PER_RESIDENT - self.shop_jobs)
            / f64::from(zone_growth::SHOP_DEMAND_SCALE);
        match kind {
            ZoneKind::Residential => housing,
            ZoneKind::Commercial => shops,
            ZoneKind::Mixed => housing.max(shops),
            ZoneKind::Office | ZoneKind::Industrial | ZoneKind::Logistics => work,
        }
        .clamp(0.0, 1.0)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Mode {
    /// One growth step: demand, filler age and the per-step limit apply.
    Step,
    /// Re-layout of one area after a catalog change.
    Rearrange,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    Assess,
    Upgrade,
    Build,
    Fill,
    Done,
}

pub(crate) struct Planner<'a> {
    pub assets: &'a [GrowthAsset],
    pub seed: u64,
    pub step: u64,
    pub cooldown: &'a BTreeMap<Tile, u64>,
    pub since: &'a BTreeMap<(Tile, u8), u64>,
    pub rezoned: &'a BTreeMap<Tile, u8>,
    pub born: &'a BTreeMap<Tile, u64>,
}

pub(crate) struct Plan {
    pub since: BTreeMap<(Tile, u8), u64>,
    pub replacement: Option<Replacement>,
    pub grid: Grid,
    shapes: Shapes,
    mode: Mode,
    phase: Phase,
    order: Vec<Tile>,
    cursor: usize,
    pub balance: Balance,
    pub added: Vec<usize>,
    pub removed: Vec<Occupant>,
    /// Tiles from which a footprint could reach a road.
    near_road: HashSet<Tile>,
    /// Rearrangement only: connected areas waiting to be laid out.
    areas: VecDeque<Vec<Tile>>,
    area_before: Option<AreaState>,
}

struct AreaState {
    fillers: usize,
    capacity: u64,
    removed: Vec<Occupant>,
    added_from: usize,
    removed_from: usize,
}

impl Plan {
    pub fn new(planner: &Planner, grid: Grid, mode: Mode) -> Self {
        let shapes = Shapes::new(planner.assets);
        let mut balance = Balance::default();
        for occupant in grid.buildings.iter().flatten() {
            if let Some(asset) = planner.asset(&occupant.placed.asset_id) {
                balance.apply(asset, 1.0);
            }
        }
        let mut order: Vec<Tile> = grid.cells.keys().copied().collect();
        order.sort_unstable_by_key(|&(x, z)| (z, x));
        let reach = shapes.max_side + ACCESS_RADIUS_TILES;
        // Dilate the roads along one axis and then the other.
        let columns: HashSet<Tile> = grid
            .roads
            .iter()
            .flat_map(|&(x, z)| (x - reach..=x + reach).map(move |x| (x, z)))
            .collect();
        let near_road: HashSet<Tile> = columns
            .iter()
            .flat_map(|&(x, z)| (z - reach..=z + reach).map(move |z| (x, z)))
            .collect();
        let mut plan = Self {
            grid,
            shapes,
            mode,
            phase: Phase::Assess,
            since: BTreeMap::new(),
            replacement: None,
            order,
            cursor: 0,
            balance,
            added: Vec::new(),
            removed: Vec::new(),
            near_road,
            areas: VecDeque::new(),
            area_before: None,
        };
        if mode == Mode::Rearrange {
            plan.areas = plan.filler_areas();
            plan.next_area(planner);
        }
        plan
    }

    /// Performs one bounded unit of work; `true` once the plan is complete.
    pub fn work(&mut self, planner: &Planner) -> bool {
        let mut tiles = 0;
        while tiles < TILES_PER_UNIT {
            if self.mode == Mode::Step && self.added.len() >= zone_growth::PER_STEP as usize {
                self.phase = Phase::Done;
            }
            if self.phase == Phase::Done {
                return true;
            }
            let Some(&tile) = self.order.get(self.cursor) else {
                self.cursor = 0;
                if self.phase == Phase::Assess {
                    self.phase = Phase::Upgrade;
                } else if self.phase == Phase::Upgrade {
                    self.phase = Phase::Build;
                } else if self.phase == Phase::Build {
                    self.phase = Phase::Fill;
                } else if self.mode == Mode::Rearrange {
                    self.finish_area(planner);
                } else {
                    self.phase = Phase::Done;
                }
                continue;
            };
            tiles += 1;
            match self.phase {
                Phase::Assess => {
                    self.assess(planner, tile);
                    self.cursor += 1;
                }
                Phase::Upgrade => {
                    self.cursor += 1;
                    if self.upgrade(planner, tile) {
                        tiles = TILES_PER_UNIT;
                        if self.replacement.is_some() {
                            self.cursor = 0;
                            self.phase = Phase::Build;
                        }
                    }
                }
                Phase::Build => {
                    // A search is the expensive part: it ends the unit.
                    if self.build_at(planner, tile) {
                        tiles = TILES_PER_UNIT;
                    }
                    self.cursor += 1;
                }
                Phase::Fill => {
                    self.fill_at(planner, tile);
                    self.cursor += 1;
                }
                Phase::Done => {}
            }
        }
        self.phase == Phase::Done
    }

    fn cooling(&self, planner: &Planner, tile: Tile) -> bool {
        planner
            .cooldown
            .get(&tile)
            .is_some_and(|&until| planner.step < until)
    }

    fn mismatched(&self, planner: &Planner, occupant: &Occupant) -> bool {
        let Some(asset) = planner.asset(&occupant.placed.asset_id) else {
            return false;
        };
        occupant.filler
            && footprint(&occupant.placed).any(|tile| {
                self.grid
                    .cells
                    .get(&tile)
                    .and_then(|cell| zone_of(cell.code))
                    .is_some_and(|(kind, _)| !asset.fills(kind))
            })
    }

    /// Whether a lot may use the tile; `aged` applies the minimum filler age.
    fn free(&self, planner: &Planner, tile: Tile, aged: bool) -> bool {
        let Some(cell) = self.grid.cells.get(&tile) else {
            return false;
        };
        if cell.blocked || self.cooling(planner, tile) {
            return false;
        }
        let Some(occupant) = self.grid.occupant(tile) else {
            return true;
        };
        if occupant.filler && occupant.auto {
            let young = planner
                .born
                .get(&occupant.placed.origin)
                .is_some_and(|&born| {
                    planner.step.saturating_sub(born)
                        < (zone_growth::FILLER_MIN_AGE_SECONDS / zone_growth::STEP_SECONDS) as u64
                });
            return !aged || !young || self.mismatched(planner, occupant);
        }
        false
    }

    fn access(&self, rect: (i32, i32, i32, i32), rotation: u8) -> bool {
        let (x, z, width, depth) = rect;
        let (dx, dz) = FACING[usize::from(rotation)];
        let length = if dx == 0 { width } else { depth };
        (0..length).any(|offset| {
            let edge = match rotation {
                0 => (x + offset, z),
                1 => (x, z + offset),
                2 => (x + offset, z + depth - 1),
                _ => (x + width - 1, z + offset),
            };
            self.grid.roads.contains(&(edge.0 + dx, edge.1 + dz))
        })
    }

    /// Spec 16 and 17 checks of one footprint: zone, free tiles, terrace and section limit.
    fn fits(
        &self,
        planner: &Planner,
        rect: (i32, i32, i32, i32),
        zone: (ZoneKind, u8),
        aged: bool,
    ) -> bool {
        let (x, z, width, depth) = rect;
        let mut low = i16::MAX;
        let mut high = i16::MIN;
        for tz in z..z + depth {
            for tx in x..x + width {
                let Some(cell) = self.grid.cells.get(&(tx, tz)) else {
                    return false;
                };
                let matches = zone_of(cell.code).is_some_and(|(kind, level)| {
                    kind == zone.0
                        && (level == zone.1
                            || (level > zone.1
                                && self.grid.occupant((tx, tz)).is_none_or(|o| o.filler)))
                });
                if !matches || !self.free(planner, (tx, tz), aged) {
                    return false;
                }
                low = low.min(cell.low);
                high = high.max(cell.high);
            }
        }
        self.buildable(rect, low, high)
    }

    /// Terrace and section limit of a footprint with the given corner heights.
    fn buildable(&self, (x, z, ..): (i32, i32, i32, i32), low: i16, high: i16) -> bool {
        self.grid
            .per_chunk
            .get(&chunk_of((x, z)))
            .is_none_or(|&count| count < building::MAX_BUILDINGS_PER_CHUNK as usize)
            && i32::from(high) - i32::from(low) <= terrain::MAX_CORNER_HEIGHT_DIFFERENCE_STEPS
    }

    /// Valid lots of `shape` covering `tile`, as footprint rectangles.
    fn lots<'s>(
        &'s self,
        planner: &'s Planner,
        tile: Tile,
        kind: ZoneKind,
        shape: Shape,
        aged: bool,
    ) -> impl Iterator<Item = (i32, i32, i32, i32)> + 's {
        (0..shape.depth)
            .flat_map(move |dz| (0..shape.width).map(move |dx| (tile.0 - dx, tile.1 - dz)))
            .map(move |(x, z)| (x, z, shape.width, shape.depth))
            .filter(move |&rect| {
                self.access(rect, shape.rotation)
                    && self.fits(planner, rect, (kind, shape.level), aged)
            })
    }

    /// Whether any eligible building could still take the tile, ignoring demand and filler age.
    fn coverable(&self, planner: &Planner, tile: Tile, kind: ZoneKind) -> bool {
        self.near_road.contains(&tile)
            && self.shapes.of(kind).iter().any(|&shape| {
                self.lots(planner, tile, kind, shape, false)
                    .next()
                    .is_some()
            })
    }

    fn build_at(&mut self, planner: &Planner, tile: Tile) -> bool {
        let Some((kind, _)) = self
            .grid
            .cells
            .get(&tile)
            .and_then(|cell| zone_of(cell.code))
        else {
            return false;
        };
        if (self.mode == Mode::Step && self.balance.demand(kind) <= 0.0)
            || !self.near_road.contains(&tile)
            || !self.free(planner, tile, self.mode == Mode::Step)
        {
            return false;
        }
        let aged = self.mode == Mode::Step;
        let mut lots = Vec::new();
        let mut locations = BTreeMap::new();
        for &shape in self.shapes.of(kind) {
            for rect in self.lots(planner, tile, kind, shape, aged) {
                let site = *locations
                    .entry((rect.0, rect.1))
                    .or_insert_with(|| self.location(planner, (rect.0, rect.1), kind));
                let income = self.income(site);
                if self.permitted(site, kind, shape.level, income)
                    && planner.assets.iter().any(|a| {
                        a.building_zone() == Some((kind, shape.level))
                            && a.oriented(shape.rotation) == (shape.width, shape.depth)
                            && density::accepts(a, income)
                    })
                {
                    lots.push((rect, shape, income));
                }
            }
        }
        if lots.is_empty() {
            return false;
        }
        // Remainder of each rectangle: tiles that no building could fill after it.
        let reach = self.shapes.max_side;
        let span = 4 * reach + 1;
        let (left, top) = (tile.0 - 2 * reach, tile.1 - 2 * reach);
        // Every placement that covers a tile near the candidates, listed per tile.
        let mut covering = vec![Vec::<(i32, i32, i32, i32)>::new(); (span * span) as usize];
        // Usable tiles around them, read once: density level and corner heights.
        let side = span + 2 * reach;
        let usable: Vec<Option<(u8, i16, i16)>> = (0..side * side)
            .map(|index| {
                let at = (left - reach + index % side, top - reach + index / side);
                let cell = self.grid.cells.get(&at)?;
                let (own, level) = zone_of(cell.code)?;
                (own == kind && self.free(planner, at, false))
                    .then_some((level, cell.low, cell.high))
            })
            .collect();
        for &shape in self.shapes.of(kind) {
            for z in top - reach..top + span {
                for x in left - reach..left + span {
                    let rect = (x, z, shape.width, shape.depth);
                    let mut low = i16::MAX;
                    let mut high = i16::MIN;
                    let free = (z..z + shape.depth).all(|tz| {
                        (x..x + shape.width).all(|tx| {
                            let (col, row) = (tx - (left - reach), tz - (top - reach));
                            col < side
                                && row < side
                                && usable[(row * side + col) as usize].is_some_and(|tile| {
                                    low = low.min(tile.1);
                                    high = high.max(tile.2);
                                    tile.0 >= shape.level
                                })
                        })
                    });
                    if !free
                        || !self.buildable(rect, low, high)
                        || !self.access(rect, shape.rotation)
                    {
                        continue;
                    }
                    for tz in z.max(top)..(z + shape.depth).min(top + span) {
                        for tx in x.max(left)..(x + shape.width).min(left + span) {
                            covering[((tz - top) * span + tx - left) as usize].push(rect);
                        }
                    }
                }
            }
        }
        let mut losses = BTreeMap::<(i32, i32, i32, i32), usize>::new();
        let mut best = usize::MAX;
        for &(rect, ..) in &lots {
            if losses.contains_key(&rect) {
                continue;
            }
            let (x, z, width, depth) = rect;
            let mut loss = 0;
            'window: for tz in z - reach..z + depth + reach {
                for tx in x - reach..x + width + reach {
                    if tx >= x && tx < x + width && tz >= z && tz < z + depth {
                        continue;
                    }
                    let placements = &covering[((tz - top) * span + tx - left) as usize];
                    if !placements.is_empty()
                        && placements.iter().all(|&other| overlap(other, rect))
                    {
                        loss += 1;
                        if loss > best {
                            break 'window;
                        }
                    }
                }
            }
            best = best.min(loss);
            losses.insert(rect, loss);
        }
        // Buildings around the lots, so that repeats are counted without scanning tiles.
        let radius = zone_growth::REPEAT_RADIUS_TILES;
        let around = (
            tile.0 - reach - radius,
            tile.1 - reach - radius,
            2 * (reach + radius) + 1,
            2 * (reach + radius) + 1,
        );
        let neighbours: Vec<(&str, Rect)> = self
            .grid
            .buildings
            .iter()
            .flatten()
            .map(|occupant| {
                (
                    occupant.placed.asset_id.as_str(),
                    bounds_of(&occupant.placed),
                )
            })
            .filter(|&(_, rect)| overlap(rect, around))
            .collect();
        let repeats = |asset_id: &str, (x, z, width, depth): (i32, i32, i32, i32)| {
            let near = (
                x - radius,
                z - radius,
                width + 2 * radius,
                depth + 2 * radius,
            );
            neighbours
                .iter()
                .filter(|&&(id, rect)| id == asset_id && overlap(rect, near))
                .count()
        };
        let mut chosen: Option<((i32, usize, u64), usize, _, u8)> = None;
        for (rect, shape, income) in lots {
            if losses[&rect] != best {
                continue;
            }
            let zone_level = self.rect_level(rect);
            for (index, asset) in planner.assets.iter().enumerate() {
                let Some((own, level)) = asset.building_zone() else {
                    continue;
                };
                if own != kind
                    || !density::accepts(asset, income)
                    || level > zone_level
                    || level != shape.level
                    || asset.oriented(shape.rotation) != (shape.width, shape.depth)
                {
                    continue;
                }
                // Rearrangement prefers large lots: fewer buildings, fewer remainders.
                let area = if self.mode == Mode::Rearrange {
                    -(rect.2 * rect.3)
                } else {
                    0
                };
                let key = (
                    area,
                    repeats(&asset.id, rect),
                    mix(
                        planner.seed,
                        &[
                            rect.0 as u64,
                            rect.1 as u64,
                            index as u64,
                            shape.rotation.into(),
                        ],
                    ),
                );
                if chosen.as_ref().is_none_or(|(other, ..)| key < *other) {
                    chosen = Some((key, index, rect, shape.rotation));
                }
            }
        }
        if let Some((_, index, rect, rotation)) = chosen {
            self.place(planner, index, rect, rotation, false);
        }
        true
    }

    fn rect_level(&self, (x, z, width, depth): (i32, i32, i32, i32)) -> u8 {
        (z..z + depth)
            .flat_map(|tz| (x..x + width).map(move |tx| (tx, tz)))
            .filter_map(|tile| {
                self.grid
                    .cells
                    .get(&tile)
                    .and_then(|cell| zone_of(cell.code))
            })
            .map(|zone| zone.1)
            .min()
            .unwrap_or(0)
    }

    fn place(
        &mut self,
        planner: &Planner,
        asset: usize,
        rect: (i32, i32, i32, i32),
        rotation: u8,
        filler: bool,
    ) {
        let (x, z, width, depth) = rect;
        let mut height = i16::MIN;
        for tz in z..z + depth {
            for tx in x..x + width {
                if let Some(&index) = self.grid.occupied.get(&(tx, tz)) {
                    self.discard(planner, index);
                }
                height = height.max(self.grid.cells[&(tx, tz)].high);
            }
        }
        let asset = &planner.assets[asset];
        self.balance.apply(asset, 1.0);
        let index = self.grid.insert(Occupant {
            placed: PlacedBuilding {
                asset_id: asset.id.clone(),
                origin: (x, z),
                size: (asset.footprint[0], asset.footprint[1]),
                rotation,
                base_height: height,
                flags: building::AUTO_FLAG as u8,
            },
            auto: true,
            filler,
        });
        self.added.push(index);
    }

    /// Removes an existing automatic building that a new lot replaces.
    fn discard(&mut self, planner: &Planner, index: usize) {
        if let Some(occupant) = self.grid.remove(index) {
            if let Some(asset) = planner.asset(&occupant.placed.asset_id) {
                self.balance.apply(asset, -1.0);
            }
            match self.added.iter().position(|&added| added == index) {
                Some(position) => {
                    self.added.remove(position);
                }
                None => self.removed.push(occupant),
            }
        }
    }

    /// A remainder tile: free for a filler and useless to any building.
    fn leftover(&self, planner: &Planner, tile: Tile, kind: ZoneKind) -> bool {
        let Some(cell) = self.grid.cells.get(&tile) else {
            return false;
        };
        if cell.blocked
            || self.cooling(planner, tile)
            || zone_of(cell.code).is_none_or(|zone| zone.0 != kind)
        {
            return false;
        }
        let empty = self
            .grid
            .occupant(tile)
            .is_none_or(|occupant| occupant.filler && self.mismatched(planner, occupant));
        empty && !self.coverable(planner, tile, kind)
    }

    // spec: 17#украшения-остатков
    fn fill_at(&mut self, planner: &Planner, tile: Tile) {
        let Some((kind, _)) = self
            .grid
            .cells
            .get(&tile)
            .and_then(|cell| zone_of(cell.code))
        else {
            return;
        };
        if !self.leftover(planner, tile, kind) {
            return;
        }
        let mut chosen: Option<FillerChoice> = None;
        for (index, asset) in planner.assets.iter().enumerate() {
            if !asset.fills(kind) {
                continue;
            }
            for rotation in 0..4 {
                let (width, depth) = asset.oriented(rotation);
                let rect = (tile.0, tile.1, width, depth);
                if !self.fits(planner, rect, (kind, 0), false)
                    || !(tile.1..tile.1 + depth).all(|z| {
                        (tile.0..tile.0 + width).all(|x| self.leftover(planner, (x, z), kind))
                    })
                {
                    continue;
                }
                let key = (
                    self.neighbours_with(&asset.id, rect),
                    -(width * depth),
                    !self.access(rect, rotation),
                    mix(
                        planner.seed,
                        &[tile.0 as u64, tile.1 as u64, index as u64, rotation.into()],
                    ),
                );
                if chosen.as_ref().is_none_or(|(other, ..)| key < *other) {
                    chosen = Some((key, index, rect, rotation));
                }
            }
        }
        if let Some((_, index, rect, rotation)) = chosen {
            self.place(planner, index, rect, rotation, true);
        }
    }

    fn neighbours_with(&self, asset_id: &str, (x, z, width, depth): (i32, i32, i32, i32)) -> usize {
        let horizontal = (x..x + width).flat_map(|tx| [(tx, z - 1), (tx, z + depth)]);
        let vertical = (z..z + depth).flat_map(|tz| [(x - 1, tz), (x + width, tz)]);
        horizontal
            .chain(vertical)
            .filter(|&tile| {
                self.grid
                    .occupant(tile)
                    .is_some_and(|occupant| occupant.placed.asset_id == asset_id)
            })
            .count()
    }

    /// Connected same-kind zone areas that contain at least one filler.
    fn filler_areas(&self) -> VecDeque<Vec<Tile>> {
        let mut seen = BTreeSet::new();
        let mut areas = VecDeque::new();
        let mut order: Vec<Tile> = self.grid.cells.keys().copied().collect();
        order.sort_unstable_by_key(|&(x, z)| (z, x));
        for start in order {
            let kind = zone_of(self.grid.cells[&start].code).map(|zone| zone.0);
            if kind.is_none() || !seen.insert(start) {
                continue;
            }
            let mut area = vec![start];
            let mut next = 0;
            let mut filled = false;
            while next < area.len() {
                let (x, z) = area[next];
                next += 1;
                filled |= self
                    .grid
                    .occupant((x, z))
                    .is_some_and(|occupant| occupant.filler && occupant.auto);
                for tile in [(x + 1, z), (x - 1, z), (x, z + 1), (x, z - 1)] {
                    let same = self
                        .grid
                        .cells
                        .get(&tile)
                        .and_then(|cell| zone_of(cell.code))
                        .map(|zone| zone.0)
                        == kind;
                    if same && seen.insert(tile) {
                        area.push(tile);
                    }
                }
            }
            if filled {
                area.sort_unstable_by_key(|&(x, z)| (z, x));
                areas.push_back(area);
            }
        }
        areas
    }

    fn next_area(&mut self, planner: &Planner) {
        let Some(area) = self.areas.pop_front() else {
            self.order.clear();
            self.phase = Phase::Done;
            return;
        };
        let inside: BTreeSet<Tile> = area.iter().copied().collect();
        let mut indices = BTreeSet::new();
        for tile in &area {
            if let Some(&index) = self.grid.occupied.get(tile) {
                let movable = self.grid.buildings[index].as_ref().is_some_and(|occupant| {
                    occupant.auto && footprint(&occupant.placed).all(|tile| inside.contains(&tile))
                });
                if movable {
                    indices.insert(index);
                }
            }
        }
        let mut state = AreaState {
            fillers: 0,
            capacity: 0,
            removed: Vec::new(),
            added_from: self.added.len(),
            removed_from: self.removed.len(),
        };
        for index in indices {
            if let Some(occupant) = self.grid.remove(index) {
                if occupant.filler {
                    state.fillers += footprint(&occupant.placed).count();
                } else if let Some(asset) = planner.asset(&occupant.placed.asset_id) {
                    state.capacity += u64::from(asset.residents) + u64::from(asset.jobs);
                }
                state.removed.push(occupant);
            }
        }
        self.area_before = Some(state);
        self.order = area;
        self.cursor = 0;
        self.phase = Phase::Build;
    }

    /// Keeps the new layout only if it needs fewer fillers without losing capacity.
    fn finish_area(&mut self, planner: &Planner) {
        if let Some(state) = self.area_before.take() {
            let mut fillers = 0;
            let mut capacity = 0;
            for &index in &self.added[state.added_from..] {
                if let Some(occupant) = self.grid.buildings[index].as_ref() {
                    if occupant.filler {
                        fillers += footprint(&occupant.placed).count();
                    } else if let Some(asset) = planner.asset(&occupant.placed.asset_id) {
                        capacity += u64::from(asset.residents) + u64::from(asset.jobs);
                    }
                }
            }
            if fillers < state.fillers && capacity >= state.capacity {
                self.removed.extend(state.removed);
            } else {
                for index in self.added.split_off(state.added_from) {
                    self.grid.remove(index);
                }
                self.removed.truncate(state.removed_from);
                for occupant in state.removed {
                    self.grid.insert(occupant);
                }
            }
        }
        self.next_area(planner);
    }
}

impl Planner<'_> {
    pub fn asset(&self, id: &str) -> Option<&GrowthAsset> {
        self.assets
            .binary_search_by(|asset| asset.id.as_str().cmp(id))
            .ok()
            .map(|index| &self.assets[index])
    }
}
