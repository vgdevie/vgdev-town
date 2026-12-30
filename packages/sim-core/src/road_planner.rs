use super::*;
use crate::buildings::PlacedBuilding;
use crate::road_profiles::road_profile;

#[path = "road_elevation.rs"]
mod elevation;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RoadHeightMode {
    Follow,
    Hold,
    Fixed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RoadLevelOptions {
    pub start_level: i32,
    pub end_level: i32,
    pub constant_height: bool,
    pub join: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadRulersResult {
    pub start_ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    pub directions: Vec<RoadRulerDirection>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadRulerDirection {
    pub dx: i32,
    pub dz: i32,
    pub tiles: Vec<RoadRulerTile>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadRulerTile {
    pub tile: (i32, i32),
    pub class: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct RoadPreviewReason {
    pub code: &'static str,
    pub tiles: Vec<(i32, i32)>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadPreview {
    pub status: &'static str,
    pub reasons: Vec<RoadPreviewReason>,
    pub pieces: Vec<PlacedRoad>,
    pub terrain_changes: Vec<serde_json::Value>,
    pub bridges: Vec<serde_json::Value>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntersectionCluster {
    pub id: String,
    pub members: Vec<PlacedRoad>,
}

impl RoadPreview {
    fn red(code: &'static str, tiles: Vec<(i32, i32)>, pieces: Vec<PlacedRoad>) -> Self {
        Self {
            status: "red",
            reasons: vec![RoadPreviewReason { code, tiles }],
            pieces,
            terrain_changes: Vec::new(),
            bridges: Vec::new(),
        }
    }

    fn green(pieces: Vec<PlacedRoad>) -> Self {
        Self {
            status: "green",
            reasons: Vec::new(),
            pieces,
            terrain_changes: Vec::new(),
            bridges: Vec::new(),
        }
    }

    fn warn(code: &'static str, tiles: Vec<(i32, i32)>, pieces: Vec<PlacedRoad>) -> Self {
        Self {
            status: "yellow",
            reasons: vec![RoadPreviewReason { code, tiles }],
            pieces,
            terrain_changes: Vec::new(),
            bridges: Vec::new(),
        }
    }
}

struct PreparedRoad {
    preview: RoadPreview,
    edits: Vec<ChunkEdit>,
    changed: Vec<(i32, i32)>,
    shared_highway_diagonal_tiles: usize,
    near_highway_diagonal: bool,
}

#[derive(Default)]
struct RoadPlanningContext {
    chunks: BTreeMap<(i32, i32), RoadEditSnapshot>,
    building_masks: BTreeMap<(i32, i32), Vec<u8>>,
    building_placements: BTreeMap<(i32, i32), Vec<PlacedBuilding>>,
    memo: PlannerMemo,
    invalid_ramps: Option<(BTreeSet<PlacedRoad>, std::rc::Rc<BTreeSet<PlacedRoad>>)>,
}

type TileSet = std::rc::Rc<BTreeSet<(i32, i32)>>;
/// Variant ids with the rotation index that fits a junction.
type JunctionVariants = std::rc::Rc<Vec<(String, usize)>>;

/// Piece shapes and connector checks are pure, so rulers reuse them across the many paths they
/// evaluate.
#[derive(Default)]
struct PlannerMemo {
    connections: BTreeMap<(PlacedRoad, PlacedRoad, Option<bool>), bool>,
    shapes: BTreeMap<PlacedRoad, (TileSet, TileSet)>,
    diagonal_junctions: BTreeMap<(String, String, bool), JunctionVariants>,
}

impl PlannerMemo {
    /// Junction variants and rotations that can replace a diagonal crossing a straight road.
    fn diagonal_junctions(
        &mut self,
        index: &CatalogIndex,
        straight_profile: &str,
        diagonal_profile: &str,
        straight_vertical: bool,
    ) -> JunctionVariants {
        let key = (
            straight_profile.to_owned(),
            diagonal_profile.to_owned(),
            straight_vertical,
        );
        if let Some(junctions) = self.diagonal_junctions.get(&key) {
            return junctions.clone();
        }
        let mut junctions = Vec::new();
        for (id, shapes) in &index.variants {
            let base_shape = &shapes[0];
            let supported_shape = if straight_profile == "highway" && diagonal_profile == "highway"
            {
                matches!(base_shape.shape.as_str(), "diag_t" | "diag_x")
            } else if straight_profile == "highway" {
                matches!(base_shape.shape.as_str(), "side_join" | "diag_x")
            } else {
                matches!(base_shape.shape.as_str(), "diag_t" | "diag_x")
            };
            if !supported_shape {
                continue;
            }
            for (rotation, shape) in shapes.iter().enumerate() {
                if shape.shape == "side_join" && straight_profile != "highway" {
                    continue;
                }
                let Some(junction) = shape.mesh_hints.get("junction") else {
                    continue;
                };
                if junction
                    .get("straightProfile")
                    .and_then(serde_json::Value::as_str)
                    == Some(straight_profile)
                    && junction
                        .get("diagonalProfile")
                        .and_then(serde_json::Value::as_str)
                        == Some(diagonal_profile)
                    && intersection_has_axis(shape, straight_profile, straight_vertical)
                {
                    junctions.push((id.clone(), rotation));
                }
            }
        }
        let junctions = std::rc::Rc::new(junctions);
        self.diagonal_junctions.insert(key, junctions.clone());
        junctions
    }

    /// Footprint tiles and the tiles touched by the piece's triangles.
    fn shape(
        &mut self,
        index: &CatalogIndex,
        road: &PlacedRoad,
    ) -> Result<(TileSet, TileSet), WorldError> {
        if let Some(shape) = self.shapes.get(road) {
            return Ok(shape.clone());
        }
        let tiles = footprint(index, road)?.into_iter().collect::<BTreeSet<_>>();
        let mut cover = tiles.clone();
        if let Ok(triangles) = footprint_triangles(index, road) {
            cover.extend(triangles.into_iter().map(|(tile, _)| tile));
        }
        let shape = (TileSet::new(tiles), TileSet::new(cover));
        self.shapes.insert(road.clone(), shape.clone());
        Ok(shape)
    }

    fn roads(&mut self, left: &PlacedRoad, right: &PlacedRoad) -> Result<bool, WorldError> {
        let key = (left.clone(), right.clone(), None);
        if let Some(&connected) = self.connections.get(&key) {
            return Ok(connected);
        }
        let connected = roads_connected(left, right)?;
        self.connections.insert(key, connected);
        Ok(connected)
    }

    fn diagonal_junction(
        &mut self,
        index: &CatalogIndex,
        junction: &PlacedRoad,
        neighbor: &PlacedRoad,
        diagonal: bool,
    ) -> Result<bool, WorldError> {
        let key = (junction.clone(), neighbor.clone(), Some(diagonal));
        if let Some(&connected) = self.connections.get(&key) {
            return Ok(connected);
        }
        let connected = diagonal_junction_connects(index, junction, neighbor, diagonal)?;
        self.connections.insert(key, connected);
        Ok(connected)
    }
}

impl RoadPlanningContext {
    /// Left-merge ramps that were already invalid; nearby ruler paths usually share `original`.
    fn previous_invalid_ramps(
        &mut self,
        original: &BTreeSet<PlacedRoad>,
    ) -> Result<std::rc::Rc<BTreeSet<PlacedRoad>>, WorldError> {
        if let Some((cached, ramps)) = &self.invalid_ramps {
            if cached == original {
                return Ok(ramps.clone());
            }
        }
        let ramps = std::rc::Rc::new(
            compute_road_merges(&original.iter().cloned().collect::<Vec<_>>())?
                .invalid_left_ramps
                .into_iter()
                .collect::<BTreeSet<_>>(),
        );
        self.invalid_ramps = Some((original.clone(), ramps.clone()));
        Ok(ramps)
    }

    /// Drops cached chunk state after an edit so the next road plans on fresh data.
    fn forget_chunks<'a>(&mut self, keys: impl IntoIterator<Item = &'a (i32, i32)>) {
        for key in keys {
            self.chunks.remove(key);
        }
        self.invalid_ramps = None;
    }

    fn snapshot<S: ChunkSource>(
        &mut self,
        world: &mut ChunkWorld<S>,
        keys: &BTreeSet<(i32, i32)>,
    ) -> Result<RoadEditSnapshot, WorldError> {
        let mut chunks = BTreeMap::new();
        let mut pieces = Vec::new();
        for &key in keys {
            if let std::collections::btree_map::Entry::Vacant(entry) = self.chunks.entry(key) {
                let snapshot = existing_global_pieces(world, &BTreeSet::from([key]))?;
                entry.insert(snapshot);
            }
            let snapshot = &self.chunks[&key];
            chunks.extend(snapshot.0.iter().map(|(key, data)| (*key, data.clone())));
            pieces.extend(snapshot.1.iter().cloned());
        }
        Ok((chunks, pieces))
    }

    fn building_occupies<S: ChunkSource>(
        &mut self,
        world: &mut ChunkWorld<S>,
        tile: (i32, i32),
    ) -> Result<bool, WorldError> {
        let key = (
            tile.0.div_euclid(CHUNK_SIDE as i32),
            tile.1.div_euclid(CHUNK_SIDE as i32),
        );
        if let std::collections::btree_map::Entry::Vacant(entry) = self.building_masks.entry(key) {
            entry.insert(world.building_occupancy_mask_with_cache(
                key.0,
                key.1,
                &mut self.building_placements,
                true,
            )?);
        }
        let offset = usize::from(local_of(tile.1)) * CHUNK_SIDE + usize::from(local_of(tile.0));
        Ok(self.building_masks[&key][offset / u8::BITS as usize]
            & (1 << (offset % u8::BITS as usize))
            != 0)
    }
}

impl PreparedRoad {
    fn rejected(preview: RoadPreview) -> Self {
        Self {
            preview,
            edits: Vec::new(),
            changed: Vec::new(),
            shared_highway_diagonal_tiles: 0,
            near_highway_diagonal: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Direction {
    North,
    East,
    South,
    West,
}

struct ExpandedPath {
    tiles: Vec<(i32, i32)>,
    diagonal_edges: Vec<bool>,
    diagonal_transitions: Vec<bool>,
}

impl ExpandedPath {
    fn has_diagonal(&self) -> bool {
        self.diagonal_edges.iter().any(|&diagonal| diagonal)
    }
}

impl Direction {
    fn between(from: (i32, i32), to: (i32, i32)) -> Option<Self> {
        match (
            i64::from(to.0) - i64::from(from.0),
            i64::from(to.1) - i64::from(from.1),
        ) {
            (0, 1) => Some(Self::North),
            (1, 0) => Some(Self::East),
            (0, -1) => Some(Self::South),
            (-1, 0) => Some(Self::West),
            _ => None,
        }
    }

    fn opposite(self) -> Self {
        match self {
            Self::North => Self::South,
            Self::East => Self::West,
            Self::South => Self::North,
            Self::West => Self::East,
        }
    }

    fn side(self) -> RoadSide {
        match self {
            Self::North => RoadSide::North,
            Self::East => RoadSide::East,
            Self::South => RoadSide::South,
            Self::West => RoadSide::West,
        }
    }
}

fn expand_path(
    bounds: crate::world::WorldBounds,
    waypoints: &[(i32, i32)],
    allow_diagonal: bool,
    z_first_start: bool,
    flip_turns: bool,
) -> Result<ExpandedPath, RoadPreviewReason> {
    let Some(&first) = waypoints.first() else {
        return Err(RoadPreviewReason {
            code: "unsupported_piece",
            tiles: Vec::new(),
        });
    };
    if let Some(&tile) = waypoints
        .iter()
        .find(|&&(x, z)| !bounds.contains_tile(x, z))
    {
        return Err(RoadPreviewReason {
            code: "outside_world",
            tiles: vec![tile],
        });
    }
    let mut result = vec![first];
    let mut diagonal_edges = Vec::new();
    let mut visited = BTreeSet::from([first]);
    let mut current = first;
    let mut previous_diagonal_direction = None;
    for &target in &waypoints[1..] {
        let delta_x = i64::from(target.0) - i64::from(current.0);
        let delta_z = i64::from(target.1) - i64::from(current.1);
        if delta_x == 0 && delta_z == 0 {
            continue;
        }
        let step_x = delta_x.signum() as i32;
        let step_z = delta_z.signum() as i32;
        let diagonal_steps = if allow_diagonal {
            delta_x.unsigned_abs().min(delta_z.unsigned_abs())
        } else {
            0
        };
        let previous_direction = result
            .get(result.len().saturating_sub(2))
            .and_then(|&previous| Direction::between(previous, current));
        let mut x_first = match previous_direction {
            Some(Direction::East) if step_x == 1 => true,
            Some(Direction::West) if step_x == -1 => true,
            Some(Direction::North) if step_z == 1 => false,
            Some(Direction::South) if step_z == -1 => false,
            _ => !(z_first_start && result.len() == 1),
        };
        if diagonal_steps > 0 && previous_diagonal_direction == Some((step_x, step_z)) {
            x_first = matches!(
                previous_direction,
                Some(Direction::North | Direction::South)
            );
        } else if flip_turns && diagonal_steps > 0 && result.len() > 1 {
            // The other parity moves the transition one tile back and the diagonal one half-tile inward.
            x_first = !x_first;
        }
        for _ in 0..diagonal_steps {
            let steps = if x_first {
                [(step_x, 0), (0, step_z)]
            } else {
                [(0, step_z), (step_x, 0)]
            };
            for (dx, dz) in steps {
                current = (
                    current.0.checked_add(dx).ok_or_else(|| RoadPreviewReason {
                        code: "outside_world",
                        tiles: vec![current],
                    })?,
                    current.1.checked_add(dz).ok_or_else(|| RoadPreviewReason {
                        code: "outside_world",
                        tiles: vec![current],
                    })?,
                );
                if !visited.insert(current) {
                    return Err(RoadPreviewReason {
                        code: "unsupported_piece",
                        tiles: vec![current],
                    });
                }
                result.push(current);
                diagonal_edges.push(true);
            }
        }
        while current != target {
            let (dx, dz) = if current.0 != target.0 {
                (step_x, 0)
            } else {
                (0, step_z)
            };
            current = (
                current.0.checked_add(dx).ok_or_else(|| RoadPreviewReason {
                    code: "outside_world",
                    tiles: vec![current],
                })?,
                current.1.checked_add(dz).ok_or_else(|| RoadPreviewReason {
                    code: "outside_world",
                    tiles: vec![current],
                })?,
            );
            if !visited.insert(current) {
                return Err(RoadPreviewReason {
                    code: "unsupported_piece",
                    tiles: vec![current],
                });
            }
            result.push(current);
            diagonal_edges.push(false);
        }
        previous_diagonal_direction =
            if diagonal_steps > 0 && delta_x.unsigned_abs() == delta_z.unsigned_abs() {
                Some((step_x, step_z))
            } else {
                None
            };
    }
    let mut diagonal_transitions = vec![false; result.len()];
    let mut edge = 0;
    while edge < diagonal_edges.len() {
        if !diagonal_edges[edge] {
            edge += 1;
            continue;
        }
        let start = edge;
        while edge < diagonal_edges.len() && diagonal_edges[edge] {
            edge += 1;
        }
        let end = edge;
        let turns = (start + 1..end)
            .filter(|&position| {
                let incoming = Direction::between(result[position - 1], result[position]);
                let outgoing = Direction::between(result[position], result[position + 1]);
                incoming != outgoing
            })
            .collect::<Vec<_>>();
        if start > 0 {
            if let Some(&first_turn) = turns.first() {
                diagonal_transitions[first_turn] = true;
            }
        }
        if end < diagonal_edges.len() {
            if let Some(&last_turn) = turns.last() {
                diagonal_transitions[last_turn] = true;
            }
        }
    }
    Ok(ExpandedPath {
        tiles: result,
        diagonal_edges,
        diagonal_transitions,
    })
}

fn anchor(x: i64, z: i64) -> Option<(i32, i32)> {
    Some((i32::try_from(x).ok()?, i32::try_from(z).ok()?))
}

fn planner_footprint(
    index: &CatalogIndex,
    road: &PlacedRoad,
) -> Result<Option<BTreeSet<(i32, i32)>>, WorldError> {
    let mut result = BTreeSet::new();
    for &[dx, dz] in &definition(index, road)?.footprint.mask {
        let Some(tile) = anchor(
            i64::from(road.x) + i64::from(dx),
            i64::from(road.z) - i64::from(dz),
        ) else {
            return Ok(None);
        };
        result.insert(tile);
    }
    Ok(Some(result))
}

fn footprint(index: &CatalogIndex, road: &PlacedRoad) -> Result<Vec<(i32, i32)>, WorldError> {
    footprint_tiles(index, road)
}

/// Spatial lookup of road footprints so junction insertion only inspects nearby pieces.
/// Candidates come back in ascending piece order, matching a full scan that skips misses.
struct PieceTiles {
    roads: Vec<PlacedRoad>,
    tiles: Vec<TileSet>,
    cover: Vec<TileSet>,
    by_tile: BTreeMap<(i32, i32), Vec<usize>>,
    links: std::cell::RefCell<BTreeMap<usize, Vec<usize>>>,
}

impl PieceTiles {
    fn new(
        index: &CatalogIndex,
        memo: &mut PlannerMemo,
        roads: impl IntoIterator<Item = PlacedRoad>,
    ) -> Result<Self, WorldError> {
        Self::filtered(index, memo, roads, |_| true)
    }

    /// Indexes only pieces that lookups around `planned` can reach: candidates extend at most one
    /// piece size past a planned tile and links reach one tile further, so pieces anchored beyond
    /// that distance plus their own size never touch a queried tile. Skipped pieces keep their
    /// slots so indices still match `roads`.
    fn around(
        index: &CatalogIndex,
        memo: &mut PlannerMemo,
        roads: impl IntoIterator<Item = PlacedRoad>,
        planned: &PieceTiles,
    ) -> Result<Self, WorldError> {
        Self::around_with_margin(index, memo, roads, planned, 0)
    }

    /// Like `around`, with `margin` extra tiles for plans that may still grow.
    fn around_with_margin(
        index: &CatalogIndex,
        memo: &mut PlannerMemo,
        roads: impl IntoIterator<Item = PlacedRoad>,
        planned: &PieceTiles,
        margin: i64,
    ) -> Result<Self, WorldError> {
        let mut tiles = planned.cover.iter().flat_map(|cover| cover.iter());
        // An empty plan issues no lookups.
        let Some(&(first_x, first_z)) = tiles.next() else {
            return Self::filtered(index, memo, roads, |_| false);
        };
        let (mut min_x, mut max_x, mut min_z, mut max_z) = (
            i64::from(first_x),
            i64::from(first_x),
            i64::from(first_z),
            i64::from(first_z),
        );
        for &(x, z) in tiles {
            min_x = min_x.min(i64::from(x));
            max_x = max_x.max(i64::from(x));
            min_z = min_z.min(i64::from(z));
            max_z = max_z.max(i64::from(z));
        }
        let size = index.max_width.max(index.max_depth);
        let reach = 2 * size + 1 + margin;
        Self::filtered(index, memo, roads, |road| {
            (min_x - reach..=max_x + reach).contains(&i64::from(road.x))
                && (min_z - reach..=max_z + reach).contains(&i64::from(road.z))
        })
    }

    fn filtered(
        index: &CatalogIndex,
        memo: &mut PlannerMemo,
        roads: impl IntoIterator<Item = PlacedRoad>,
        keep: impl Fn(&PlacedRoad) -> bool,
    ) -> Result<Self, WorldError> {
        let skipped = TileSet::default();
        let mut result = Self {
            roads: Vec::new(),
            tiles: Vec::new(),
            cover: Vec::new(),
            by_tile: BTreeMap::new(),
            links: Default::default(),
        };
        for (piece, road) in roads.into_iter().enumerate() {
            let (tiles, cover) = if keep(&road) {
                memo.shape(index, &road)?
            } else {
                (skipped.clone(), skipped.clone())
            };
            for &tile in cover.iter() {
                result.by_tile.entry(tile).or_default().push(piece);
            }
            result.tiles.push(tiles);
            result.cover.push(cover);
            result.roads.push(road);
        }
        Ok(result)
    }

    /// Drops `piece` from the tile lookup; its slot stays so other indices remain valid.
    fn clear(&mut self, piece: usize) {
        for tile in self.cover[piece].iter() {
            if let Some(pieces) = self.by_tile.get_mut(tile) {
                pieces.retain(|&other| other != piece);
            }
        }
        self.tiles[piece] = TileSet::default();
        self.cover[piece] = TileSet::default();
        self.links.borrow_mut().clear();
    }

    /// Puts `road` into slot `piece`, replacing whatever was indexed there.
    fn replace(
        &mut self,
        index: &CatalogIndex,
        memo: &mut PlannerMemo,
        piece: usize,
        road: PlacedRoad,
    ) -> Result<(), WorldError> {
        self.clear(piece);
        let (tiles, cover) = memo.shape(index, &road)?;
        for &tile in cover.iter() {
            let pieces = self.by_tile.entry(tile).or_default();
            let at = pieces.partition_point(|&other| other < piece);
            pieces.insert(at, piece);
        }
        self.tiles[piece] = tiles;
        self.cover[piece] = cover;
        self.roads[piece] = road;
        Ok(())
    }

    /// Pieces connected to `piece`, computed once per index.
    fn linked(&self, piece: usize, memo: &mut PlannerMemo) -> Result<Vec<usize>, WorldError> {
        if let Some(links) = self.links.borrow().get(&piece) {
            return Ok(links.clone());
        }
        let mut links = Vec::new();
        for neighbor in self.touching(piece) {
            if neighbor != piece && memo.roads(&self.roads[piece], &self.roads[neighbor])? {
                links.push(neighbor);
            }
        }
        self.links.borrow_mut().insert(piece, links.clone());
        Ok(links)
    }

    fn near<'a>(&self, tiles: impl IntoIterator<Item = &'a (i32, i32)>) -> BTreeSet<usize> {
        let mut result = BTreeSet::new();
        for tile in tiles {
            if let Some(pieces) = self.by_tile.get(tile) {
                result.extend(pieces.iter().copied());
            }
        }
        result
    }

    // Connected pieces share a connector on a footprint edge, so their tiles touch.
    fn touching(&self, piece: usize) -> BTreeSet<usize> {
        self.touching_tiles(&self.cover[piece])
    }

    fn touching_tiles(&self, tiles: &BTreeSet<(i32, i32)>) -> BTreeSet<usize> {
        let mut result = BTreeSet::new();
        for &(x, z) in tiles {
            for (dx, dz) in [
                (-1, -1),
                (0, -1),
                (1, -1),
                (-1, 0),
                (0, 0),
                (1, 0),
                (-1, 1),
                (0, 1),
                (1, 1),
            ] {
                let (Some(x), Some(z)) = (x.checked_add(dx), z.checked_add(dz)) else {
                    continue;
                };
                if let Some(pieces) = self.by_tile.get(&(x, z)) {
                    result.extend(pieces.iter().copied());
                }
            }
        }
        result
    }
}

fn variants(
    index: &CatalogIndex,
    profile: &str,
    shape: &str,
    origin: (i32, i32),
    entry: Direction,
    exit: Direction,
    one_way: bool,
) -> Result<Vec<PlacedRoad>, WorldError> {
    let id = format!("core:{profile}/{shape}");
    let mut result = Vec::new();
    let flags = if one_way {
        &[0, ONEWAY_REVERSE][..]
    } else {
        &[0][..]
    };
    for (rotation, &flags) in
        (0..8).flat_map(|rotation| flags.iter().map(move |flags| (rotation, flags)))
    {
        let road = PlacedRoad {
            id: id.clone(),
            x: origin.0,
            z: origin.1,
            rot_mirror: rotation,
            base_height: 0,
            flags,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        let shape = definition(index, &road)?;
        let input = shape.connectors.iter().find(|c| c.side == entry.side());
        let output = shape.connectors.iter().find(|c| c.side == exit.side());
        let (Some(input), Some(output)) = (input, output) else {
            continue;
        };
        if one_way {
            let drives = |connector: &RoadConnector, direction| {
                connector
                    .signature
                    .lanes
                    .iter()
                    .filter(|lane| lane.lane_type == RoadLaneType::Drive)
                    .all(|lane| (lane.direction == direction) ^ (flags & ONEWAY_REVERSE != 0))
            };
            if !drives(input, crate::road_catalog::RoadConnectorDirection::In)
                || !drives(output, crate::road_catalog::RoadConnectorDirection::Out)
            {
                continue;
            }
        }
        result.push(road);
    }
    if result.is_empty() {
        Err(WorldError::InvalidEdit(format!(
            "catalog has no {id} variant for the requested direction"
        )))
    } else {
        Ok(result)
    }
}

fn endpoint_variants(
    index: &CatalogIndex,
    profile: &str,
    shape: &str,
    origin: (i32, i32),
    direction: Direction,
    at_start: bool,
    one_way: bool,
) -> Result<Vec<PlacedRoad>, WorldError> {
    let id = format!("core:{profile}/{shape}");
    let side = if at_start {
        direction.side()
    } else {
        direction.opposite().side()
    };
    let connector_direction = if at_start {
        crate::road_catalog::RoadConnectorDirection::Out
    } else {
        crate::road_catalog::RoadConnectorDirection::In
    };
    let flags = if one_way {
        &[0, ONEWAY_REVERSE][..]
    } else {
        &[0][..]
    };
    let mut result = Vec::new();
    for (rotation, &flags) in
        (0..8).flat_map(|rotation| flags.iter().map(move |flags| (rotation, flags)))
    {
        let road = PlacedRoad {
            id: id.clone(),
            x: origin.0,
            z: origin.1,
            rot_mirror: rotation,
            base_height: 0,
            flags,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        let shape = definition(index, &road)?;
        let Some(connector) = shape.connectors.iter().find(|c| c.side == side) else {
            continue;
        };
        if one_way
            && !connector
                .signature
                .lanes
                .iter()
                .filter(|lane| lane.lane_type == RoadLaneType::Drive)
                .all(|lane| (lane.direction == connector_direction) ^ (flags & ONEWAY_REVERSE != 0))
        {
            continue;
        }
        result.push(road);
    }
    if result.is_empty() {
        Err(WorldError::InvalidEdit(format!(
            "catalog has no {id} endpoint for the requested direction"
        )))
    } else {
        Ok(result)
    }
}

fn geometry(
    index: &CatalogIndex,
    profile: &str,
    path: &ExpandedPath,
) -> Result<Result<Vec<PlacedRoad>, RoadPreviewReason>, WorldError> {
    let profile_data = road_profile(profile)
        .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road profile {profile}")))?;
    let one_way = profile_data.backward_lanes == 0;
    let mut result = Vec::with_capacity(path.tiles.len());
    for (position, &(x, z)) in path.tiles.iter().enumerate() {
        let incoming = position
            .checked_sub(1)
            .and_then(|previous| Direction::between(path.tiles[previous], path.tiles[position]));
        let outgoing = path
            .tiles
            .get(position + 1)
            .and_then(|&next| Direction::between(path.tiles[position], next));
        let before_diagonal = position > 0 && path.diagonal_edges[position - 1];
        let after_diagonal = path.diagonal_edges.get(position).copied().unwrap_or(false);
        match (incoming, outgoing) {
            (Some(from), Some(to)) if from == to => {
                result.push(variants(
                    index,
                    profile,
                    "straight",
                    (x, z),
                    from.opposite(),
                    to,
                    one_way,
                )?);
            }
            (Some(from), Some(to)) if from == to.opposite() => {
                return Ok(Err(RoadPreviewReason {
                    code: "unsupported_piece",
                    tiles: vec![(x, z)],
                }));
            }
            (Some(from), Some(to)) => {
                let shape =
                    if path.diagonal_transitions[position] || before_diagonal != after_diagonal {
                        "diag_in"
                    } else if before_diagonal && after_diagonal {
                        "diag"
                    } else {
                        "turn_90"
                    };
                result.push(variants(
                    index,
                    profile,
                    shape,
                    (x, z),
                    from.opposite(),
                    to,
                    one_way,
                )?);
            }
            (Some(direction), None) => {
                let shape = if before_diagonal { "diag" } else { "straight" };
                result.push(endpoint_variants(
                    index,
                    profile,
                    shape,
                    (x, z),
                    direction,
                    false,
                    one_way,
                )?);
            }
            (None, Some(direction)) => {
                let shape = if after_diagonal { "diag" } else { "straight" };
                result.push(endpoint_variants(
                    index,
                    profile,
                    shape,
                    (x, z),
                    direction,
                    true,
                    one_way,
                )?);
            }
            (None, None) => result.push(variants(
                index,
                profile,
                "straight",
                (x, z),
                Direction::North,
                Direction::South,
                one_way,
            )?),
        }
    }
    let mut predecessors = vec![vec![None; result[0].len()]];
    for position in 1..result.len() {
        let mut current = vec![None; result[position].len()];
        for (next_index, next) in result[position].iter().enumerate() {
            for (prev_index, prev) in result[position - 1].iter().enumerate() {
                if (position == 1 || predecessors[position - 1][prev_index].is_some())
                    && roads_connected(prev, next)?
                {
                    current[next_index] = Some(prev_index);
                    break;
                }
            }
        }
        if current.iter().all(Option::is_none) {
            return Ok(Err(RoadPreviewReason {
                code: "connector_mismatch",
                tiles: vec![(result[position][0].x, result[position][0].z)],
            }));
        }
        predecessors.push(current);
    }
    let mut chosen = if result.len() == 1 {
        0
    } else {
        predecessors
            .last()
            .unwrap()
            .iter()
            .position(Option::is_some)
            .unwrap()
    };
    let mut connected = Vec::with_capacity(result.len());
    for position in (0..result.len()).rev() {
        connected.push(result[position][chosen].clone());
        if position > 0 {
            chosen = predecessors[position][chosen].unwrap();
        }
    }
    connected.reverse();
    Ok(Ok(connected))
}

fn tile_data(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    tile: (i32, i32),
) -> Result<(&ChunkData, usize), WorldError> {
    let key = (
        tile.0.div_euclid(CHUNK_SIDE as i32),
        tile.1.div_euclid(CHUNK_SIDE as i32),
    );
    let data = chunks
        .get(&key)
        .ok_or_else(|| WorldError::InvalidEdit("road terrain chunk is unavailable".into()))?;
    let offset = usize::from(local_of(tile.1)) * CHUNK_SIDE + usize::from(local_of(tile.0));
    Ok((data, offset))
}

fn terrain_height(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    tiles: &BTreeSet<(i32, i32)>,
) -> Result<Result<i16, Vec<(i32, i32)>>, WorldError> {
    let mut expected = None;
    let mut invalid = Vec::new();
    for &tile in tiles {
        let (data, offset) = tile_data(chunks, tile)?;
        let count = crate::constants::terrain::CORNERS_PER_TILE as usize;
        let heights = &data.heights[offset * count..(offset + 1) * count];
        let first = heights[0];
        let height = *expected.get_or_insert(first);
        if heights.iter().any(|&corner| corner != height)
            || data.water_mask[offset / u8::BITS as usize] & (1 << (offset % u8::BITS as usize))
                != 0
        {
            invalid.push(tile);
        }
    }
    if invalid.is_empty() {
        Ok(Ok(expected.unwrap_or_default()))
    } else {
        Ok(Err(invalid))
    }
}

struct DiagonalRoadGround {
    id: String,
    x: i32,
    z: i32,
    rotation: u8,
    height: i16,
    tiles: BTreeSet<(i32, i32)>,
}

fn diagonal_road_ground(
    index: &CatalogIndex,
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    planned: &[PlacedRoad],
) -> Result<Option<Vec<DiagonalRoadGround>>, WorldError> {
    let mut ground = Vec::new();
    for road in planned.iter().filter(|road| is_diagonal_road(&road.id)) {
        let tiles = footprint(index, road)?.into_iter().collect::<BTreeSet<_>>();
        let Ok(height) = terrain_height(chunks, &tiles)? else {
            return Ok(None);
        };
        ground.push(DiagonalRoadGround {
            id: road.id.clone(),
            x: road.x,
            z: road.z,
            rotation: road.rot_mirror,
            height,
            tiles,
        });
    }
    Ok((!ground.is_empty()).then_some(ground))
}

fn path_conflict(
    index: &CatalogIndex,
    planned: &[PlacedRoad],
    existing: &[GlobalRoadPiece],
    occupied: &BTreeMap<(i32, i32), TileRoadOccupancy>,
    connections: &mut PlannerMemo,
) -> Result<Option<RoadPreviewReason>, WorldError> {
    let planned_tiles = PieceTiles::new(index, connections, planned.iter().cloned())?;
    let existing_tiles = PieceTiles::around(
        index,
        connections,
        existing.iter().map(GlobalRoadPiece::placed),
        &planned_tiles,
    )?;
    let mut replaced = BTreeSet::new();
    for road in planned {
        let road_tiles = footprint(index, road)?;
        if !existing_tiles
            .near(&road_tiles)
            .into_iter()
            .any(|piece| same_placement(road, &existing[piece].placed()))
        {
            replaced.extend(replaced_owners(index, road, occupied)?);
        }
    }
    for road in planned {
        let shape = definition(index, road)?;
        let profile = &shape.profile;
        let road_is_diagonal = is_diagonal_road(&road.id)
            || shape
                .connectors
                .iter()
                .any(|connector| connector.id.starts_with("diagonal_"));
        let road_tiles: BTreeSet<_> = footprint(index, road)?.into_iter().collect();
        let mut road_cover = road_tiles.clone();
        if let Ok(triangles) = footprint_triangles(index, road) {
            road_cover.extend(triangles.into_iter().map(|(tile, _)| tile));
        }
        // Only overlapping or side-adjacent pieces can conflict with this road.
        for piece_index in existing_tiles.touching_tiles(&road_cover) {
            let other = existing[piece_index].placed();
            if road.base_height != other.base_height {
                continue;
            }
            let other_shape = definition(index, &other)?;
            let other_profile = &other_shape.profile;
            let other_is_diagonal = is_diagonal_road(&other.id)
                || other_shape
                    .connectors
                    .iter()
                    .any(|connector| connector.id.starts_with("diagonal_"));
            let same_diagonal_shape = matches!(shape.shape.as_str(), "diag" | "diag_in")
                && shape.shape == other_shape.shape
                && shape.footprint == other_shape.footprint
                && road.x == other.x
                && road.z == other.z
                && (road.rot_mirror & ((1 << 3) - 1)) == (other.rot_mirror & ((1 << 3) - 1));
            if (road_is_diagonal || other_is_diagonal)
                && !same_diagonal_shape
                && !(road.id == other.id
                    && road.x == other.x
                    && road.z == other.z
                    && (road.rot_mirror & ((1 << 3) - 1)) == (other.rot_mirror & ((1 << 3) - 1))
                    && (road.flags & ONEWAY_REVERSE) == (other.flags & ONEWAY_REVERSE))
            {
                let road_triangles = footprint_triangles(index, road)?;
                let other_triangles = footprint_triangles(index, &other)?;
                if road_triangles
                    .iter()
                    .any(|triangle| other_triangles.contains(triangle))
                {
                    return Ok(Some(RoadPreviewReason {
                        code: "diagonal_intersection_not_allowed",
                        tiles: vec![(road.x, road.z), (other.x, other.z)],
                    }));
                }
            }
            let other_tiles = &existing_tiles.tiles[piece_index];
            let overlap = road_tiles.intersection(other_tiles).next().is_some();
            if overlap {
                continue;
            }
            // Direct overlaps still need validation; adjacent replaced pieces will no longer exist.
            if replaced.contains(&piece_index) {
                continue;
            }
            if profile == other_profile {
                continue;
            }
            if roads_connected(road, &other)? {
                continue;
            }
            for &(x, z) in &road_tiles {
                for &(other_x, other_z) in other_tiles.iter() {
                    let side = match (
                        i64::from(other_x) - i64::from(x),
                        i64::from(other_z) - i64::from(z),
                    ) {
                        (0, 1) => Some((RoadSide::North, RoadSide::South)),
                        (1, 0) => Some((RoadSide::East, RoadSide::West)),
                        (0, -1) => Some((RoadSide::South, RoadSide::North)),
                        (-1, 0) => Some((RoadSide::West, RoadSide::East)),
                        _ => None,
                    };
                    let Some((side, opposite)) = side else {
                        continue;
                    };
                    if shape
                        .connectors
                        .iter()
                        .any(|connector| connector.side == side)
                        && other_shape
                            .connectors
                            .iter()
                            .any(|connector| connector.side == opposite)
                    {
                        return Ok(Some(RoadPreviewReason {
                            code: "unsupported_piece",
                            tiles: vec![(road.x, road.z), (other.x, other.z)],
                        }));
                    }
                }
            }
        }
    }
    Ok(None)
}

fn same_placement(first: &PlacedRoad, second: &PlacedRoad) -> bool {
    first.id == second.id
        && first.x == second.x
        && first.z == second.z
        && first.base_height == second.base_height
        && (first.rot_mirror & ((1 << 3) - 1)) == (second.rot_mirror & ((1 << 3) - 1))
        && (first.flags & ONEWAY_REVERSE) == (second.flags & ONEWAY_REVERSE)
}

fn replaced_owners(
    index: &CatalogIndex,
    road: &PlacedRoad,
    occupied: &BTreeMap<(i32, i32), TileRoadOccupancy>,
) -> Result<BTreeSet<usize>, WorldError> {
    let level = road_height_range(index, road)?;
    let mut replaced = BTreeSet::new();
    for (tile, side) in footprint_triangles(index, road)? {
        let Some(tile_occupancy) = occupied.get(&tile) else {
            continue;
        };
        let Some(level_owners) = tile_occupancy.levels.get(&level) else {
            continue;
        };
        let triangle_owners = &tile_occupancy.triangles[triangle_index(side)];
        replaced.extend(
            level_owners
                .iter()
                .filter(|owner| triangle_owners.contains(owner))
                .copied(),
        );
    }
    Ok(replaced)
}

pub(super) fn straight_axis(shape: &RoadPiece) -> Option<bool> {
    if shape.shape != "straight" {
        return None;
    }
    through_axis(shape)
}

fn through_axis(shape: &RoadPiece) -> Option<bool> {
    let vertical = shape.connectors.iter().any(|c| c.side == RoadSide::North)
        && shape.connectors.iter().any(|c| c.side == RoadSide::South);
    let horizontal = shape.connectors.iter().any(|c| c.side == RoadSide::East)
        && shape.connectors.iter().any(|c| c.side == RoadSide::West);
    if vertical == horizontal {
        None
    } else {
        Some(vertical)
    }
}

pub(super) fn intersection_has_axis(shape: &RoadPiece, profile: &str, vertical: bool) -> bool {
    let sides = if vertical {
        [RoadSide::North, RoadSide::South]
    } else {
        [RoadSide::East, RoadSide::West]
    };
    sides.iter().all(|side| {
        shape
            .connectors
            .iter()
            .any(|c| c.side == *side && c.signature.profile == profile)
    })
}

fn intersection_has_side_on_axis(shape: &RoadPiece, profile: &str, vertical: bool) -> bool {
    shape.connectors.iter().any(|connector| {
        connector.signature.profile == profile
            && matches!(connector.side, RoadSide::North | RoadSide::South) == vertical
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum IntersectionAxis {
    Vertical,
    Horizontal,
    DiagonalPositive,
    DiagonalNegative,
}

fn through_axis_for_profile(shape: &RoadPiece, profile: &str) -> Vec<IntersectionAxis> {
    let has_side = |side| {
        shape
            .connectors
            .iter()
            .any(|connector| connector.signature.profile == profile && connector.side == side)
    };
    let mut axes = Vec::new();
    if has_side(RoadSide::North) && has_side(RoadSide::South) {
        axes.push(IntersectionAxis::Vertical);
    }
    if has_side(RoadSide::East) && has_side(RoadSide::West) {
        axes.push(IntersectionAxis::Horizontal);
    }
    if shape.shape == "diag_x" {
        let diagonal_connectors = shape
            .connectors
            .iter()
            .filter(|connector| {
                connector.signature.profile == profile && connector.id.starts_with("diagonal_")
            })
            .collect::<Vec<_>>();
        if diagonal_connectors.len() == 2 {
            let tile_pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
            let position = |connector: &super::RoadConnector| match connector.side {
                RoadSide::North => (connector.offset_px, 0.0),
                RoadSide::East => (
                    f64::from(shape.footprint.width_tiles) * tile_pixels,
                    connector.offset_px,
                ),
                RoadSide::South => (
                    connector.offset_px,
                    f64::from(shape.footprint.height_tiles) * tile_pixels,
                ),
                RoadSide::West => (0.0, connector.offset_px),
            };
            let (first_x, first_z) = position(diagonal_connectors[0]);
            let (second_x, second_z) = position(diagonal_connectors[1]);
            axes.push(if (second_x - first_x) * (second_z - first_z) > 0.0 {
                IntersectionAxis::DiagonalPositive
            } else {
                IntersectionAxis::DiagonalNegative
            });
        }
    }
    axes
}

pub(super) fn one_way_flow_axis(
    road: &PlacedRoad,
    shape: &RoadPiece,
    profile: &str,
    vertical: bool,
) -> Option<bool> {
    let side = if vertical {
        RoadSide::North
    } else {
        RoadSide::East
    };
    let connector = shape
        .connectors
        .iter()
        .find(|connector| connector.signature.profile == profile && connector.side == side)?;
    let lane = connector
        .signature
        .lanes
        .iter()
        .find(|lane| lane.lane_type == RoadLaneType::Drive)?;
    let positive_boundary = matches!(side, RoadSide::North | RoadSide::East);
    let toward_positive =
        (lane.direction == crate::road_catalog::RoadConnectorDirection::Out) == positive_boundary;
    Some(toward_positive ^ (road.flags & ONEWAY_REVERSE != 0))
}

fn one_way_flow_for_cluster(
    road: &PlacedRoad,
    shape: &RoadPiece,
    profile: &str,
    axis: IntersectionAxis,
) -> Option<bool> {
    match axis {
        IntersectionAxis::Vertical => one_way_flow_axis(road, shape, profile, true),
        IntersectionAxis::Horizontal => one_way_flow_axis(road, shape, profile, false),
        IntersectionAxis::DiagonalPositive | IntersectionAxis::DiagonalNegative => {
            let tile_pixels = f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE);
            let position = |connector: &super::RoadConnector| match connector.side {
                RoadSide::North => (connector.offset_px, 0.0),
                RoadSide::East => (
                    f64::from(shape.footprint.width_tiles) * tile_pixels,
                    connector.offset_px,
                ),
                RoadSide::South => (
                    connector.offset_px,
                    f64::from(shape.footprint.height_tiles) * tile_pixels,
                ),
                RoadSide::West => (0.0, connector.offset_px),
            };
            let mut connectors = shape
                .connectors
                .iter()
                .filter(|connector| {
                    connector.signature.profile == profile && connector.id.starts_with("diagonal_")
                })
                .collect::<Vec<_>>();
            if connectors.len() != 2 {
                return None;
            }
            connectors.sort_by(|first, second| {
                position(first)
                    .0
                    .total_cmp(&position(second).0)
                    .then_with(|| position(first).1.total_cmp(&position(second).1))
            });
            let lane = connectors[0]
                .signature
                .lanes
                .iter()
                .find(|lane| lane.lane_type == RoadLaneType::Drive)?;
            Some(
                (lane.direction == crate::road_catalog::RoadConnectorDirection::In)
                    ^ (road.flags & ONEWAY_REVERSE != 0),
            )
        }
    }
}

fn intersections_share_one_way_group(
    first: &PlacedRoad,
    first_shape: &RoadPiece,
    second: &PlacedRoad,
    second_shape: &RoadPiece,
) -> bool {
    for first_connector in &first_shape.connectors {
        let profile = first_connector.signature.profile.as_str();
        let Some(profile_data) = road_profile(profile) else {
            continue;
        };
        if !profile_data.mergeable || profile_data.backward_lanes != 0 {
            continue;
        }
        let first_axes = through_axis_for_profile(first_shape, profile);
        let second_axes = through_axis_for_profile(second_shape, profile);
        for &axis in &first_axes {
            if !second_axes.contains(&axis) {
                continue;
            }
            if matches!(
                (
                    one_way_flow_for_cluster(first, first_shape, profile, axis),
                    one_way_flow_for_cluster(second, second_shape, profile, axis)
                ),
                (Some(first_flow), Some(second_flow)) if first_flow == second_flow
            ) {
                return true;
            }
        }
    }
    false
}

pub fn compute_intersection_clusters(
    roads: &[PlacedRoad],
) -> Result<Vec<IntersectionCluster>, WorldError> {
    let index = catalog()?;
    let mut intersections = Vec::new();
    for road in roads {
        let shape = definition(index, road)?;
        if matches!(
            shape.shape.as_str(),
            "t" | "x" | "diag_t" | "diag_x" | "side_join"
        ) {
            intersections.push(road.clone());
        }
    }
    intersections.sort();
    intersections.dedup();
    let shapes = intersections
        .iter()
        .map(|road| definition(index, road).cloned())
        .collect::<Result<Vec<_>, _>>()?;
    let footprints = intersections
        .iter()
        .map(|road| footprint(index, road))
        .collect::<Result<Vec<_>, _>>()?;
    let mut adjacent = vec![BTreeSet::new(); intersections.len()];
    let positions = footprints.iter().enumerate().fold(
        BTreeMap::<(i32, i32), Vec<usize>>::new(),
        |mut positions, (intersection_index, tiles)| {
            for &tile in tiles {
                positions.entry(tile).or_default().push(intersection_index);
            }
            positions
        },
    );
    for (first_index, first) in intersections.iter().enumerate() {
        for &(x, z) in &footprints[first_index] {
            for neighbor in [
                x.checked_add(1).map(|x| (x, z)),
                z.checked_add(1).map(|z| (x, z)),
                x.checked_sub(1).map(|x| (x, z)),
                z.checked_sub(1).map(|z| (x, z)),
            ]
            .into_iter()
            .flatten()
            {
                let Some(neighbors) = positions.get(&neighbor) else {
                    continue;
                };
                for &second_index in neighbors {
                    if first_index == second_index {
                        continue;
                    }
                    let second = &intersections[second_index];
                    if first.base_height == second.base_height
                        && intersections_share_one_way_group(
                            first,
                            &shapes[first_index],
                            second,
                            &shapes[second_index],
                        )
                    {
                        adjacent[first_index].insert(second_index);
                        adjacent[second_index].insert(first_index);
                    }
                }
            }
        }
    }

    let mut visited = BTreeSet::new();
    let mut clusters = Vec::new();
    for first_index in 0..intersections.len() {
        if !visited.insert(first_index) {
            continue;
        }
        let mut pending = vec![first_index];
        let mut members = Vec::new();
        while let Some(index) = pending.pop() {
            members.push(intersections[index].clone());
            for &neighbor in adjacent[index].iter().rev() {
                if visited.insert(neighbor) {
                    pending.push(neighbor);
                }
            }
        }
        members.sort();
        let first = &members[0];
        clusters.push(IntersectionCluster {
            id: format!("{}@{},{},{}", first.id, first.x, first.z, first.base_height),
            members,
        });
    }
    clusters.sort_by(|first, second| first.id.cmp(&second.id));
    Ok(clusters)
}

/// Building over a road of a higher rank (`priority_class`) keeps its type: its pieces stand in
/// for planned ones whose connectors they already provide, so only the joins are recalculated.
fn keep_higher_rank_roads(
    index: &CatalogIndex,
    profile: &str,
    planned: &mut [PlacedRoad],
    existing: &mut [GlobalRoadPiece],
) -> Result<(), WorldError> {
    let Some(rank) = road_profile(profile).map(|profile| profile.priority_class) else {
        return Ok(());
    };
    for road in planned.iter_mut() {
        let shape = definition(index, road)?;
        let road_diagonal = is_diagonal_road(&road.id);
        let planned_shape = shape.shape.clone();
        let sides = shape
            .connectors
            .iter()
            .map(|connector| connector.side)
            .collect::<Vec<_>>();
        let covers = |shape: &RoadPiece| {
            sides.iter().all(|side| {
                shape
                    .connectors
                    .iter()
                    .any(|connector| connector.side == *side)
            })
        };
        for position in 0..existing.len() {
            if existing[position].position() != (road.x, road.z) {
                continue;
            }
            let old = existing[position].placed();
            if old.base_height != road.base_height {
                continue;
            }
            let old_shape = definition(index, &old)?;
            if road_profile(&old_shape.profile).is_none_or(|profile| profile.priority_class <= rank)
            {
                continue;
            }
            if road_diagonal || is_diagonal_road(&old.id) {
                if road_diagonal
                    && is_diagonal_road(&old.id)
                    && old_shape.shape == planned_shape
                    && (old.rot_mirror & ((1 << 3) - 1)) == (road.rot_mirror & ((1 << 3) - 1))
                {
                    *road = old;
                    break;
                }
                continue;
            }
            if old_shape.footprint.mask.len() != 1 {
                continue;
            }
            if covers(old_shape) {
                *road = old;
                break;
            }
            if old_shape.shape != "dead_end" {
                continue;
            }
            if let Some(straight) = straight_through_dead_end(index, &old, existing)? {
                if covers(definition(index, &straight)?) {
                    existing[position] = GlobalRoadPiece::from_placed(&straight);
                    *road = straight;
                    break;
                }
            }
        }
    }
    Ok(())
}

/// The straight of the same profile that continues a dead end along its axis.
fn straight_through_dead_end(
    index: &CatalogIndex,
    old: &PlacedRoad,
    existing: &[GlobalRoadPiece],
) -> Result<Option<PlacedRoad>, WorldError> {
    let shape = definition(index, old)?;
    let [connector] = shape.connectors.as_slice() else {
        return Ok(None);
    };
    let id = format!("core:{}/straight", shape.profile);
    if !index.variants.contains_key(&id) {
        return Ok(None);
    }
    let (dx, dz) = match connector.side {
        RoadSide::North => (0, 1),
        RoadSide::East => (1, 0),
        RoadSide::South => (0, -1),
        RoadSide::West => (-1, 0),
    };
    let (Some(x), Some(z)) = (old.x.checked_add(dx), old.z.checked_add(dz)) else {
        return Ok(None);
    };
    let neighbors = existing
        .iter()
        .filter(|piece| piece.position() == (x, z))
        .map(GlobalRoadPiece::placed)
        .filter(|neighbor| neighbor.base_height == old.base_height)
        .collect::<Vec<_>>();
    let flags = if road_profile(&shape.profile).is_some_and(|profile| profile.backward_lanes == 0) {
        vec![old.flags, old.flags ^ ONEWAY_REVERSE]
    } else {
        vec![old.flags]
    };
    let vertical = matches!(connector.side, RoadSide::North | RoadSide::South);
    for flags in flags {
        let candidate = PlacedRoad {
            id: id.clone(),
            rot_mirror: (old.rot_mirror & !((1 << 3) - 1)) | u8::from(!vertical),
            flags,
            ..old.clone()
        };
        let mut connected = neighbors.is_empty();
        for neighbor in &neighbors {
            connected |= roads_connected(&candidate, neighbor)?;
        }
        if connected {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

// For unlike profiles the old terminal tile carries the transition. Same-profile
// dead ends are extended directly by the normal neighbor recalculation.
fn extend_side_approach(
    index: &CatalogIndex,
    pieces: &mut [GlobalRoadPiece],
    tile: (i32, i32),
    neighbor: (i32, i32),
    outward: Direction,
) -> Result<(), WorldError> {
    for (owner, piece) in pieces
        .iter()
        .enumerate()
        .filter(|(_, piece)| piece.position() == neighbor)
    {
        let end = piece.placed();
        let shape = definition(index, &end)?;
        if shape.shape != "dead_end" || shape.connectors[0].side != outward.side() {
            continue;
        }
        for center in pieces.iter().filter(|piece| piece.position() == tile) {
            let road = center.placed();
            let main = definition(index, &road)?;
            if main.profile == shape.profile
                || main.shape != "straight"
                || road.base_height != end.base_height
            {
                continue;
            }
            let junction = connector_candidate(index, &main.profile, &road, outward.side());
            for back in pieces
                .iter()
                .filter(|piece| Direction::between(neighbor, piece.position()) == Some(outward))
            {
                let back = back.placed();
                if roads_connected(&end, &back)? {
                    if let Some(transition) = end_join_between(index, &end, &junction, &back)? {
                        pieces[owner] = GlobalRoadPiece::from_placed(&transition);
                        return Ok(());
                    }
                }
            }
        }
    }
    Ok(())
}

fn end_join_between(
    index: &CatalogIndex,
    road: &PlacedRoad,
    old: &PlacedRoad,
    next: &PlacedRoad,
) -> Result<Option<PlacedRoad>, WorldError> {
    for (id, shapes) in &index.variants {
        for (rotation, shape) in shapes.iter().enumerate() {
            if shape.shape != "end_join" {
                continue;
            }
            // Mixed-profile flow directions are encoded by catalog variants, not
            // by reversing the entire piece (which would also reverse two-way lanes).
            let candidate = PlacedRoad {
                id: id.clone(),
                rot_mirror: rotation as u8 | (road.rot_mirror & !((1 << 3) - 1)),
                flags: road.flags & !ONEWAY_REVERSE,
                ..road.clone()
            };
            if roads_connected(&candidate, old)? && roads_connected(&candidate, next)? {
                return Ok(Some(candidate));
            }
        }
    }
    Ok(None)
}

fn insert_corner_branches(
    index: &CatalogIndex,
    planned: &mut [PlacedRoad],
    existing: &[GlobalRoadPiece],
) -> Result<(), WorldError> {
    if planned.len() < 2 {
        return Ok(());
    }
    for (endpoint, neighbor) in [(0, 1), (planned.len() - 1, planned.len() - 2)] {
        let end = planned[endpoint].clone();
        let next = planned[neighbor].clone();
        let end_shape = definition(index, &end)?;
        if straight_axis(end_shape).is_none() || straight_axis(definition(index, &next)?).is_none()
        {
            continue;
        }
        let Some(direction) = Direction::between((end.x, end.z), (next.x, next.z)) else {
            continue;
        };
        // The transition may be the last tile of a short branch; use its outward
        // connector to select the same directed variant as a longer segment.
        let Some((x, z)) = next
            .x
            .checked_add(next.x - end.x)
            .zip(next.z.checked_add(next.z - end.z))
        else {
            continue;
        };
        let continuation = planned
            .iter()
            .find(|road| (road.x, road.z) == (x, z))
            .cloned()
            .unwrap_or_else(|| PlacedRoad {
                x,
                z,
                ..next.clone()
            });
        if existing.iter().any(|piece| {
            piece.position() == (next.x, next.z) && piece.piece.base_height == next.base_height
        }) {
            continue;
        }
        'existing: for piece in existing {
            let old = piece.placed();
            if (old.x, old.z, old.base_height) != (end.x, end.z, end.base_height) {
                continue;
            }
            let old_shape = definition(index, &old)?;
            if !matches!(old_shape.shape.as_str(), "turn_90" | "t")
                || old_shape.profile == end_shape.profile
                || old_shape
                    .connectors
                    .iter()
                    .any(|connector| connector.side == direction.side())
            {
                continue;
            }
            let id = format!(
                "core:{}/{}",
                old_shape.profile,
                if old_shape.shape == "t" { "x" } else { "t" }
            );
            let Some(shapes) = index.variants.get(&id) else {
                continue;
            };
            for (rotation, shape) in shapes.iter().enumerate() {
                if !shape
                    .connectors
                    .iter()
                    .any(|connector| connector.side == direction.side())
                    || !old_shape.connectors.iter().all(|old_connector| {
                        shape.connectors.iter().any(|connector| {
                            connector.side == old_connector.side
                                && connector.offset_px == old_connector.offset_px
                                && connector.height_steps == old_connector.height_steps
                                && connector.signature == old_connector.signature
                        })
                    })
                {
                    continue;
                }
                let junction = PlacedRoad {
                    id: id.clone(),
                    rot_mirror: rotation as u8 | (old.rot_mirror & !((1 << 3) - 1)),
                    ..old.clone()
                };
                if let Some(transition) = end_join_between(index, &next, &junction, &continuation)?
                {
                    planned[endpoint] = junction;
                    planned[neighbor] = transition;
                    break 'existing;
                }
            }
        }
    }
    Ok(())
}

fn insert_end_joins(
    index: &CatalogIndex,
    planned: &mut [PlacedRoad],
    existing: &[GlobalRoadPiece],
    levelled: bool,
    join: bool,
) -> Result<(), WorldError> {
    // Keep an existing endpoint when extending it; the transition belongs to the new segment.
    // The endpoint lies on the existing road, so this applies regardless of the join toggle.
    if planned.len() > 1 {
        for (endpoint, neighbor) in [(0, 1), (planned.len() - 1, planned.len() - 2)] {
            let end = planned[endpoint].clone();
            let next = planned[neighbor].clone();
            let end_shape = definition(index, &end)?;
            let side = match (
                i64::from(next.x) - i64::from(end.x),
                i64::from(next.z) - i64::from(end.z),
            ) {
                (0, 1) => RoadSide::North,
                (1, 0) => RoadSide::East,
                (0, -1) => RoadSide::South,
                (-1, 0) => RoadSide::West,
                _ => continue,
            };
            let opposite_side = match side {
                RoadSide::North => RoadSide::South,
                RoadSide::East => RoadSide::West,
                RoadSide::South => RoadSide::North,
                RoadSide::West => RoadSide::East,
            };
            if levelled {
                let next_shape = definition(index, &next)?;
                let next_connector_height = next_shape
                    .connectors
                    .iter()
                    .find(|connector| connector.side == opposite_side)
                    .map(|connector| i32::from(next.base_height) + connector.height_steps);
                if let Some(next_connector_height) = next_connector_height {
                    for piece in existing {
                        if piece.position() != (end.x, end.z) {
                            continue;
                        }
                        let old = piece.placed();
                        if old.x != end.x || old.z != end.z {
                            continue;
                        }
                        let old_shape = definition(index, &old)?;
                        if old_shape.profile != end_shape.profile {
                            continue;
                        }
                        let Some(old_connector) = old_shape
                            .connectors
                            .iter()
                            .find(|connector| connector.side == side)
                        else {
                            continue;
                        };
                        if i32::from(old.base_height) + old_connector.height_steps
                            == next_connector_height
                            && roads_connected(&old, &next)?
                        {
                            planned[endpoint] = old;
                            break;
                        }
                    }
                }
            }
            if !matches!(end_shape.shape.as_str(), "straight" | "dead_end")
                || !end_shape.connectors.iter().any(|c| c.side == side)
            {
                continue;
            }
            let Some(axis) = straight_axis(definition(index, &next)?) else {
                continue;
            };
            if matches!(side, RoadSide::North | RoadSide::South) != axis {
                continue;
            }
            if existing.iter().any(|piece| {
                let old = piece.placed();
                old.x == next.x && old.z == next.z && old.base_height == next.base_height
            }) {
                continue;
            }
            for piece in existing {
                if piece.position() != (end.x, end.z) {
                    continue;
                }
                let old = piece.placed();
                if old.x != end.x || old.z != end.z || old.base_height != end.base_height {
                    continue;
                }
                let old_shape = definition(index, &old)?;
                if old_shape.profile != end_shape.profile && straight_axis(old_shape) == Some(axis)
                {
                    planned[endpoint] = old;
                    break;
                }
            }
        }
    }
    let original = planned.to_vec();
    for (position, road) in original.iter().enumerate() {
        let current_shape = definition(index, road)?;
        let Some(axis) = straight_axis(current_shape) else {
            continue;
        };
        let current_profile = current_shape.profile.as_str();
        let mut replacement = None;
        'neighbors: for (dx, dz, side, opposite_side) in [
            (0, 1, RoadSide::North, RoadSide::South),
            (1, 0, RoadSide::East, RoadSide::West),
            (0, -1, RoadSide::South, RoadSide::North),
            (-1, 0, RoadSide::West, RoadSide::East),
        ] {
            if matches!(side, RoadSide::North | RoadSide::South) != axis {
                continue;
            }
            let (Some(old_x), Some(old_z)) = (road.x.checked_add(dx), road.z.checked_add(dz))
            else {
                continue;
            };
            let (Some(next_x), Some(next_z)) = (road.x.checked_sub(dx), road.z.checked_sub(dz))
            else {
                continue;
            };
            let mut next_road = None;
            for next in &original {
                if next.x == next_x
                    && next.z == next_z
                    && next.base_height == road.base_height
                    && definition(index, next)?.profile == current_profile
                {
                    next_road = Some(next);
                    break;
                }
            }
            let Some(next_road) = next_road else {
                continue;
            };
            for old_piece in existing {
                if old_piece.position() != (old_x, old_z) {
                    continue;
                }
                let old = old_piece.placed();
                if old.x != old_x || old.z != old_z || old.base_height != road.base_height {
                    continue;
                }
                if original.iter().any(|planned_road| {
                    planned_road.x == old_x
                        && planned_road.z == old_z
                        && planned_road.base_height == old.base_height
                        && !same_placement(planned_road, &old)
                }) {
                    continue;
                }
                let old_shape = definition(index, &old)?;
                if old_shape.profile == current_profile {
                    continue;
                }
                if !matches!(old_shape.shape.as_str(), "straight" | "dead_end")
                    || (old_shape.shape == "straight" && through_axis(old_shape) != Some(axis))
                    || !old_shape
                        .connectors
                        .iter()
                        .any(|connector| connector.side == opposite_side)
                {
                    continue;
                }
                let overlapped = original
                    .iter()
                    .any(|planned_road| (planned_road.x, planned_road.z) == (old_x, old_z));
                if !join && !overlapped {
                    let mut connected_before = false;
                    for center_piece in existing {
                        if center_piece.position() != (road.x, road.z) {
                            continue;
                        }
                        if roads_connected(&center_piece.placed(), &old)? {
                            connected_before = true;
                            break;
                        }
                    }
                    if !connected_before {
                        continue;
                    }
                }
                if let Some(candidate) = end_join_between(index, road, &old, next_road)? {
                    replacement = Some(candidate);
                    break 'neighbors;
                }
            }
        }
        if let Some(candidate) = replacement {
            planned[position] = candidate;
        }
    }
    Ok(())
}

/// Two parallel ramps that leave or join the end of a highway become one ramp junction.
/// The highway-to-ramp transition tile and the first `RAMP_JUNCTION_LENGTH_TILES` rows of
/// both ramps are replaced whatever order the roads were built in. A split uses the piece
/// as authored, a merge the same piece with `ONEWAY_REVERSE`, and a second ramp on the
/// other side its mirrored variant; connector checks pick the one that fits.
fn insert_ramp_junctions(
    index: &CatalogIndex,
    planned: &mut Vec<PlacedRoad>,
    existing: &mut Vec<GlobalRoadPiece>,
) -> Result<(), WorldError> {
    const JUNCTION: &str = "core:highway/ramp_junction";
    let length = crate::constants::roads::RAMP_JUNCTION_LENGTH_TILES;
    let bridge = crate::constants::roads::BRIDGE_FLAG as u8;
    let is_transition = |shape: &RoadPiece| {
        shape.shape == "end_join"
            && shape
                .connectors
                .iter()
                .any(|port| port.signature.profile == "highway")
            && shape
                .connectors
                .iter()
                .any(|port| port.signature.profile == "ramp")
    };
    let side_offset = |side: RoadSide| match side {
        RoadSide::North => (0, 1),
        RoadSide::East => (1, 0),
        RoadSide::South => (0, -1),
        RoadSide::West => (-1, 0),
    };
    let shifted = |(x, z): (i32, i32), (dx, dz): (i32, i32), steps: i32| {
        x.checked_add(dx.checked_mul(steps)?)
            .zip(z.checked_add(dz.checked_mul(steps)?))
    };
    loop {
        let mut by_tile: BTreeMap<(i32, i32), Vec<(bool, usize)>> = BTreeMap::new();
        for (position, road) in planned.iter().enumerate() {
            if road.flags & bridge == 0 && definition(index, road)?.footprint.mask.len() == 1 {
                by_tile
                    .entry((road.x, road.z))
                    .or_default()
                    .push((true, position));
            }
        }
        for (position, road) in existing.iter().map(GlobalRoadPiece::placed).enumerate() {
            if road.flags & bridge == 0 && definition(index, &road)?.footprint.mask.len() == 1 {
                by_tile
                    .entry((road.x, road.z))
                    .or_default()
                    .push((false, position));
            }
        }
        let road_of = |(is_planned, position): (bool, usize)| {
            if is_planned {
                planned[position].clone()
            } else {
                existing[position].placed()
            }
        };
        // Planned roads come first, ahead of the existing roads they rebuild on the same tile.
        let at = |tile: (i32, i32), height: i16| -> Vec<(bool, usize)> {
            by_tile
                .get(&tile)
                .into_iter()
                .flatten()
                .copied()
                .filter(|&source| road_of(source).base_height == height)
                .collect()
        };
        let top = |tile: (i32, i32), height: i16| at(tile, height).first().copied().map(road_of);
        let mut found = None;
        'anchors: for sources in by_tile.values() {
            let Some(&first) = sources.first() else {
                continue;
            };
            let transition = road_of(first);
            let transition_shape = definition(index, &transition)?;
            let axial = |shape: &RoadPiece, (ax, az): (i32, i32)| {
                shape.connectors.iter().all(|port| {
                    let (x, z) = side_offset(port.side);
                    x * az == z * ax
                })
            };
            let joined = is_transition(transition_shape);
            // A highway built up to a ramp end meets it without a transition tile.
            if !joined
                && (transition_shape.profile != "ramp"
                    || !matches!(transition_shape.shape.as_str(), "straight" | "dead_end"))
            {
                continue;
            }
            let origin = (transition.x, transition.z);
            let height = transition.base_height;
            for highway_side in [
                RoadSide::North,
                RoadSide::East,
                RoadSide::South,
                RoadSide::West,
            ] {
                let (hx, hz) = side_offset(highway_side);
                let along = (-hx, -hz);
                if if joined {
                    !transition_shape.connectors.iter().any(|port| {
                        port.side == highway_side && port.signature.profile == "highway"
                    })
                } else {
                    !axial(transition_shape, along)
                } {
                    continue;
                }
                let Some(inlet_source) =
                    shifted(origin, along, -1).and_then(|tile| at(tile, height).first().copied())
                else {
                    continue;
                };
                let inlet = road_of(inlet_source);
                if definition(index, &inlet)?.profile != "highway" {
                    continue;
                }
                for across in [1, -1] {
                    let side = (along.1 * across, -along.0 * across);
                    let Some(other) = shifted(origin, side, 1) else {
                        continue;
                    };
                    let mut sources = at(origin, height);
                    let mut expected = BTreeSet::from([origin]);
                    let mut ends = Vec::new();
                    let mut covered = 1;
                    'columns: for column in [origin, other] {
                        for row in 0..length {
                            let Some(tile) = shifted(column, along, row) else {
                                continue 'anchors;
                            };
                            expected.insert(tile);
                            if column == origin && row == 0 {
                                continue;
                            }
                            let here = at(tile, height);
                            let Some(&source) = here.first() else {
                                break 'columns;
                            };
                            let road = road_of(source);
                            let shape = definition(index, &road)?;
                            if shape.profile != "ramp"
                                || !matches!(shape.shape.as_str(), "straight" | "dead_end")
                                || !axial(shape, along)
                            {
                                break 'columns;
                            }
                            covered += 1;
                            sources.extend(here);
                            if row == length - 1 {
                                ends.push((tile, road));
                            }
                        }
                    }
                    if covered != expected.len()
                        || !(inlet_source.0 || sources.iter().any(|&(is_planned, _)| is_planned))
                    {
                        continue;
                    }
                    let (min_x, max_z) =
                        expected.iter().fold((i32::MAX, i32::MIN), |(x, z), tile| {
                            (x.min(tile.0), z.max(tile.1))
                        });
                    for rotation in 0..8u8 {
                        for reverse in [0, ONEWAY_REVERSE] {
                            let mut candidate = PlacedRoad {
                                id: JUNCTION.into(),
                                x: 0,
                                z: 0,
                                rot_mirror: (transition.rot_mirror & !((1 << 3) - 1)) | rotation,
                                flags: (transition.flags & !ONEWAY_REVERSE) | reverse,
                                ..transition.clone()
                            };
                            let tiles = footprint(index, &candidate)?;
                            let (Some(x0), Some(z0)) = (
                                tiles.iter().map(|tile| tile.0).min(),
                                tiles.iter().map(|tile| tile.1).max(),
                            ) else {
                                continue;
                            };
                            let (Some(x), Some(z)) = (min_x.checked_sub(x0), max_z.checked_sub(z0))
                            else {
                                continue;
                            };
                            candidate.x = x;
                            candidate.z = z;
                            if footprint(index, &candidate)?
                                .into_iter()
                                .collect::<BTreeSet<_>>()
                                != expected
                                || !roads_connected(&candidate, &inlet)?
                            {
                                continue;
                            }
                            let mut fits = true;
                            for (tile, end) in &ends {
                                let Some(next) = shifted(*tile, along, 1) else {
                                    fits = false;
                                    break;
                                };
                                // Without a following tile the last ramp tile, moved one row on,
                                // stands in for it so the junction keeps that ramp's direction.
                                let follower = match top(next, height) {
                                    Some(road) => Some(road),
                                    None if definition(index, end)?.shape == "straight" => {
                                        Some(PlacedRoad {
                                            x: next.0,
                                            z: next.1,
                                            ..end.clone()
                                        })
                                    }
                                    None => None,
                                };
                                if let Some(follower) = follower {
                                    if !roads_connected(&candidate, &follower)? {
                                        fits = false;
                                        break;
                                    }
                                }
                            }
                            if fits {
                                found = Some((candidate, sources));
                                break 'anchors;
                            }
                        }
                    }
                }
            }
        }
        let Some((candidate, sources)) = found else {
            return Ok(());
        };
        let mut planned_indices = Vec::new();
        let mut existing_indices = Vec::new();
        for (is_planned, position) in sources {
            if is_planned {
                planned_indices.push(position);
            } else {
                existing_indices.push(position);
            }
        }
        planned_indices.sort_unstable();
        planned_indices.dedup();
        existing_indices.sort_unstable();
        existing_indices.dedup();
        for &position in existing_indices.iter().rev() {
            existing.remove(position);
        }
        let first = planned_indices.first().copied().unwrap_or(planned.len());
        for &position in planned_indices.iter().rev() {
            planned.remove(position);
        }
        planned.insert(first, candidate);
    }
}

/// Where the segment passes over an existing road of another profile, the tile becomes a
/// junction of the existing profile with the union of both connector sets, and the new
/// branches start with `end_join` on their next tile. This attaches the segment to the
/// overlapped road whatever the join toggle is and never cuts the existing approaches.
fn join_overlapped_roads(
    index: &CatalogIndex,
    profile: &str,
    planned: &mut [PlacedRoad],
    existing: &[GlobalRoadPiece],
) -> Result<(), WorldError> {
    let special = |profile: &str| matches!(profile, "highway" | "ramp");
    if special(profile) {
        return Ok(());
    }
    let side_offset = |side: RoadSide| match side {
        RoadSide::North => (0, 1),
        RoadSide::East => (1, 0),
        RoadSide::South => (0, -1),
        RoadSide::West => (-1, 0),
    };
    let side_between = |from: &PlacedRoad, to: &PlacedRoad| match (
        i64::from(to.x) - i64::from(from.x),
        i64::from(to.z) - i64::from(from.z),
    ) {
        (0, 1) => Some(RoadSide::North),
        (1, 0) => Some(RoadSide::East),
        (0, -1) => Some(RoadSide::South),
        (-1, 0) => Some(RoadSide::West),
        _ => None,
    };
    for position in 0..planned.len() {
        let road = planned[position].clone();
        if is_diagonal_road(&road.id) || definition(index, &road)?.footprint.mask.len() != 1 {
            continue;
        }
        let mut path_neighbors = Vec::new();
        for neighbor in [position.checked_sub(1), position.checked_add(1)]
            .into_iter()
            .flatten()
        {
            let Some(next) = planned.get(neighbor) else {
                continue;
            };
            if let Some(side) = side_between(&road, next) {
                path_neighbors.push((side, neighbor));
            }
        }
        if path_neighbors.is_empty() {
            continue;
        }
        for piece in existing {
            if piece.position() != (road.x, road.z) {
                continue;
            }
            let old = piece.placed();
            if old.base_height != road.base_height
                || is_diagonal_road(&old.id)
                || old.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
            {
                continue;
            }
            let old_shape = definition(index, &old)?;
            if old_shape.footprint.mask.len() != 1
                || (old_shape.profile == profile && old_shape.shape != "dead_end")
                || special(&old_shape.profile)
                || !matches!(
                    old_shape.shape.as_str(),
                    "dead_end" | "straight" | "turn_90" | "t"
                )
            {
                continue;
            }
            let mut old_neighbors = Vec::new();
            for neighbor in existing {
                let neighbor = neighbor.placed();
                if side_between(&old, &neighbor).is_none()
                    || planned
                        .iter()
                        .any(|road| (road.x, road.z) == (neighbor.x, neighbor.z))
                    || !roads_connected(&old, &neighbor)?
                {
                    continue;
                }
                old_neighbors.push(neighbor);
            }
            let mut attached = true;
            for neighbor in &old_neighbors {
                attached &= roads_connected(&road, neighbor)?;
            }
            for &(_, neighbor) in &path_neighbors {
                attached &= roads_connected(&road, &planned[neighbor])?;
            }
            if attached {
                break;
            }
            let mut sides = old_shape
                .connectors
                .iter()
                .map(|connector| connector.side)
                .collect::<Vec<_>>();
            for &(side, _) in &path_neighbors {
                if !sides.contains(&side) {
                    sides.push(side);
                }
            }
            let has = |side| sides.contains(&side);
            let shape = match sides.len() {
                2 if has(RoadSide::North) == has(RoadSide::South) => "straight",
                2 => "turn_90",
                3 => "t",
                4 => "x",
                _ => continue,
            };
            let id = format!("core:{}/{shape}", old_shape.profile);
            let Some(variants) = index.variants.get(&id) else {
                continue;
            };
            let flags = if road_profile(&old_shape.profile)
                .is_some_and(|profile| profile.backward_lanes == 0)
            {
                vec![old.flags, old.flags ^ ONEWAY_REVERSE]
            } else {
                vec![old.flags]
            };
            let mut replacement = None;
            'candidates: for (rotation, variant) in variants.iter().enumerate() {
                if !sides.iter().all(|side| {
                    variant
                        .connectors
                        .iter()
                        .any(|connector| connector.side == *side)
                }) || !variant
                    .connectors
                    .iter()
                    .all(|connector| sides.contains(&connector.side))
                {
                    continue;
                }
                for &flags in &flags {
                    let candidate = PlacedRoad {
                        id: id.clone(),
                        rot_mirror: rotation as u8 | (old.rot_mirror & !((1 << 3) - 1)),
                        flags,
                        ..old.clone()
                    };
                    let mut connected = true;
                    for neighbor in &old_neighbors {
                        connected &= roads_connected(&candidate, neighbor)?;
                    }
                    if !connected {
                        continue;
                    }
                    let mut transitions = Vec::new();
                    for &(side, neighbor) in &path_neighbors {
                        let next = &planned[neighbor];
                        if roads_connected(&candidate, next)? {
                            continue;
                        }
                        let (dx, dz) = side_offset(side);
                        let beyond = if neighbor > position {
                            neighbor.checked_add(1)
                        } else {
                            neighbor.checked_sub(1)
                        };
                        let continuation = match beyond.and_then(|beyond| planned.get(beyond)) {
                            Some(road) => road.clone(),
                            None => {
                                let (Some(x), Some(z)) =
                                    (next.x.checked_add(dx), next.z.checked_add(dz))
                                else {
                                    continue 'candidates;
                                };
                                PlacedRoad {
                                    x,
                                    z,
                                    ..next.clone()
                                }
                            }
                        };
                        let Some(transition) =
                            end_join_between(index, next, &candidate, &continuation)?
                        else {
                            continue 'candidates;
                        };
                        // A transition may only cover an existing straight or dead end
                        // along its own axis, never cut another road under the path.
                        let transition_shape = definition(index, &transition)?;
                        for piece in existing {
                            if piece.position() != (next.x, next.z) {
                                continue;
                            }
                            let under = piece.placed();
                            if under.base_height != next.base_height {
                                continue;
                            }
                            let under_shape = definition(index, &under)?;
                            if !matches!(under_shape.shape.as_str(), "straight" | "dead_end")
                                || !under_shape.connectors.iter().all(|connector| {
                                    transition_shape
                                        .connectors
                                        .iter()
                                        .any(|other| other.side == connector.side)
                                })
                            {
                                continue 'candidates;
                            }
                        }
                        transitions.push((neighbor, transition));
                    }
                    replacement = Some((candidate, transitions));
                    break 'candidates;
                }
            }
            if let Some((candidate, transitions)) = replacement {
                planned[position] = candidate;
                for (neighbor, transition) in transitions {
                    planned[neighbor] = transition;
                }
                break;
            }
        }
    }
    Ok(())
}

fn preserve_overlaid_intersections(
    index: &CatalogIndex,
    planned: &mut [PlacedRoad],
    existing: &[GlobalRoadPiece],
) -> Result<(), WorldError> {
    let path = planned.to_vec();
    for (position, road) in path.iter().enumerate() {
        let road_shape = definition(index, road)?;
        if straight_axis(road_shape).is_none() {
            continue;
        }
        let profile = road_shape.profile.as_str();
        let mut path_neighbors = Vec::new();
        for neighbor in &path {
            if neighbor.x == road.x && neighbor.z == road.z {
                continue;
            }
            let offset = (
                i64::from(neighbor.x) - i64::from(road.x),
                i64::from(neighbor.z) - i64::from(road.z),
            );
            if !matches!(offset, (0, 1) | (1, 0) | (0, -1) | (-1, 0))
                || !roads_connected(road, neighbor)?
            {
                continue;
            }
            path_neighbors.push(neighbor.clone());
        }
        if path_neighbors.is_empty() {
            continue;
        }

        for piece in existing {
            if piece.position() != (road.x, road.z) {
                continue;
            }
            let old = piece.placed();
            if old.base_height != road.base_height {
                continue;
            }
            let old_shape = definition(index, &old)?;
            if !matches!(old_shape.shape.as_str(), "t" | "x")
                || old_shape.profile == profile
                || road_profile(&old_shape.profile)
                    .zip(road_profile(profile))
                    .is_some_and(|(old, new)| old.priority_class > new.priority_class)
            {
                continue;
            }
            let mut existing_neighbors = Vec::new();
            for neighbor in existing {
                let neighbor = neighbor.placed();
                if neighbor == old
                    || path.iter().any(|planned| {
                        planned.x == neighbor.x
                            && planned.z == neighbor.z
                            && planned.base_height == neighbor.base_height
                    })
                    || !roads_connected(&old, &neighbor)?
                {
                    continue;
                }
                existing_neighbors.push(neighbor);
            }
            if existing_neighbors.is_empty() {
                continue;
            }

            let mut replacement = None;
            'variants: for (id, shapes) in &index.variants {
                for (rotation, shape) in shapes.iter().enumerate() {
                    if shape.shape != old_shape.shape
                        || shape.footprint.mask != old_shape.footprint.mask
                    {
                        continue;
                    }
                    let candidate = PlacedRoad {
                        id: id.clone(),
                        x: road.x,
                        z: road.z,
                        rot_mirror: rotation as u8 | (road.rot_mirror & !((1 << 3) - 1)),
                        base_height: road.base_height,
                        flags: road.flags,
                        regional_id: old.regional_id,
                        overrides_index: old.overrides_index,
                    };
                    let mut connected = true;
                    for neighbor in path_neighbors.iter().chain(&existing_neighbors) {
                        if !roads_connected(&candidate, neighbor)? {
                            connected = false;
                            break;
                        }
                    }
                    if !connected {
                        continue;
                    }
                    replacement = Some(candidate);
                    break 'variants;
                }
            }
            if let Some(candidate) = replacement {
                planned[position] = candidate;
                break;
            }
        }
    }
    Ok(())
}

fn insert_intersections(
    index: &CatalogIndex,
    bounds: crate::world::WorldBounds,
    planned: &mut Vec<PlacedRoad>,
    existing: &mut Vec<GlobalRoadPiece>,
    connections: &mut PlannerMemo,
) -> Result<(), WorldError> {
    let mut planned_tiles = PieceTiles::new(index, connections, planned.iter().cloned())?;
    // Built once: replacements only remove existing pieces (tracked in `removed`) and add
    // junctions whose tiles stay within one piece size of the plan, which the wider margin covers.
    let existing_tiles = PieceTiles::around_with_margin(
        index,
        connections,
        existing.iter().map(GlobalRoadPiece::placed),
        &planned_tiles,
        index.max_width.max(index.max_depth),
    )?;
    let mut removed = vec![false; existing.len()];
    // Replaced plan pieces become gaps until the end, so plan indices stay stable as well.
    let mut alive = vec![true; planned.len()];
    let previous_alive = |alive: &[bool], i: usize| (0..i).rev().find(|&previous| alive[previous]);
    let next_alive = |alive: &[bool], i: usize| (i + 1..alive.len()).find(|&next| alive[next]);
    let mut position = 0;
    while position < planned.len() {
        if !alive[position] {
            position += 1;
            continue;
        }
        let current = &planned[position];
        let current_shape = definition(index, current)?;
        let Some(current_axis) = straight_axis(current_shape) else {
            position += 1;
            continue;
        };
        let current_tiles = footprint(index, current)?;
        let mut replacement = None;
        'crossings: for old_index in existing_tiles.near(&current_tiles) {
            if removed[old_index] {
                continue;
            }
            let old = existing[old_index].placed();
            if old.base_height != current.base_height {
                continue;
            }
            let old_shape = definition(index, &old)?;
            let Some(old_axis) = through_axis(old_shape) else {
                continue;
            };
            if !matches!(old_shape.shape.as_str(), "straight" | "t") {
                continue;
            }
            if old_axis == current_axis {
                continue;
            }
            let old_tiles = &existing_tiles.tiles[old_index];
            let Some(&overlap) = current_tiles.iter().find(|tile| old_tiles.contains(tile)) else {
                continue;
            };
            for (id, shapes) in &index.variants {
                if !matches!(
                    shapes[0].shape.as_str(),
                    "t" | "x" | "side_join" | "ramp_junction"
                ) || (matches!(shapes[0].shape.as_str(), "t" | "side_join")
                    && previous_alive(&alive, position).is_some()
                    && next_alive(&alive, position).is_some())
                    || (old_shape.profile != "highway" && shapes[0].shape == "side_join")
                    // Diagonal side joins belong to diagonal paths; here a straight
                    // highway would take one over the end tile instead of a turn.
                    || shapes[0]
                        .connectors
                        .iter()
                        .any(|connector| connector.id.starts_with("diagonal_"))
                {
                    continue;
                }
                for (rotation, shape) in shapes.iter().enumerate() {
                    if !intersection_has_side_on_axis(shape, &current_shape.profile, current_axis)
                        || !intersection_has_axis(shape, &old_shape.profile, old_axis)
                    {
                        continue;
                    }
                    for &[dx, dz] in &shape.footprint.mask {
                        let Some((x, z)) = anchor(
                            i64::from(overlap.0) - i64::from(dx),
                            i64::from(overlap.1) + i64::from(dz),
                        ) else {
                            continue;
                        };
                        let candidate = PlacedRoad {
                            id: id.clone(),
                            x,
                            z,
                            rot_mirror: rotation as u8 | (old.rot_mirror & !((1 << 3) - 1)),
                            base_height: current.base_height,
                            flags: old.flags,
                            regional_id: old.regional_id,
                            overrides_index: old.overrides_index,
                        };
                        let Some(candidate_tiles) = planner_footprint(index, &candidate)? else {
                            continue;
                        };
                        if candidate_tiles
                            .iter()
                            .any(|&(x, z)| !bounds.contains_tile(x, z))
                        {
                            continue;
                        }
                        let mut old_indices = Vec::new();
                        let mut old_covered = BTreeSet::new();
                        let mut valid = true;
                        for i in existing_tiles.near(&candidate_tiles) {
                            if removed[i] {
                                continue;
                            }
                            let piece = &existing[i];
                            let road = piece.placed();
                            if road.base_height != candidate.base_height {
                                continue;
                            }
                            let tiles = &existing_tiles.tiles[i];
                            if tiles.is_disjoint(&candidate_tiles) {
                                continue;
                            }
                            let road_shape = definition(index, &road)?;
                            if road_shape.profile != old_shape.profile
                                || !matches!(road_shape.shape.as_str(), "straight" | "t")
                                || through_axis(road_shape) != Some(old_axis)
                                || !tiles.is_subset(&candidate_tiles)
                                || (road.flags & !ONEWAY_REVERSE) != (old.flags & !ONEWAY_REVERSE)
                                || road.regional_id != old.regional_id
                                || road.overrides_index != old.overrides_index
                                || (road.rot_mirror & !((1 << 3) - 1))
                                    != (old.rot_mirror & !((1 << 3) - 1))
                                || (road.overrides_index
                                    != crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX
                                        as u16
                                    && (piece.cx != candidate.x.div_euclid(CHUNK_SIDE as i32)
                                        || piece.cz != candidate.z.div_euclid(CHUNK_SIDE as i32)))
                            {
                                valid = false;
                                break;
                            }
                            old_covered.extend(tiles.iter().copied());
                            old_indices.push(i);
                        }
                        if !valid
                            || old_covered.is_empty()
                            || !old_covered.is_subset(&candidate_tiles)
                        {
                            continue;
                        }
                        let mut planned_indices = Vec::new();
                        for i in planned_tiles.near(&candidate_tiles) {
                            if !alive[i] {
                                continue;
                            }
                            let road = &planned[i];
                            let tiles = &planned_tiles.tiles[i];
                            if tiles.is_disjoint(&candidate_tiles) {
                                continue;
                            }
                            let road_shape = definition(index, road)?;
                            if straight_axis(road_shape) != Some(current_axis)
                                || !tiles.is_subset(&candidate_tiles)
                            {
                                valid = false;
                                break;
                            }
                            planned_indices.push(i);
                        }
                        if !valid || planned_indices.is_empty() {
                            continue;
                        }
                        let flags = if super::reversible_piece(shape) {
                            vec![old.flags, old.flags ^ ONEWAY_REVERSE]
                        } else {
                            vec![old.flags & !ONEWAY_REVERSE]
                        };
                        for flag in flags {
                            let mut candidate = candidate.clone();
                            candidate.flags = flag;
                            if road_profile(&old_shape.profile)
                                .is_some_and(|profile| profile.backward_lanes == 0)
                                && one_way_flow_axis(&old, old_shape, &old_shape.profile, old_axis)
                                    != one_way_flow_axis(
                                        &candidate,
                                        shape,
                                        &old_shape.profile,
                                        old_axis,
                                    )
                            {
                                continue;
                            }
                            let mut connected = true;
                            for &i in &planned_indices {
                                for neighbor in [previous_alive(&alive, i), next_alive(&alive, i)] {
                                    let Some(neighbor) = neighbor else { continue };
                                    if planned_indices.contains(&neighbor) {
                                        continue;
                                    }
                                    if let Some(road) = planned.get(neighbor) {
                                        if !connections.roads(&candidate, road)? {
                                            connected = false;
                                        }
                                    }
                                }
                            }
                            for &i in &old_indices {
                                for j in existing_tiles.linked(i, connections)? {
                                    if removed[j] || old_indices.contains(&j) {
                                        continue;
                                    }
                                    if !connections.roads(&candidate, &existing_tiles.roads[j])? {
                                        connected = false;
                                    }
                                }
                            }
                            if connected {
                                replacement = Some((candidate, old_indices, planned_indices));
                                break 'crossings;
                            }
                        }
                    }
                }
            }
        }
        if let Some((candidate, old_indices, planned_indices)) = replacement {
            for &i in &old_indices {
                removed[i] = true;
            }
            let first = planned_indices[0];
            for &i in &planned_indices[1..] {
                alive[i] = false;
                planned_tiles.clear(i);
            }
            planned_tiles.replace(index, connections, first, candidate.clone())?;
            planned[first] = candidate;
            position = first + 1;
        } else {
            position += 1;
        }
    }
    let mut slot = 0;
    planned.retain(|_| {
        let keep = alive[slot];
        slot += 1;
        keep
    });
    let mut slot = 0;
    existing.retain(|_| {
        let keep = !removed[slot];
        slot += 1;
        keep
    });
    Ok(())
}

fn insert_diagonal_end_joins(
    index: &CatalogIndex,
    planned: &mut [PlacedRoad],
    existing: &mut Vec<GlobalRoadPiece>,
) -> Result<(), WorldError> {
    if planned.len() < 2 {
        return Ok(());
    }
    for (endpoint, neighbor) in [(0, 1), (planned.len() - 1, planned.len() - 2)] {
        let end = &planned[endpoint];
        let end_shape = definition(index, end)?;
        let mut replacement = None;
        'old: for (old_index, piece) in existing.iter().enumerate() {
            let old = piece.placed();
            if old.x != end.x || old.z != end.z || old.base_height != end.base_height {
                continue;
            }
            let old_shape = definition(index, &old)?;
            if !matches!(
                (end_shape.shape.as_str(), old_shape.shape.as_str()),
                ("diag", "straight" | "dead_end") | ("straight", "diag" | "diag_in")
            ) {
                continue;
            }
            let mut neighbors = Vec::new();
            for other in existing.iter().map(GlobalRoadPiece::placed) {
                if other != old && roads_connected(&old, &other)? {
                    if planned.iter().any(|road| {
                        road.x == other.x
                            && road.z == other.z
                            && road.base_height == other.base_height
                    }) {
                        continue 'old;
                    }
                    neighbors.push(other);
                }
            }
            if neighbors.len() != 1 {
                continue;
            }
            for (id, shapes) in &index.variants {
                for (rotation, shape) in shapes.iter().enumerate() {
                    if !matches!(shape.shape.as_str(), "diag_in" | "end_join" | "straight")
                        || !shape.connectors.iter().all(|connector| {
                            connector.signature.profile == end_shape.profile
                                || connector.signature.profile == old_shape.profile
                        })
                    {
                        continue;
                    }
                    for flags in [old.flags, old.flags ^ ONEWAY_REVERSE] {
                        let candidate = PlacedRoad {
                            id: id.clone(),
                            rot_mirror: rotation as u8 | (old.rot_mirror & !((1 << 3) - 1)),
                            flags,
                            ..old.clone()
                        };
                        if roads_connected(&candidate, &planned[neighbor])?
                            && roads_connected(&candidate, &neighbors[0])?
                        {
                            replacement = Some((
                                old_index,
                                candidate,
                                shape.shape == "diag_in",
                                neighbors[0].clone(),
                            ));
                            break 'old;
                        }
                    }
                }
            }
        }
        if let Some((old_index, candidate, diagonal_turn, old_neighbor)) = replacement {
            existing.remove(old_index);
            planned[endpoint] = candidate;
            if !diagonal_turn {
                if definition(index, &planned[neighbor])?.shape == "diag" {
                    planned[neighbor].id = format!(
                        "core:{}/diag_in",
                        definition(index, &planned[neighbor])?.profile
                    );
                }
                for piece in existing.iter_mut() {
                    if piece.placed() == old_neighbor
                        && definition(index, &old_neighbor)?.shape == "diag"
                    {
                        piece.id =
                            format!("core:{}/diag_in", definition(index, &old_neighbor)?.profile);
                    }
                }
            }
        }
    }
    Ok(())
}

fn diagonal_junction_connects(
    index: &CatalogIndex,
    junction: &PlacedRoad,
    neighbor: &PlacedRoad,
    diagonal: bool,
) -> Result<bool, WorldError> {
    let shape = definition(index, junction)?;
    let neighbor_shape = definition(index, neighbor)?;
    Ok(shape
        .connectors
        .iter()
        .filter(|connector| connector.id.starts_with("diagonal_") == diagonal)
        .any(|connector| {
            neighbor_shape.connectors.iter().any(|other| {
                connectors_match(junction, shape, connector, neighbor, neighbor_shape, other)
            })
        }))
}

fn insert_diagonal_intersections(
    index: &CatalogIndex,
    bounds: crate::world::WorldBounds,
    planned: &mut Vec<PlacedRoad>,
    existing: &mut Vec<GlobalRoadPiece>,
    connections: &mut PlannerMemo,
) -> Result<(), WorldError> {
    let mut planned_tiles = PieceTiles::new(index, connections, planned.iter().cloned())?;
    let mut existing_tiles = PieceTiles::around(
        index,
        connections,
        existing.iter().map(GlobalRoadPiece::placed),
        &planned_tiles,
    )?;
    let mut position = 0;
    while position < planned.len() {
        let current = &planned[position];
        let current_shape = definition(index, current)?;
        let mut replacement = None;
        'crossings: for old_index in existing_tiles.near(planned_tiles.cover[position].iter()) {
            let old = existing[old_index].placed();
            if old.base_height != current.base_height {
                continue;
            }
            let old_shape = definition(index, &old)?;
            let (straight, diagonal, straight_shape) =
                match (current_shape.shape.as_str(), old_shape.shape.as_str()) {
                    ("straight", "diag" | "diag_in") => (current, &old, current_shape),
                    ("diag" | "diag_in", "straight") => (&old, current, old_shape),
                    _ => continue,
                };
            let straight_profile = definition(index, straight)?.profile.as_str();
            let diagonal_profile = definition(index, diagonal)?.profile.as_str();
            let Some(straight_vertical) = straight_axis(straight_shape) else {
                continue;
            };
            let straight_tiles: BTreeSet<_> = footprint(index, straight)?.into_iter().collect();
            let diagonal_triangles = footprint_triangles(index, diagonal)?;
            let straight_triangles = footprint_triangles(index, straight)?;
            let Some((overlap_tile, _)) = diagonal_triangles.iter().find(|triangle| {
                straight_triangles.contains(triangle) && straight_tiles.contains(&triangle.0)
            }) else {
                continue;
            };
            let junctions = connections.diagonal_junctions(
                index,
                straight_profile,
                diagonal_profile,
                straight_vertical,
            );
            for (id, rotation) in junctions.iter() {
                let rotation = *rotation;
                let shape = &index.variants[id][rotation];
                for &[dx, dz] in &shape.footprint.mask {
                    let Some((x, z)) = anchor(
                        i64::from(overlap_tile.0) - i64::from(dx),
                        i64::from(overlap_tile.1) + i64::from(dz),
                    ) else {
                        continue;
                    };
                    let candidate_tiles = BTreeSet::from_iter(
                        shape.footprint.mask.iter().filter_map(|&[tile_x, tile_z]| {
                            Some((
                                x.checked_add(i32::try_from(tile_x).ok()?)?,
                                z.checked_sub(i32::try_from(tile_z).ok()?)?,
                            ))
                        }),
                    );
                    if candidate_tiles.len() != shape.footprint.mask.len()
                        || candidate_tiles
                            .iter()
                            .any(|&(tile_x, tile_z)| !bounds.contains_tile(tile_x, tile_z))
                    {
                        continue;
                    }
                    let mut planned_indices = Vec::new();
                    let mut existing_indices = Vec::new();
                    let mut covered_straight = BTreeSet::new();
                    let mut has_diagonal = false;
                    let mut valid = true;
                    for road_index in planned_tiles.near(&candidate_tiles) {
                        let road = &planned[road_index];
                        if road.base_height != current.base_height {
                            continue;
                        }
                        let tiles = &planned_tiles.tiles[road_index];
                        if tiles.is_disjoint(&candidate_tiles) {
                            continue;
                        }
                        let road_shape = definition(index, road)?;
                        if !tiles.is_subset(&candidate_tiles) {
                            valid = false;
                            break;
                        }
                        if road_shape.profile == straight_profile
                            && road_shape.shape == "straight"
                            && straight_axis(road_shape) == Some(straight_vertical)
                        {
                            covered_straight.extend(tiles.iter().copied());
                        } else if road_shape.profile == diagonal_profile
                            && matches!(road_shape.shape.as_str(), "diag" | "diag_in")
                        {
                            has_diagonal = true;
                        } else {
                            valid = false;
                            break;
                        }
                        planned_indices.push(road_index);
                    }
                    if !valid {
                        continue;
                    }
                    for road_index in existing_tiles.near(&candidate_tiles) {
                        let road = existing[road_index].placed();
                        if road.base_height != current.base_height {
                            continue;
                        }
                        let tiles = &existing_tiles.tiles[road_index];
                        if tiles.is_disjoint(&candidate_tiles) {
                            continue;
                        }
                        let road_shape = definition(index, &road)?;
                        if !tiles.is_subset(&candidate_tiles) {
                            valid = false;
                            break;
                        }
                        if road_shape.profile == straight_profile
                            && road_shape.shape == "straight"
                            && straight_axis(road_shape) == Some(straight_vertical)
                        {
                            covered_straight.extend(tiles.iter().copied());
                        } else if road_shape.profile == diagonal_profile
                            && matches!(road_shape.shape.as_str(), "diag" | "diag_in")
                        {
                            has_diagonal = true;
                        } else {
                            valid = false;
                            break;
                        }
                        existing_indices.push(road_index);
                    }
                    if !valid
                        || planned_indices.is_empty()
                        || existing_indices.is_empty()
                        || !has_diagonal
                        || covered_straight != candidate_tiles
                    {
                        continue;
                    }
                    let source = if let Some(&first) = existing_indices.first() {
                        existing[first].placed()
                    } else {
                        planned[planned_indices[0]].clone()
                    };
                    // A local taper can join a regional highway without taking ownership
                    // of the regional carriageway. The replacement keeps the trunk's tag.
                    let regional_highway_taper = source.regional_id != 0
                        && shape.shape == "diag_t"
                        && straight_profile == "highway"
                        && diagonal_profile == "highway";
                    if planned_indices.iter().any(|&road_index| {
                        let road = &planned[road_index];
                        (road.regional_id != source.regional_id
                            && !(regional_highway_taper && road.regional_id == 0))
                            || road.overrides_index != source.overrides_index
                    }) || existing_indices.iter().any(|&road_index| {
                        let road = &existing[road_index].piece;
                        road.regional_id != source.regional_id
                            || road.overrides_index != source.overrides_index
                    }) {
                        continue;
                    }
                    let candidate = PlacedRoad {
                        id: id.clone(),
                        x,
                        z,
                        rot_mirror: rotation as u8 | (source.rot_mirror & !((1 << 3) - 1)),
                        base_height: current.base_height,
                        flags: source.flags,
                        regional_id: source.regional_id,
                        overrides_index: source.overrides_index,
                    };
                    let flags = if super::reversible_piece(shape) {
                        vec![source.flags, source.flags ^ ONEWAY_REVERSE]
                    } else {
                        vec![source.flags & !ONEWAY_REVERSE]
                    };
                    for flags in flags {
                        let mut candidate = candidate.clone();
                        candidate.flags = flags;
                        let planned_set: BTreeSet<_> = planned_indices.iter().copied().collect();
                        let existing_set: BTreeSet<_> = existing_indices.iter().copied().collect();
                        let mut connected = true;
                        for &road_index in &planned_indices {
                            let diagonal = matches!(
                                definition(index, &planned[road_index])?.shape.as_str(),
                                "diag" | "diag_in"
                            );
                            for neighbor_index in planned_tiles.linked(road_index, connections)? {
                                if planned_set.contains(&neighbor_index) {
                                    continue;
                                }
                                if !connections.diagonal_junction(
                                    index,
                                    &candidate,
                                    &planned[neighbor_index],
                                    diagonal,
                                )? {
                                    connected = false;
                                }
                            }
                        }
                        for &road_index in &existing_indices {
                            let diagonal = matches!(
                                definition(index, &existing_tiles.roads[road_index])?
                                    .shape
                                    .as_str(),
                                "diag" | "diag_in"
                            );
                            for neighbor_index in existing_tiles.linked(road_index, connections)? {
                                if existing_set.contains(&neighbor_index) {
                                    continue;
                                }
                                if !connections.diagonal_junction(
                                    index,
                                    &candidate,
                                    &existing_tiles.roads[neighbor_index],
                                    diagonal,
                                )? {
                                    connected = false;
                                }
                            }
                        }
                        if connected {
                            replacement = Some((
                                candidate,
                                existing_indices.clone(),
                                planned_indices.clone(),
                            ));
                            break 'crossings;
                        }
                    }
                }
            }
        }
        if let Some((candidate, existing_indices, planned_indices)) = replacement {
            for &road_index in existing_indices.iter().rev() {
                existing.remove(road_index);
            }
            let first = planned_indices[0];
            for &road_index in planned_indices.iter().rev() {
                planned.remove(road_index);
            }
            planned.insert(first, candidate);
            planned_tiles = PieceTiles::new(index, connections, planned.iter().cloned())?;
            existing_tiles = PieceTiles::around(
                index,
                connections,
                existing.iter().map(GlobalRoadPiece::placed),
                &planned_tiles,
            )?;
            position = first + 1;
        } else {
            position += 1;
        }
    }
    Ok(())
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn preview_road(
        &mut self,
        path: &[(i32, i32)],
        profile: &str,
        height_mode: RoadHeightMode,
        level: f64,
    ) -> Result<RoadPreview, WorldError> {
        Ok(prepare(self, path, profile, height_mode, level)?.preview)
    }

    pub fn build_road_path(
        &mut self,
        path: &[(i32, i32)],
        profile: &str,
        height_mode: RoadHeightMode,
        level: f64,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let plan = prepare(self, path, profile, height_mode, level)?;
        if plan.preview.status == "red" {
            return Err(WorldError::RoadRejected(plan.preview.reasons[0].clone()));
        }
        apply_prepared_road_changes(self, plan.edits)?;
        Ok(plan.changed)
    }

    pub(crate) fn preview_paired_highway(
        &mut self,
        path: &[(i32, i32)],
        companion: &[(i32, i32)],
    ) -> Result<RoadPreview, WorldError> {
        Ok(prepare_with_preparation(
            self,
            path,
            "highway",
            RoadPreparationOptions {
                height_mode: RoadHeightMode::Follow,
                level: 0.0,
                level_options: None,
                companion: Some(companion),
            },
        )?
        .preview)
    }

    pub(crate) fn build_paired_highway(
        &mut self,
        path: &[(i32, i32)],
        companion: &[(i32, i32)],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let plan = prepare_with_preparation(
            self,
            path,
            "highway",
            RoadPreparationOptions {
                height_mode: RoadHeightMode::Follow,
                level: 0.0,
                level_options: None,
                companion: Some(companion),
            },
        )?;
        if plan.preview.status == "red" {
            return Err(WorldError::RoadRejected(plan.preview.reasons[0].clone()));
        }
        apply_prepared_road_changes(self, plan.edits)?;
        Ok(plan.changed)
    }

    pub fn preview_road_levels(
        &mut self,
        path: &[(i32, i32)],
        profile: &str,
        options: RoadLevelOptions,
    ) -> Result<RoadPreview, WorldError> {
        Ok(prepare_with_options(
            self,
            path,
            profile,
            RoadHeightMode::Follow,
            0.0,
            Some(options),
        )?
        .preview)
    }

    pub fn build_road_path_levels(
        &mut self,
        path: &[(i32, i32)],
        profile: &str,
        options: RoadLevelOptions,
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let plan = prepare_with_options(
            self,
            path,
            profile,
            RoadHeightMode::Follow,
            0.0,
            Some(options),
        )?;
        if plan.preview.status == "red" {
            return Err(WorldError::RoadRejected(plan.preview.reasons[0].clone()));
        }
        apply_prepared_road_changes(self, plan.edits)?;
        Ok(plan.changed)
    }

    /// Builds several roads in order, sharing one planning cache. Each road sees the
    /// previous ones, exactly as separate `build_road_path_levels` calls would.
    pub fn build_road_paths_levels_batch(
        &mut self,
        roads: &[(Vec<(i32, i32)>, &str, RoadLevelOptions)],
    ) -> Result<Vec<(i32, i32)>, WorldError> {
        let mut context = RoadPlanningContext::default();
        let mut changed = BTreeSet::new();
        for (path, profile, options) in roads {
            let plan = prepare_with_context(
                self,
                path,
                profile,
                RoadPreparationOptions {
                    height_mode: RoadHeightMode::Follow,
                    level: 0.0,
                    level_options: Some(*options),
                    companion: None,
                },
                &mut context,
            )?;
            if plan.preview.status == "red" {
                return Err(WorldError::RoadRejected(plan.preview.reasons[0].clone()));
            }
            let edited = plan
                .edits
                .iter()
                .map(|edit| (edit.cx, edit.cz))
                .collect::<Vec<_>>();
            apply_prepared_road_changes(self, plan.edits)?;
            context.forget_chunks(edited.iter().chain(&plan.changed));
            changed.extend(plan.changed);
        }
        Ok(changed.into_iter().collect())
    }

    pub fn road_rulers(
        &mut self,
        start: (i32, i32),
        profile: &str,
        options: RoadLevelOptions,
    ) -> Result<RoadRulersResult, WorldError> {
        if !self.bounds().contains_tile(start.0, start.1) {
            return Ok(RoadRulersResult {
                start_ok: false,
                reason: Some("outside_world"),
                directions: Vec::new(),
            });
        }
        if self.require_editable_tile(start.0, start.1).is_err() {
            return Ok(RoadRulersResult {
                start_ok: false,
                reason: Some("fog_ring_locked"),
                directions: Vec::new(),
            });
        }
        road_profile(profile)
            .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road profile {profile}")))?;
        let max_level = crate::constants::roads::ROAD_MAX_LEVEL;
        if !(0..=max_level).contains(&options.start_level)
            || !(0..=max_level).contains(&options.end_level)
            || (options.constant_height && options.start_level != options.end_level)
        {
            return Ok(RoadRulersResult {
                start_ok: false,
                reason: Some("level_out_of_range"),
                directions: Vec::new(),
            });
        }
        let mut context = RoadPlanningContext::default();
        if context.building_occupies(self, start)? {
            return Ok(RoadRulersResult {
                start_ok: false,
                reason: Some("footprint_occupied"),
                directions: Vec::new(),
            });
        }
        // Rulers are a hint: only terrain, water, levels and obstacles on the line are checked.
        // Joins, piers and road rules are validated by the build itself.
        let steps = crate::constants::roads::ROAD_RULER_MAX_TILES;
        let mut terrain = BTreeMap::<(i32, i32), ChunkData>::new();
        let mut result = RoadRulersResult {
            start_ok: true,
            reason: None,
            directions: Vec::with_capacity(8),
        };
        for (dx, dz) in [
            (0, 1),
            (1, 1),
            (1, 0),
            (1, -1),
            (0, -1),
            (-1, -1),
            (-1, 0),
            (-1, 1),
        ] {
            let mut direction = RoadRulerDirection {
                dx,
                dz,
                tiles: Vec::new(),
            };
            // Longer paths along one direction extend shorter ones, so each tile is checked once.
            let mut checked = 0;
            for distance in 1..=steps {
                let Some(x) = start.0.checked_add(dx * distance) else {
                    break;
                };
                let Some(z) = start.1.checked_add(dz * distance) else {
                    break;
                };
                let tile = (x, z);
                if !self.bounds().contains_tile(x, z) {
                    break;
                }
                let path = match expand_path(self.bounds(), &[start, tile], true, false, false) {
                    Ok(path) => path,
                    Err(reason) => {
                        direction.tiles.push(RoadRulerTile {
                            tile,
                            class: "blocked",
                            reason: Some(reason.code),
                        });
                        break;
                    }
                };
                let mut obstacle = None;
                for &(x, z) in &path.tiles[checked..] {
                    if !self.bounds().contains_tile(x, z) {
                        obstacle = Some("outside_world");
                    } else if self.require_editable_tile(x, z).is_err() {
                        obstacle = Some("fog_ring_locked");
                    } else if context.building_occupies(self, (x, z))? {
                        obstacle = Some("footprint_occupied");
                    }
                    if obstacle.is_some() {
                        break;
                    }
                    load_ruler_terrain(self, &mut terrain, (x, z))?;
                }
                if let Some(reason) = obstacle {
                    direction.tiles.push(RoadRulerTile {
                        tile,
                        class: "blocked",
                        reason: Some(reason),
                    });
                    break;
                }
                checked = path.tiles.len();
                let (class, reason) = match elevation::ruler_estimate(&terrain, &path, options)? {
                    Ok(true) => ("changed", None),
                    Ok(false) => ("flat", None),
                    Err(code) => ("blocked", Some(code)),
                };
                direction.tiles.push(RoadRulerTile {
                    tile,
                    class,
                    reason,
                });
            }
            result.directions.push(direction);
        }
        Ok(result)
    }
}

fn load_ruler_terrain<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    terrain: &mut BTreeMap<(i32, i32), ChunkData>,
    tile: (i32, i32),
) -> Result<(), WorldError> {
    let key = (
        tile.0.div_euclid(CHUNK_SIDE as i32),
        tile.1.div_euclid(CHUNK_SIDE as i32),
    );
    if let std::collections::btree_map::Entry::Vacant(entry) = terrain.entry(key) {
        let was_resident = world.is_resident(key.0, key.1);
        let encoded = world.get(key.0, key.1)?.to_vec();
        if !was_resident {
            world.release(key.0, key.1);
        }
        entry.insert(decode_chunk(&encoded).map_err(|e| WorldError::InvalidChunk(e.to_string()))?);
    }
    Ok(())
}

fn resolve_bridge_supports<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    index: &CatalogIndex,
    path: &ExpandedPath,
    planned: &[PlacedRoad],
    existing: &[GlobalRoadPiece],
    runs: &[elevation::BridgeRun],
) -> Result<Result<Vec<serde_json::Value>, RoadPreviewReason>, WorldError> {
    let mut bridges = Vec::with_capacity(runs.len());
    let directions = directions_for_path(path)?;
    for run in runs {
        let Some(&first) = run.tile_indices.first() else {
            continue;
        };
        let last = *run
            .tile_indices
            .last()
            .expect("bridge run has a first tile");
        let mut supports = vec![first];
        let mut piers = Vec::new();
        let mut shared_piers = Vec::new();
        for &position in &run.pier_indices {
            let Some(&direction) = directions.get(position.saturating_sub(1)) else {
                return Err(WorldError::InvalidEdit(
                    "bridge pier has no path direction".into(),
                ));
            };
            let (dx, dz) = match direction {
                Direction::North => (0, 1),
                Direction::East => (1, 0),
                Direction::South => (0, -1),
                Direction::West => (-1, 0),
            };
            let road = planned
                .get(position)
                .ok_or_else(|| WorldError::InvalidEdit("bridge piece index is invalid".into()))?;
            let selected = super::bridge::select_bridge_pier(
                world.bounds(),
                index,
                road,
                (dx, dz),
                existing,
                |tile| world.building_occupies(tile),
            )?;
            if let Some((pier, shared)) = selected {
                supports.push(position);
                piers.push(pier);
                if shared {
                    shared_piers.push(pier);
                }
            }
        }
        supports.push(last);
        supports.sort_unstable();
        supports.dedup();
        if supports
            .windows(2)
            .any(|pair| pair[1] - pair[0] > crate::constants::roads::BRIDGE_MAX_SPAN_TILES as usize)
        {
            return Ok(Err(RoadPreviewReason {
                code: "bridge_span_too_long",
                tiles: run
                    .tile_indices
                    .iter()
                    .map(|&position| path.tiles[position])
                    .collect(),
            }));
        }
        let start = run.tile_indices[0];
        let end = last;
        bridges.push(serde_json::json!({
            "tiles": run.tile_indices.iter().map(|&position| path.tiles[position]).collect::<Vec<_>>(),
            "piers": piers,
            "sharedPiers": shared_piers,
            "abutments": [path.tiles[start], path.tiles[end]],
        }));
    }
    Ok(Ok(bridges))
}

fn directions_for_path(path: &ExpandedPath) -> Result<Vec<Direction>, WorldError> {
    path.tiles
        .windows(2)
        .map(|pair| {
            Direction::between(pair[0], pair[1]).ok_or_else(|| {
                WorldError::InvalidEdit("road elevation path is not axis-aligned".into())
            })
        })
        .collect()
}

fn overlay_terrain_edits(
    chunks: &mut BTreeMap<(i32, i32), world_format::ChunkData>,
    edits: &[crate::terrain_edit::ChunkEdit],
) -> Result<(), WorldError> {
    for edit in edits {
        let data = decode_chunk(&edit.after)
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
        chunks.insert((edit.cx, edit.cz), data);
    }
    Ok(())
}

type ParallelHeights = ([i32; 2], [i32; 2]);

fn parallel_profiles(
    index: &CatalogIndex,
    first: &PlacedRoad,
    second: &PlacedRoad,
) -> Result<Option<ParallelHeights>, WorldError> {
    let first_shape = definition(index, first)?;
    let second_shape = definition(index, second)?;
    if !matches!(first_shape.shape.as_str(), "straight" | "slope")
        || !matches!(second_shape.shape.as_str(), "straight" | "slope")
    {
        return Ok(None);
    }
    let first_profile = road_profile(&first_shape.profile).ok_or_else(|| {
        WorldError::InvalidEdit(format!("unknown road profile {}", first_shape.profile))
    })?;
    let second_profile = road_profile(&second_shape.profile).ok_or_else(|| {
        WorldError::InvalidEdit(format!("unknown road profile {}", second_shape.profile))
    })?;
    let same_profile = first_profile.id == second_profile.id && first_profile.mergeable;
    let auxiliary = (first_profile.id == "highway" && second_profile.merge_target_highway)
        || (second_profile.id == "highway" && first_profile.merge_target_highway);
    if !same_profile && !auxiliary {
        return Ok(None);
    }

    for (vertical, negative, positive) in [
        (true, RoadSide::South, RoadSide::North),
        (false, RoadSide::West, RoadSide::East),
    ] {
        let heights = |road: &PlacedRoad, shape: &RoadPiece| {
            [negative, positive].map(|side| {
                shape
                    .connectors
                    .iter()
                    .find(|connector| connector.side == side)
                    .map(|connector| i32::from(road.base_height) + connector.height_steps)
            })
        };
        let [Some(first_negative), Some(first_positive)] = heights(first, first_shape) else {
            continue;
        };
        let [Some(second_negative), Some(second_positive)] = heights(second, second_shape) else {
            continue;
        };
        let (dx, dz) = (
            i64::from(second.x) - i64::from(first.x),
            i64::from(second.z) - i64::from(first.z),
        );
        if (vertical && (dz != 0 || dx.abs() != 1)) || (!vertical && (dx != 0 || dz.abs() != 1)) {
            continue;
        }
        let Some(first_flow) = one_way_flow_axis(first, first_shape, first_profile.id, vertical)
        else {
            continue;
        };
        let Some(second_flow) =
            one_way_flow_axis(second, second_shape, second_profile.id, vertical)
        else {
            continue;
        };
        if first_flow != second_flow
            && !(first_profile.id == "highway" && second_profile.id == "highway")
        {
            continue;
        }
        if auxiliary {
            let (highway_is_first, positive_flow) = (first_profile.id == "highway", first_flow);
            let right = if vertical {
                if positive_flow {
                    dx
                } else {
                    -dx
                }
            } else if positive_flow {
                -dz
            } else {
                dz
            };
            if (highway_is_first && right != 1) || (!highway_is_first && right != -1) {
                continue;
            }
        }
        return Ok(Some((
            [first_negative, first_positive],
            [second_negative, second_positive],
        )));
    }
    Ok(None)
}

fn parallel_height_mismatches(
    index: &CatalogIndex,
    planned: &[PlacedRoad],
    existing: &[GlobalRoadPiece],
    original: &BTreeSet<PlacedRoad>,
) -> Result<Vec<(i32, i32)>, WorldError> {
    let mut mismatches = BTreeSet::new();
    let mut by_tile = BTreeMap::<(i32, i32), Vec<PlacedRoad>>::new();
    for road in existing.iter().map(GlobalRoadPiece::placed) {
        if original.contains(&road) {
            by_tile.entry((road.x, road.z)).or_default().push(road);
        }
    }
    for road in planned {
        for (dx, dz) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
            let (Some(x), Some(z)) = (road.x.checked_add(dx), road.z.checked_add(dz)) else {
                continue;
            };
            for other in by_tile.get(&(x, z)).into_iter().flatten() {
                if parallel_profiles(index, road, other)?
                    .is_some_and(|(first, second)| first != second)
                {
                    mismatches.insert((road.x, road.z));
                    mismatches.insert((other.x, other.z));
                }
            }
        }
    }
    Ok(mismatches.into_iter().collect())
}

fn highway_taper_path(
    index: &CatalogIndex,
    bounds: crate::world::WorldBounds,
    path: &ExpandedPath,
    existing: &[GlobalRoadPiece],
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    height_mode: RoadHeightMode,
    level: f64,
) -> Result<Option<Vec<(i32, i32)>>, WorldError> {
    if path.has_diagonal() || path.tiles.len() < 2 {
        return Ok(None);
    }
    let first = path.tiles[0];
    let last = *path.tiles.last().unwrap();
    let direction = (path.tiles[1].0 - first.0, path.tiles[1].1 - first.1);
    if !path
        .tiles
        .windows(2)
        .all(|pair| (pair[1].0 - pair[0].0, pair[1].1 - pair[0].1) == direction)
    {
        return Ok(None);
    }
    let vertical = direction.1 != 0;
    let forward = direction.0 + direction.1 > 0;
    let existing = existing
        .iter()
        .map(GlobalRoadPiece::placed)
        .collect::<Vec<_>>();
    if path
        .tiles
        .iter()
        .any(|&(x, z)| existing.iter().any(|old| old.x == x && old.z == z))
    {
        return Ok(None);
    }
    for (dx, dz) in [(-direction.1, direction.0), (direction.1, -direction.0)] {
        let shift = |tile: (i32, i32), along: i32| {
            anchor(
                i64::from(tile.0) + i64::from(dx) + i64::from(direction.0) * i64::from(along),
                i64::from(tile.1) + i64::from(dz) + i64::from(direction.1) * i64::from(along),
            )
        };
        let (Some(start), Some(end)) = (shift(first, -1), shift(last, 1)) else {
            continue;
        };
        let mut height = None;
        let mut compatible = true;
        for tile in path
            .tiles
            .iter()
            .filter_map(|&tile| shift(tile, 0))
            .chain([start, end])
        {
            let mut matching = None;
            for road in existing
                .iter()
                .filter(|road| road.x == tile.0 && road.z == tile.1)
            {
                let shape = definition(index, road)?;
                if shape.profile == "highway"
                    && shape.shape == "straight"
                    && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 == 0
                    && one_way_flow_axis(road, shape, "highway", vertical) == Some(forward)
                {
                    matching = Some(road.base_height);
                    break;
                }
            }
            if let Some(actual) = matching {
                if *height.get_or_insert(actual) != actual {
                    compatible = false;
                    break;
                }
            } else {
                compatible = false;
                break;
            }
        }
        if !compatible {
            continue;
        }
        let height = height.unwrap();
        if height_mode == RoadHeightMode::Fixed && level != f64::from(height) {
            continue;
        }
        let waypoints = vec![start, first, last, end];
        let expanded = expand_path(bounds, &waypoints, true, false, false).map_err(|reason| {
            WorldError::InvalidEdit(format!("invalid highway taper: {}", reason.code))
        })?;
        let tiles = expanded.tiles.into_iter().collect::<BTreeSet<_>>();
        if terrain_height(chunks, &tiles)? != Ok(height) {
            continue;
        }
        return Ok(Some(waypoints));
    }
    Ok(None)
}

fn prepare<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    waypoints: &[(i32, i32)],
    profile: &str,
    height_mode: RoadHeightMode,
    level: f64,
) -> Result<PreparedRoad, WorldError> {
    prepare_with_options(world, waypoints, profile, height_mode, level, None)
}

fn prepare_with_options<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    waypoints: &[(i32, i32)],
    profile: &str,
    height_mode: RoadHeightMode,
    level: f64,
    level_options: Option<RoadLevelOptions>,
) -> Result<PreparedRoad, WorldError> {
    let options = RoadPreparationOptions {
        height_mode,
        level,
        level_options,
        companion: None,
    };
    prepare_with_preparation(world, waypoints, profile, options)
}

fn prepare_with_preparation<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    waypoints: &[(i32, i32)],
    profile: &str,
    options: RoadPreparationOptions<'_>,
) -> Result<PreparedRoad, WorldError> {
    prepare_with_context(
        world,
        waypoints,
        profile,
        options,
        &mut RoadPlanningContext::default(),
    )
}

fn prepare_with_context<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    waypoints: &[(i32, i32)],
    profile: &str,
    options: RoadPreparationOptions<'_>,
    context: &mut RoadPlanningContext,
) -> Result<PreparedRoad, WorldError> {
    let prepared = prepare_path(
        world,
        waypoints,
        profile,
        options,
        (false, false),
        true,
        context,
    )?;
    // A ramp diagonal that can neither lie on the ground nor be raised as a bridge falls back
    // to straight pieces like any other diagonal.
    let ramp_bridge_diagonals = !(profile == "ramp"
        && prepared.preview.status == "red"
        && prepared.preview.reasons.first().is_some_and(|reason| {
            matches!(
                reason.code,
                "diagonal_requires_flat"
                    | "grade_too_steep"
                    | "unsupported_piece"
                    | "terrain_above_road"
            )
        })
        && prepared
            .preview
            .pieces
            .iter()
            .any(|road| is_diagonal_road(&road.id)));
    let prepared = if ramp_bridge_diagonals {
        prepared
    } else {
        let fallback = prepare_path(
            world,
            waypoints,
            profile,
            options,
            (false, false),
            false,
            context,
        )?;
        if fallback.preview.status == "red"
            && prepared.preview.reasons[0].code != "diagonal_requires_flat"
        {
            prepared
        } else {
            fallback
        }
    };
    let highway = profile == "highway";
    if prepared.preview.status != "red"
        && (!highway
            || !prepared.near_highway_diagonal
            || prepared.shared_highway_diagonal_tiles > 0)
    {
        return Ok(prepared);
    }
    // A diagonal leaving a straight road can only join it when its first step follows the road axis.
    // Highways also try the other step order at turns so a parallel carriageway turning one tile
    // later still lies against an existing highway diagonal instead of leaving a grass strip.
    let candidates: &[(bool, bool)] = if highway {
        &[(true, false), (false, true), (true, true)]
    } else {
        &[(true, false)]
    };
    let default_tiles = expand_path(world.bounds(), waypoints, true, false, false)
        .ok()
        .map(|path| path.tiles);
    let mut tried = BTreeSet::from([default_tiles]);
    let mut best = prepared;
    for &(z_first_start, flip_turns) in candidates {
        let tiles = expand_path(world.bounds(), waypoints, true, z_first_start, flip_turns)
            .ok()
            .map(|path| path.tiles);
        if !tried.insert(tiles) {
            continue;
        }
        let alternative = prepare_path(
            world,
            waypoints,
            profile,
            options,
            (z_first_start, flip_turns),
            ramp_bridge_diagonals,
            context,
        )?;
        if alternative.preview.status == "red" {
            continue;
        }
        if best.preview.status == "red"
            || alternative.shared_highway_diagonal_tiles > best.shared_highway_diagonal_tiles
        {
            best = alternative;
        }
    }
    Ok(best)
}

#[derive(Clone, Copy)]
struct RoadPreparationOptions<'a> {
    height_mode: RoadHeightMode,
    level: f64,
    level_options: Option<RoadLevelOptions>,
    companion: Option<&'a [(i32, i32)]>,
}

fn prepare_path<S: ChunkSource>(
    world: &mut ChunkWorld<S>,
    waypoints: &[(i32, i32)],
    profile: &str,
    preparation: RoadPreparationOptions<'_>,
    (z_first_start, flip_turns): (bool, bool),
    ramp_bridge_diagonals: bool,
    context: &mut RoadPlanningContext,
) -> Result<PreparedRoad, WorldError> {
    let RoadPreparationOptions {
        height_mode,
        level,
        level_options,
        companion,
    } = preparation;
    world.require_road_catalog()?;
    let mut path = match expand_path(world.bounds(), waypoints, true, z_first_start, flip_turns) {
        Ok(path) => path,
        Err(reason) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                reason.code,
                reason.tiles,
                Vec::new(),
            )));
        }
    };
    for &(x, z) in &path.tiles {
        if world.require_editable_tile(x, z).is_err() {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "fog_ring_locked",
                vec![(x, z)],
                Vec::new(),
            )));
        }
    }
    if !level.is_finite() || level.fract() != 0.0 {
        return Err(WorldError::InvalidEdit("invalid road height level".into()));
    }
    if level_options.is_some_and(|options| {
        options.start_level < 0
            || options.start_level > crate::constants::roads::ROAD_MAX_LEVEL
            || options.end_level < 0
            || options.end_level > crate::constants::roads::ROAD_MAX_LEVEL
            || (options.constant_height && options.start_level != options.end_level)
    }) {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "level_out_of_range",
            path.tiles.clone(),
            Vec::new(),
        )));
    }
    let index = catalog()?;
    let mut planned = match geometry(index, profile, &path)? {
        Ok(pieces) => pieces,
        Err(reason) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                reason.code,
                reason.tiles,
                Vec::new(),
            )));
        }
    };
    let collect_tiles = |roads: &[PlacedRoad]| -> Result<BTreeSet<(i32, i32)>, WorldError> {
        let mut tiles = BTreeSet::new();
        for road in roads {
            tiles.extend(footprint(index, road)?);
        }
        Ok(tiles)
    };
    let mut tiles = collect_tiles(&planned)?;
    for &tile in &tiles {
        if !world.bounds().contains_tile(tile.0, tile.1) {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "outside_world",
                vec![tile],
                planned,
            )));
        }
        if world.require_editable_tile(tile.0, tile.1).is_err() {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "fog_ring_locked",
                vec![tile],
                planned,
            )));
        }
        if context.building_occupies(world, tile)? {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "footprint_occupied",
                vec![tile],
                planned,
            )));
        }
    }
    let mut affected = affected_tiles(&tiles.iter().copied().collect::<Vec<_>>());
    let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    let mut keys = candidate_anchor_chunks(index, world.bounds(), &query);
    let (mut chunks, mut pieces) = context.snapshot(world, &keys)?;
    if profile == "highway" {
        if let Some(taper_path) = highway_taper_path(
            index,
            world.bounds(),
            &path,
            &pieces,
            &chunks,
            height_mode,
            level,
        )? {
            return prepare_with_context(world, &taper_path, profile, preparation, context);
        }
    }
    let diagonal_ground = if path.has_diagonal() {
        diagonal_road_ground(index, &chunks, &planned)?
    } else {
        None
    };
    let mut diagonal_fallback = false;
    // A ramp may bridge uneven ground on a diagonal; flatness is checked after elevation.
    let keep_ramp_diagonal = ramp_bridge_diagonals && profile == "ramp";
    if path.has_diagonal() && diagonal_ground.is_none() && !keep_ramp_diagonal {
        path = match expand_path(world.bounds(), waypoints, false, z_first_start, flip_turns) {
            Ok(path) => path,
            Err(reason) => {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    reason.code,
                    reason.tiles,
                    planned,
                )));
            }
        };
        planned = match geometry(index, profile, &path)? {
            Ok(pieces) => pieces,
            Err(reason) => {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    reason.code,
                    reason.tiles,
                    Vec::new(),
                )));
            }
        };
        tiles = collect_tiles(&planned)?;
        for &tile in &tiles {
            if !world.bounds().contains_tile(tile.0, tile.1) {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    "outside_world",
                    vec![tile],
                    planned,
                )));
            }
            if context.building_occupies(world, tile)? {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    "footprint_occupied",
                    vec![tile],
                    planned,
                )));
            }
        }
        affected = affected_tiles(&tiles.iter().copied().collect::<Vec<_>>());
        let query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
        keys = candidate_anchor_chunks(index, world.bounds(), &query);
        (chunks, pieces) = context.snapshot(world, &keys)?;
        diagonal_fallback = true;
    }
    let fixed_level = if level < f64::from(i16::MIN) || level > f64::from(i16::MAX) {
        return Err(WorldError::EditRejected(
            EditRejection::RoadHeightOutOfRange,
        ));
    } else {
        level as i32
    };
    let companion_path = match companion {
        Some(waypoints) => {
            match expand_path(world.bounds(), waypoints, true, z_first_start, flip_turns) {
                Ok(path) => Some(path),
                Err(reason) => {
                    return Ok(PreparedRoad::rejected(RoadPreview::red(
                        reason.code,
                        reason.tiles,
                        planned,
                    )));
                }
            }
        }
        None => None,
    };
    let original_plan = planned.clone();
    let mut allow_shared_profile = true;
    let (mut elevation, bridges) = loop {
        planned.clone_from_slice(&original_plan);
        let elevation = match elevation::apply(
            elevation::RoadElevationRequest {
                index,
                profile,
                path: &path,
                existing: &pieces,
                mode: height_mode,
                level: fixed_level,
                level_options,
                companion_path: companion_path.as_ref(),
            },
            &mut planned,
            &chunks,
            allow_shared_profile,
        )? {
            Ok(elevation) => elevation,
            Err(reason) => {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    reason.code,
                    reason.tiles,
                    planned,
                )));
            }
        };
        let bridges = match resolve_bridge_supports(
            world,
            index,
            &path,
            &planned,
            &pieces,
            &elevation.bridges,
        )? {
            Ok(bridges) => bridges,
            Err(_) if elevation.used_shared_profile => {
                allow_shared_profile = false;
                continue;
            }
            Err(reason) => {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    reason.code,
                    reason.tiles,
                    planned,
                )));
            }
        };
        let invalid_diagonal_ground = (diagonal_ground.is_some() || keep_ramp_diagonal)
            && planned
                .iter()
                .filter(|road| is_diagonal_road(&road.id))
                .any(|road| {
                    // Bridge decks never cut or fill the ground below them.
                    if profile == "ramp"
                        && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                    {
                        return false;
                    }
                    diagonal_ground
                        .iter()
                        .flatten()
                        .find(|expected| {
                            expected.id == road.id
                                && expected.x == road.x
                                && expected.z == road.z
                                && expected.rotation == road.rot_mirror
                        })
                        .is_none_or(|expected| {
                            expected.height != road.base_height
                                || road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                                || elevation
                                    .terrain_targets
                                    .iter()
                                    .any(|(tile, _)| expected.tiles.contains(tile))
                        })
                });
        if path.has_diagonal() && invalid_diagonal_ground {
            if elevation.used_shared_profile {
                allow_shared_profile = false;
                continue;
            }
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "diagonal_requires_flat",
                path.tiles,
                planned,
            )));
        }
        break (elevation, bridges);
    };
    tiles = collect_tiles(&planned)?;
    if let Some(&tile) = tiles
        .iter()
        .find(|&&(x, z)| !world.bounds().contains_tile(x, z))
    {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "outside_world",
            vec![tile],
            planned,
        )));
    }
    affected = affected_tiles(&tiles.iter().copied().collect::<Vec<_>>());
    let mut query = affected_tiles(&affected.iter().copied().collect::<Vec<_>>());
    if matches!(profile, "ramp" | "highway") && level_options.is_none_or(|options| options.join) {
        // A ramp junction spans its whole length past the edited tiles.
        let reach = crate::constants::roads::RAMP_JUNCTION_LENGTH_TILES;
        for &(x, z) in &tiles {
            for dx in -reach..=reach {
                for dz in -reach..=reach {
                    if let (Some(nx), Some(nz)) = (x.checked_add(dx), z.checked_add(dz)) {
                        query.insert((nx, nz));
                    }
                }
            }
        }
    }
    let next_keys = candidate_anchor_chunks(index, world.bounds(), &query);
    if next_keys != keys {
        keys = next_keys;
        (chunks, pieces) = context.snapshot(world, &keys)?;
    }
    keep_higher_rank_roads(index, profile, &mut planned, &mut pieces)?;
    preserve_overlaid_intersections(index, &mut planned, &pieces)?;
    let join = level_options.is_none_or(|options| options.join);
    insert_corner_branches(index, &mut planned, &pieces)?;
    insert_end_joins(index, &mut planned, &pieces, level_options.is_some(), join)?;
    let before_intersections = planned.clone();
    let mut original;
    loop {
        let current = pieces
            .iter()
            .map(GlobalRoadPiece::placed)
            .collect::<BTreeSet<_>>();
        let mut candidate_pieces = pieces.clone();
        let mut candidate_plan = before_intersections.clone();
        if matches!(profile, "ramp" | "highway") && join {
            insert_ramp_junctions(index, &mut candidate_plan, &mut candidate_pieces)?;
        }
        if level_options.is_none_or(|options| options.join) {
            insert_diagonal_end_joins(index, &mut candidate_plan, &mut candidate_pieces)?;
        }
        insert_intersections(
            index,
            world.bounds(),
            &mut candidate_plan,
            &mut candidate_pieces,
            &mut context.memo,
        )?;
        insert_diagonal_intersections(
            index,
            world.bounds(),
            &mut candidate_plan,
            &mut candidate_pieces,
            &mut context.memo,
        )?;
        join_overlapped_roads(index, profile, &mut candidate_plan, &candidate_pieces)?;
        let candidate_tiles = collect_tiles(&candidate_plan)?;
        let next_affected = affected_tiles(&candidate_tiles.iter().copied().collect::<Vec<_>>());
        let query = affected_tiles(&next_affected.iter().copied().collect::<Vec<_>>());
        let next_keys = candidate_anchor_chunks(index, world.bounds(), &query);
        if !next_keys.is_subset(&keys) {
            keys.extend(next_keys);
            (chunks, pieces) = existing_global_pieces(world, &keys)?;
            continue;
        }
        original = current;
        tiles = candidate_tiles;
        affected = next_affected;
        planned = candidate_plan;
        pieces = candidate_pieces;
        break;
    }
    let mut terrain_targets = elevation
        .terrain_targets
        .iter()
        .copied()
        .collect::<BTreeMap<_, _>>();
    for road in pieces.iter().map(GlobalRoadPiece::placed) {
        if original.contains(&road)
            || !matches!(definition(index, &road)?.shape.as_str(), "t" | "x")
            || road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
        {
            continue;
        }
        for tile in footprint(index, &road)? {
            let (data, offset) = tile_data(&chunks, tile)?;
            let start = offset * crate::constants::terrain::CORNERS_PER_TILE as usize;
            let corners = &data.heights[start..start + 4];
            for &height in corners {
                let difference = i32::from(road.base_height) - i32::from(height);
                if difference < -crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE {
                    return Ok(PreparedRoad::rejected(RoadPreview::red(
                        "terrain_above_road",
                        vec![tile],
                        planned,
                    )));
                }
                if difference > crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE {
                    return Ok(PreparedRoad::rejected(RoadPreview::red(
                        "grade_too_steep",
                        vec![tile],
                        planned,
                    )));
                }
            }
            let target = [road.base_height; 4];
            if terrain_targets
                .insert(tile, target)
                .is_some_and(|existing| existing != target)
            {
                return Ok(PreparedRoad::rejected(RoadPreview::red(
                    "grade_too_steep",
                    vec![tile],
                    planned,
                )));
            }
        }
    }
    let (terrain_edits, terrain_changes) = crate::terrain_edit::plan_road_height_changes(
        world,
        &terrain_targets.into_iter().collect::<Vec<_>>(),
    )?;
    let terrain_chunks = terrain_edits
        .iter()
        .map(|edit| (edit.cx, edit.cz))
        .collect::<BTreeSet<_>>();
    let extra_keys = terrain_chunks
        .difference(&keys)
        .copied()
        .collect::<BTreeSet<_>>();
    if !extra_keys.is_empty() {
        let (extra_chunks, extra_pieces) = context.snapshot(world, &extra_keys)?;
        keys.extend(extra_keys);
        chunks.extend(extra_chunks);
        for piece in extra_pieces {
            original.insert(piece.placed());
            pieces.push(piece);
        }
    }
    overlay_terrain_edits(&mut chunks, &terrain_edits)?;
    elevation.terrain_changes = terrain_changes;
    let mut occupied = occupancy(index, &pieces)?;
    if let Some(reason) = path_conflict(index, &planned, &pieces, &occupied, &mut context.memo)? {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            reason.code,
            reason.tiles,
            planned,
        )));
    }
    let mut by_anchor = BTreeMap::<_, Vec<usize>>::new();
    for (owner, piece) in pieces.iter().enumerate() {
        by_anchor.entry(piece.position()).or_default().push(owner);
    }
    // Keep owner indices stable until every planned piece has been checked.
    let mut removed = BTreeSet::new();
    for road in &planned {
        let road_triangles = footprint_triangles(index, road)?;
        let current_level = road_height_range(index, road)?;
        let anchor = (road.x, road.z);
        let same_piece_reused = by_anchor.get(&anchor).into_iter().flatten().any(|owner| {
            !removed.contains(owner) && same_placement(road, &pieces[*owner].placed())
        });
        if same_piece_reused {
            continue;
        }
        for owner in replaced_owners(index, road, &occupied)? {
            let old = pieces[owner].placed();
            let level = road_height_range(index, &old)?;
            for (tile, side) in footprint_triangles(index, &old)? {
                if let Some(tile) = occupied.get_mut(&tile) {
                    tile.triangles[triangle_index(side)].retain(|&index| index != owner);
                    if let std::collections::btree_map::Entry::Occupied(mut owners) =
                        tile.levels.entry(level)
                    {
                        owners.get_mut().retain(|&index| index != owner);
                        if owners.get().is_empty() {
                            owners.remove();
                        }
                    }
                }
            }
            removed.insert(owner);
        }
        let piece_index = pieces.len();
        let mut per_tile: BTreeMap<(i32, i32), Vec<RoadTriangle>> = BTreeMap::new();
        for (tile, side) in &road_triangles {
            per_tile.entry(*tile).or_default().push(*side);
        }
        for (tile, sides) in per_tile {
            let existing = occupied.entry(tile).or_default();
            match require_clearance(existing, road, &sides, index) {
                Ok(()) => {}
                Err(WorldError::EditRejected(
                    EditRejection::RoadLevelsFull
                    | EditRejection::RoadTriangleOccupied
                    | EditRejection::RoadNoClearance,
                )) => {
                    return Ok(PreparedRoad::rejected(RoadPreview::red(
                        "footprint_occupied",
                        vec![tile],
                        planned,
                    )));
                }
                Err(error) => return Err(error),
            }
            for side in sides {
                existing.triangles[triangle_index(side)].push(piece_index);
            }
            existing
                .levels
                .entry(current_level)
                .or_default()
                .push(piece_index);
        }
        pieces.push(GlobalRoadPiece::from_placed(road));
        by_anchor.entry(anchor).or_default().push(piece_index);
    }
    if !removed.is_empty() {
        let mut owner = 0;
        pieces.retain(|_| {
            let keep = !removed.contains(&owner);
            owner += 1;
            keep
        });
    }
    let mut excluded_joins = BTreeSet::new();
    let recalc_mode = if level_options.is_some() {
        let side_index = |side| match side {
            RoadSide::North => NORTH,
            RoadSide::East => EAST,
            RoadSide::South => SOUTH,
            RoadSide::West => WEST,
        };
        let mut original_by_anchor = BTreeMap::<_, Vec<_>>::new();
        for road in &original {
            original_by_anchor
                .entry((road.x, road.z))
                .or_default()
                .push(road);
        }
        // Joins that already existed before this segment stay: building over a road
        // without joining must not cut it at the segment ends.
        let originally_connected = |tile: (i32, i32), outward: Direction| {
            let (dx, dz) = match outward.side() {
                RoadSide::North => (0, 1),
                RoadSide::East => (1, 0),
                RoadSide::South => (0, -1),
                RoadSide::West => (-1, 0),
            };
            let (Some(x), Some(z)) = (tile.0.checked_add(dx), tile.1.checked_add(dz)) else {
                return Ok(false);
            };
            // Older saves may store a one-way dead end with an inverted direction flag
            // next to a slope; the recalculation fixes the flag, so the join still counts.
            let flag_variants = |road: &PlacedRoad| -> Result<Vec<PlacedRoad>, WorldError> {
                let mut result = vec![road.clone()];
                if definition(index, road)?.shape == "dead_end" {
                    result.push(PlacedRoad {
                        flags: road.flags ^ ONEWAY_REVERSE,
                        ..road.clone()
                    });
                }
                Ok(result)
            };
            for here in original_by_anchor.get(&tile).into_iter().flatten() {
                for there in original_by_anchor.get(&(x, z)).into_iter().flatten() {
                    for here in flag_variants(here)? {
                        for there in flag_variants(there)? {
                            if roads_connected(&here, &there)? {
                                return Ok::<bool, WorldError>(true);
                            }
                        }
                    }
                }
            }
            Ok(false)
        };
        // Interior tiles may extend a perpendicular approach, not a parallel road.
        let last_index = path.tiles.len().saturating_sub(1);
        for (position, &tile) in path.tiles.iter().enumerate() {
            let backward = position
                .checked_sub(1)
                .map(|previous| Direction::between(tile, path.tiles[previous]));
            let forward = path
                .tiles
                .get(position + 1)
                .map(|&next| Direction::between(tile, next));
            if backward.is_some_and(|direction| direction.is_none())
                || forward.is_some_and(|direction| direction.is_none())
            {
                continue;
            }
            let backward = backward.flatten();
            let forward = forward.flatten();
            for (outward, (dx, dz)) in [
                (Direction::North, (0, 1)),
                (Direction::East, (1, 0)),
                (Direction::South, (0, -1)),
                (Direction::West, (-1, 0)),
            ] {
                if backward == Some(outward) || forward == Some(outward) {
                    continue;
                }
                let endpoint_side = (position == 0
                    && forward.is_some_and(|direction| direction.opposite() == outward))
                    || (position == last_index
                        && backward.is_some_and(|direction| direction.opposite() == outward));
                if join && (endpoint_side || path.tiles.len() == 1) {
                    continue;
                }
                if join && position > 0 && position < last_index {
                    if let (Some(x), Some(z)) = (tile.0.checked_add(dx), tile.1.checked_add(dz)) {
                        let neighbor = (x, z);
                        let ends_here = original_by_anchor
                            .get(&neighbor)
                            .into_iter()
                            .flatten()
                            .any(|road| {
                                definition(index, road).is_ok_and(|shape| {
                                    shape.shape == "dead_end"
                                        && shape.connectors[0].side == outward.side()
                                })
                            });
                        if ends_here && originally_connected(neighbor, outward)? {
                            extend_side_approach(index, &mut pieces, tile, neighbor, outward)?;
                            continue;
                        }
                    }
                }
                if !originally_connected(tile, outward)? {
                    excluded_joins.insert((tile, side_index(outward.side())));
                }
            }
        }
        // Neighbours recalculated around the segment keep the joins they had: two old
        // roads next to each other are never attached by building nearby.
        let path_tiles = path.tiles.iter().copied().collect::<BTreeSet<_>>();
        for &tile in affected.difference(&path_tiles) {
            for (outward, (dx, dz)) in [
                (Direction::North, (0, 1)),
                (Direction::East, (1, 0)),
                (Direction::South, (0, -1)),
                (Direction::West, (-1, 0)),
            ] {
                let (Some(x), Some(z)) = (tile.0.checked_add(dx), tile.1.checked_add(dz)) else {
                    continue;
                };
                if path_tiles.contains(&(x, z)) || originally_connected(tile, outward)? {
                    continue;
                }
                excluded_joins.insert((tile, side_index(outward.side())));
            }
        }
        RecalcMode::PreserveParallelNoJoin(&excluded_joins)
    } else {
        RecalcMode::PreserveParallel
    };
    recalc_local_pieces(index, &mut pieces, &affected, recalc_mode)?;
    let mut intersection_tiles = BTreeSet::new();
    for piece in &pieces {
        let road = piece.placed();
        if !original.contains(&road)
            && matches!(definition(index, &road)?.shape.as_str(), "t" | "x")
        {
            intersection_tiles.extend(footprint(index, &road)?);
        }
    }
    if !intersection_tiles.is_empty() {
        for piece in pieces.iter().map(GlobalRoadPiece::placed) {
            if original.contains(&piece)
                || !matches!(definition(index, &piece)?.shape.as_str(), "t" | "x")
                || piece.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
            {
                continue;
            }
            let piece_tiles = footprint(index, &piece)?
                .into_iter()
                .collect::<BTreeSet<_>>();
            match terrain_height(&chunks, &piece_tiles)? {
                Ok(actual) if actual == piece.base_height => {}
                Ok(_) | Err(_) => {
                    return Ok(PreparedRoad::rejected(RoadPreview::red(
                        "grade_too_steep",
                        piece_tiles.into_iter().collect(),
                        planned,
                    )));
                }
            }
        }
    }
    validate_local_intersections(index, &chunks, &pieces, &affected)?;
    let mut visible = BTreeSet::new();
    for piece in &pieces {
        let road = piece.placed();
        if !original.contains(&road)
            || footprint(index, &road)?
                .iter()
                .any(|tile| tiles.contains(tile))
        {
            visible.insert(road);
        }
    }
    let visible = visible.into_iter().collect::<Vec<_>>();
    let merge_map = compute_road_merges(
        &pieces
            .iter()
            .map(GlobalRoadPiece::placed)
            .collect::<Vec<_>>(),
    )?;
    let previous_invalid_ramps = context.previous_invalid_ramps(&original)?;
    if let Some(ramp) = merge_map
        .invalid_left_ramps
        .iter()
        .find(|ramp| visible.contains(ramp) || !previous_invalid_ramps.contains(*ramp))
    {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "merge_left_not_allowed",
            vec![(ramp.x, ramp.z)],
            visible,
        )));
    }
    let mut opposite_joins = Vec::new();
    for road in pieces.iter().map(GlobalRoadPiece::placed) {
        if original.contains(&road) {
            continue;
        }
        let shape = definition(index, &road)?;
        if shape.shape != "side_join" || shape.profile != "highway" {
            continue;
        }
        for connector in shape
            .connectors
            .iter()
            .filter(|connector| connector.signature.profile != "highway")
        {
            let (dx, dz) = match connector.side {
                RoadSide::North => (0, 1),
                RoadSide::East => (1, 0),
                RoadSide::South => (0, -1),
                RoadSide::West => (-1, 0),
            };
            let neighbor = (road.x + dx, road.z + dz);
            // A minor road reaching this carriageway across another highway lane
            // would connect to the opposite direction through the median.
            let mut across_highway = false;
            for other in &pieces {
                let other = other.placed();
                if other.base_height == road.base_height
                    && footprint(index, &other)?.contains(&neighbor)
                    && definition(index, &other)?.profile == "highway"
                {
                    across_highway = true;
                    break;
                }
            }
            if across_highway {
                opposite_joins.push((road.x, road.z));
            }
        }
    }
    if !opposite_joins.is_empty() {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "highway_opposite_join",
            opposite_joins,
            visible,
        )));
    }
    let height_mismatches = parallel_height_mismatches(index, &planned, &pieces, &original)?;
    let (edits, mut changed) = match prepare_road_changes(world, &chunks, &pieces, &keys) {
        Err(WorldError::EditRejected(EditRejection::FogRingLocked)) => {
            return Ok(PreparedRoad::rejected(RoadPreview::red(
                "fog_ring_locked",
                path.tiles,
                visible,
            )));
        }
        result => result?,
    };
    if world.validate_edit_chunks(&edits).is_err() {
        return Ok(PreparedRoad::rejected(RoadPreview::red(
            "fog_ring_locked",
            path.tiles,
            visible,
        )));
    }
    changed.extend(edits.iter().map(|edit| (edit.cx, edit.cz)));
    changed.sort_unstable();
    changed.dedup();
    let mut preview = if diagonal_fallback {
        RoadPreview::warn("diagonal_requires_flat", path.tiles, visible)
    } else if !elevation.terrain_changes.is_empty() {
        RoadPreview::warn("terrain_will_change", path.tiles, visible)
    } else {
        RoadPreview::green(visible)
    };
    preview.terrain_changes = elevation.terrain_changes;
    preview.bridges = bridges;
    for group in merge_map.auxiliary_lanes.iter().filter(|group| {
        group.short
            && group
                .ramp_pieces
                .iter()
                .chain(&group.highway_pieces)
                .any(|road| preview.pieces.contains(road))
    }) {
        preview.status = "yellow";
        preview.reasons.push(RoadPreviewReason {
            code: "short_merge_lane",
            tiles: group
                .ramp_pieces
                .iter()
                .map(|ramp| (ramp.x, ramp.z))
                .collect(),
        });
    }
    if !height_mismatches.is_empty() {
        preview.status = "yellow";
        preview.reasons.push(RoadPreviewReason {
            code: "parallel_height_mismatch",
            tiles: height_mismatches,
        });
    }
    let highway_intersections = preview
        .pieces
        .iter()
        .filter_map(|road| {
            let shape = definition(index, road).ok()?;
            let junction = shape.mesh_hints.get("junction")?;
            let uses_highway = junction
                .get("mainProfile")
                .and_then(serde_json::Value::as_str)
                == Some("highway")
                || junction
                    .get("minorProfile")
                    .and_then(serde_json::Value::as_str)
                    == Some("highway");
            let highway_merge = matches!(shape.shape.as_str(), "side_join" | "diag_t")
                && junction
                    .get("mainProfile")
                    .and_then(serde_json::Value::as_str)
                    == Some("highway")
                && junction
                    .get("minorProfile")
                    .and_then(serde_json::Value::as_str)
                    == Some("highway");
            (uses_highway && !highway_merge).then_some((road.x, road.z))
        })
        .collect::<BTreeSet<_>>();
    if !highway_intersections.is_empty() {
        preview.status = "yellow";
        preview.reasons.push(RoadPreviewReason {
            code: "highway_at_grade",
            tiles: highway_intersections.into_iter().collect(),
        });
    }
    let mut shared_highway_diagonal_tiles = 0;
    let mut near_highway_diagonal = false;
    for road in original
        .iter()
        .filter(|road| road.id.starts_with("core:highway/") && is_diagonal_road(&road.id))
    {
        for tile in footprint(index, road)? {
            near_highway_diagonal |= affected.contains(&tile);
            shared_highway_diagonal_tiles += usize::from(tiles.contains(&tile));
        }
    }
    Ok(PreparedRoad {
        preview,
        edits,
        changed,
        shared_highway_diagonal_tiles,
        near_highway_diagonal,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::road_profiles::ROAD_PROFILES;
    use crate::world::{FlatSource, GeneratedSource, WorldBounds};

    fn make_world() -> ChunkWorld<FlatSource> {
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

    fn set_tile_terrain(
        world: &mut ChunkWorld<FlatSource>,
        tile: (i32, i32),
        height: i16,
        water: bool,
    ) {
        let (cx, cz) = (
            tile.0.div_euclid(CHUNK_SIDE as i32),
            tile.1.div_euclid(CHUNK_SIDE as i32),
        );
        let mut data = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
        let offset = usize::from(local_of(tile.1)) * CHUNK_SIDE + usize::from(local_of(tile.0));
        let start = offset * crate::constants::terrain::CORNERS_PER_TILE as usize;
        data.heights[start..start + 4].fill(height);
        let bit = 1 << (offset % u8::BITS as usize);
        let mask = &mut data.water_mask[offset / u8::BITS as usize];
        if water {
            *mask |= bit;
        } else {
            *mask &= !bit;
        }
        world.put(cx, cz, encode_chunk(&data).unwrap()).unwrap();
    }

    fn stored_roads(world: &ChunkWorld<FlatSource>) -> BTreeSet<PlacedRoad> {
        let mut roads = BTreeSet::new();
        for (cx, cz, encoded) in world.modified_chunks() {
            let data = decode_chunk(&encoded).unwrap();
            let section = decode_roads_section(&data.roads).unwrap();
            roads.extend(section_placements(cx, cz, &section).unwrap());
        }
        roads
    }

    fn central_chunks<S: ChunkSource>(world: &mut ChunkWorld<S>) -> Vec<Vec<u8>> {
        [(-1, -1), (-1, 0), (0, -1), (0, 0)]
            .into_iter()
            .map(|(cx, cz)| world.get(cx, cz).unwrap().to_vec())
            .collect()
    }

    #[test]
    fn bridge_ruler_hint_past_a_lower_road_is_validated_by_the_build() {
        let mut world = make_world();
        let ground = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(-5, 3), (5, 3)], "highway", ground)
            .unwrap();
        let bridge = RoadLevelOptions {
            start_level: 1,
            ..ground
        };
        let blocked = world
            .preview_road_levels(&[(0, 0), (0, 4)], "street", bridge)
            .unwrap();
        assert_eq!(blocked.status, "red");
        let target = (0, 7);
        let preview = world
            .preview_road_levels(&[(0, 0), target], "street", bridge)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        let rulers = world.road_rulers((0, 0), "street", bridge).unwrap();
        let north = rulers
            .directions
            .iter()
            .find(|entry| entry.dx == 0 && entry.dz == 1)
            .unwrap();
        assert!(north
            .tiles
            .iter()
            .any(|entry| entry.tile == target && entry.class != "blocked"));
        // Rulers do not check piers over lower roads; the build rejects such an end unchanged.
        let before = central_chunks(&mut world);
        assert!(matches!(
            world.build_road_path_levels(&[(0, 0), (0, 4)], "street", bridge),
            Err(WorldError::RoadRejected(_))
        ));
        assert_eq!(central_chunks(&mut world), before);
        world
            .build_road_path_levels(&[(0, 0), target], "street", bridge)
            .unwrap();
    }

    #[test]
    fn bridge_rulers_offer_each_valid_endpoint_past_lower_roads() {
        for profile in ["street", "highway"] {
            for distance in 1..=8 {
                let mut world = make_world();
                let ground = RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: false,
                    join: true,
                };
                for offset in 0..3 {
                    world
                        .build_road_path_levels(
                            &[(-5, distance + offset), (5, distance + offset)],
                            profile,
                            ground,
                        )
                        .unwrap();
                }
                let bridge = RoadLevelOptions {
                    start_level: 1,
                    end_level: 1,
                    ..ground
                };
                let rulers = world.road_rulers((0, 0), "street", bridge).unwrap();
                let north = rulers
                    .directions
                    .iter()
                    .find(|entry| entry.dx == 0 && entry.dz == 1)
                    .unwrap();
                for end in distance..=distance + 4 {
                    let target = (0, end);
                    let preview = world
                        .preview_road_levels(&[(0, 0), target], "street", bridge)
                        .unwrap();
                    let entry = north
                        .tiles
                        .iter()
                        .find(|entry| entry.tile == target)
                        .unwrap_or_else(|| panic!("{profile}, {distance}: missing {target:?}"));
                    if preview.status != "red" {
                        assert_ne!(entry.class, "blocked", "{profile}, {distance}: {target:?}");
                        world
                            .build_road_path_levels(&[(0, 0), target], "street", bridge)
                            .unwrap();
                        world.undo().unwrap();
                    }
                }
            }
        }
    }

    #[test]
    fn bridges_cross_all_road_profiles_at_other_levels_in_either_build_order() {
        for profile in [
            "dirt",
            "street",
            "street_oneway",
            "regional",
            "transit",
            "transit_oneway",
            "highway",
            "ramp",
        ] {
            for bridge_first in [false, true] {
                let mut world = make_world();
                let ground = RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: true,
                    join: true,
                };
                let bridge = RoadLevelOptions {
                    start_level: 1,
                    end_level: 1,
                    ..ground
                };
                let paths = if bridge_first {
                    [
                        (&[(0, -5), (0, 5)][..], "highway", bridge),
                        (&[(-5, 0), (5, 0)][..], profile, ground),
                    ]
                } else {
                    [
                        (&[(-5, 0), (5, 0)][..], profile, ground),
                        (&[(0, -5), (0, 5)][..], "highway", bridge),
                    ]
                };
                for (path, road_profile, options) in paths {
                    let preview = world
                        .preview_road_levels(path, road_profile, options)
                        .unwrap();
                    assert_ne!(
                        preview.status, "red",
                        "{profile}, {bridge_first}: {:?}",
                        preview.reasons
                    );
                    world
                        .build_road_path_levels(path, road_profile, options)
                        .unwrap();
                }
                let roads = stored_roads(&world);
                let crossing = roads
                    .iter()
                    .filter(|road| road.x == 0 && road.z == 0)
                    .collect::<Vec<_>>();
                assert_eq!(crossing.len(), 2, "{profile}, {bridge_first}");
                assert_ne!(crossing[0].base_height, crossing[1].base_height);
                assert!(crossing.iter().all(|road| !road.id.ends_with("/x")));
            }
        }
    }

    #[test]
    fn road_rulers_and_build_allow_start_above_an_existing_road() {
        let mut world = make_world();
        let ground = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: true,
            join: true,
        };
        world
            .build_road_path_levels(&[(-5, 0), (5, 0)], "highway", ground)
            .unwrap();
        let bridge = RoadLevelOptions {
            start_level: 1,
            end_level: 1,
            ..ground
        };
        let rulers = world.road_rulers((0, 0), "street", bridge).unwrap();
        assert!(rulers.start_ok);
        let north = rulers
            .directions
            .iter()
            .find(|direction| direction.dx == 0 && direction.dz == 1)
            .unwrap();
        assert_ne!(
            north
                .tiles
                .iter()
                .find(|entry| entry.tile == (0, 5))
                .unwrap()
                .class,
            "blocked"
        );
        world
            .build_road_path_levels(&[(0, 0), (0, 5)], "street", bridge)
            .unwrap();
        assert_eq!(
            stored_roads(&world)
                .iter()
                .filter(|road| road.x == 0 && road.z == 0)
                .count(),
            2
        );
    }

    #[test]
    fn level_paths_validate_the_start_and_provide_preview_consistent_rulers() {
        let flat_level = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let mut world = make_world();
        world
            .build_road_path_levels(&[(0, 0), (0, 4)], "street", flat_level)
            .unwrap();
        let other_level = world
            .preview_road_levels(
                &[(0, 0), (0, 3)],
                "street",
                RoadLevelOptions {
                    start_level: 1,
                    end_level: 1,
                    ..flat_level
                },
            )
            .unwrap();
        assert_ne!(other_level.status, "red", "{:?}", other_level.reasons);
        let matching_level = world
            .preview_road_levels(&[(0, 0), (0, 3)], "street", flat_level)
            .unwrap();
        assert_ne!(matching_level.status, "red");

        let start = (8, 8);
        set_tile_terrain(&mut world, (8, 9), 1, false);
        set_tile_terrain(&mut world, (8, 5), 4, false);
        let rulers = world.road_rulers(start, "street", flat_level).unwrap();
        assert!(rulers.start_ok);
        assert_eq!(rulers.directions.len(), 8);
        let mut saw_changed = false;
        let mut saw_blocked = false;
        for direction in &rulers.directions {
            assert!(
                direction.tiles.len() <= crate::constants::roads::ROAD_RULER_MAX_TILES as usize
            );
            for ruler_tile in &direction.tiles {
                assert!(world
                    .bounds()
                    .contains_tile(ruler_tile.tile.0, ruler_tile.tile.1));
                let preview = world
                    .preview_road_levels(&[start, ruler_tile.tile], "street", flat_level)
                    .unwrap();
                if ruler_tile.class == "blocked" {
                    assert_eq!(preview.status, "red", "{ruler_tile:?}");
                    assert!(ruler_tile.reason.is_some());
                    saw_blocked = true;
                } else if preview.status != "red" {
                    let changed = preview.status == "yellow"
                        || !preview.terrain_changes.is_empty()
                        || !preview.bridges.is_empty()
                        || preview.pieces.iter().any(|piece| {
                            piece.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                        });
                    if changed {
                        assert_eq!(ruler_tile.class, "changed", "{ruler_tile:?}");
                    }
                    saw_changed |= changed;
                    assert!(ruler_tile.reason.is_none());
                }
            }
        }
        assert!(saw_changed);
        assert!(saw_blocked);
    }

    #[test]
    #[cfg(not(debug_assertions))]
    fn rulers_stay_within_a_few_milliseconds() {
        let mut world = make_world();
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(-5, 3), (5, 3)], "highway", options)
            .unwrap();
        for x in -10..10 {
            set_tile_terrain(&mut world, (x, 7), x.rem_euclid(3) as i16, false);
        }
        let bridge = RoadLevelOptions {
            start_level: 1,
            ..options
        };
        let _ = world.road_rulers((0, 0), "street", options).unwrap();
        let started = std::time::Instant::now();
        for _ in 0..10 {
            world.road_rulers((0, 0), "street", options).unwrap();
            world.road_rulers((0, 0), "street", bridge).unwrap();
        }
        let average = started.elapsed() / 20;
        assert!(
            average < std::time::Duration::from_millis(15),
            "{average:?}"
        );
    }

    #[test]
    fn rulers_continue_past_endpoints_that_are_too_short_for_a_ramp() {
        let mut world = make_world();
        let start = (8, 8);
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 2,
            constant_height: false,
            join: true,
        };
        let rulers = world.road_rulers(start, "street", options).unwrap();
        let north = rulers
            .directions
            .iter()
            .find(|direction| direction.dx == 0 && direction.dz == 1)
            .unwrap();

        assert_eq!(north.tiles[0].reason, Some("ramp_too_short"));
        assert_eq!(north.tiles[3].reason, Some("ramp_too_short"));
        let ramp_endpoint = north
            .tiles
            .iter()
            .find(|tile| tile.tile == (start.0, start.1 + 5))
            .unwrap();
        assert_ne!(ramp_endpoint.class, "blocked");
        assert_eq!(ramp_endpoint.reason, None);
        assert_eq!(north.tiles.len(), 30);
    }

    #[test]
    fn level_ramps_preserve_terrain_and_end_with_a_flat_tile() {
        for (start_level, end_level, length) in [(0, 2, 5), (1, 0, 3)] {
            let mut world = make_world();
            let options = RoadLevelOptions {
                start_level,
                end_level,
                constant_height: false,
                join: true,
            };
            let before = decode_chunk(world.get(0, 0).unwrap()).unwrap().heights;
            let short = world
                .preview_road_levels(&[(2, 1), (2, 1 + length - 1)], "street", options)
                .unwrap();
            assert_eq!(short.reasons[0].code, "ramp_too_short");
            let end = (2, 1 + length);
            world
                .build_road_path_levels(&[(2, 1), end], "street", options)
                .unwrap();
            let built = stored_roads(&world);
            let slopes = built
                .iter()
                .filter(|road| road.id == "core:street/slope")
                .collect::<Vec<_>>();
            assert_eq!(slopes.len(), (length - 1) as usize);
            assert!(slopes
                .iter()
                .all(|road| { road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0 }));
            let last = built.iter().find(|road| (road.x, road.z) == end).unwrap();
            assert_ne!(last.id, "core:street/slope");
            assert_eq!(
                i32::from(last.base_height),
                end_level * crate::constants::terrain::BRIDGE_LEVEL_STEPS
            );
            assert_eq!(
                decode_chunk(world.get(0, 0).unwrap()).unwrap().heights,
                before
            );

            world
                .demolish_area(end, end, crate::layers::TileLayer::Upper)
                .unwrap();
            let remaining = stored_roads(&world);
            assert!(slopes.iter().all(|road| remaining.contains(*road)));
            world
                .demolish_area((2, 2), (2, length), crate::layers::TileLayer::Upper)
                .unwrap();
            assert_eq!(
                decode_chunk(world.get(0, 0).unwrap()).unwrap().heights,
                before
            );
        }
    }

    #[test]
    fn automatic_bridge_uses_the_minimum_clearance_above_a_high_bank() {
        let mut world = make_world();
        for x in 0..=6 {
            set_tile_terrain(&mut world, (x, 1), if x == 3 { 0 } else { 1 }, x == 3);
        }
        let before = decode_chunk(world.get(0, 0).unwrap()).unwrap().heights;
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let preview = world
            .preview_road_levels(&[(0, 1), (6, 1)], "street", options)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        assert!(preview.terrain_changes.is_empty());
        world
            .build_road_path_levels(&[(0, 1), (6, 1)], "street", options)
            .unwrap();
        let roads = stored_roads(&world);
        let at = |x| {
            roads
                .iter()
                .find(|road| road.x == x && road.z == 1)
                .unwrap()
        };
        assert_eq!(
            (at(2).id.as_str(), at(2).base_height),
            ("core:street/slope", 1)
        );
        assert_eq!(
            (at(3).id.as_str(), at(3).base_height),
            ("core:street/straight", 2)
        );
        assert_eq!(
            (at(4).id.as_str(), at(4).base_height),
            ("core:street/slope", 1)
        );
        assert!([2, 3, 4]
            .into_iter()
            .all(|x| { at(x).flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0 }));
        assert_eq!(
            decode_chunk(world.get(0, 0).unwrap()).unwrap().heights,
            before
        );
    }

    #[test]
    fn automatic_bridge_keeps_clearance_over_a_lower_road_on_its_approach() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -3), (0, 3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        set_tile_terrain(&mut world, (2, 0), 0, true);
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let preview = world
            .preview_road_levels(&[(-6, 0), (6, 0)], "street", options)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        let crossing = preview
            .pieces
            .iter()
            .find(|road| road.x == 0 && road.z == 0 && road.base_height > 0)
            .unwrap();
        assert_eq!(
            i32::from(crossing.base_height),
            crate::constants::roads::BRIDGE_CLEARANCE_STEPS
        );
        assert_eq!(crossing.id, "core:street/straight");
        world
            .build_road_path_levels(&[(-6, 0), (6, 0)], "street", options)
            .unwrap();
        let roads = world.road_pieces_at(0, 0).unwrap();
        assert_eq!(roads.len(), 2);
        assert_eq!(
            roads.iter().map(|road| road.base_height).max().unwrap()
                - roads.iter().map(|road| road.base_height).min().unwrap(),
            crate::constants::roads::BRIDGE_CLEARANCE_STEPS as i16
        );
    }

    #[test]
    fn automatic_bridge_follows_uneven_banks_without_cutting_the_ramp() {
        let mut world = make_world();
        set_tile_terrain(&mut world, (4, 1), 0, true);
        let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let corner = (CHUNK_SIDE + 2) * crate::constants::terrain::CORNERS_PER_TILE as usize;
        data.heights[corner..corner + 4].copy_from_slice(&[1, 0, 0, 1]);
        let before = data.heights;
        world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();

        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let preview = world
            .preview_road_levels(&[(0, 1), (8, 1)], "street", options)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        assert!(preview.terrain_changes.is_empty());
        world
            .build_road_path_levels(&[(0, 1), (8, 1)], "street", options)
            .unwrap();
        let roads = stored_roads(&world);
        let bank = roads
            .iter()
            .find(|road| (road.x, road.z) == (2, 1))
            .unwrap();
        assert_eq!(bank.base_height, 1);
        assert_ne!(bank.flags & crate::constants::roads::BRIDGE_FLAG as u8, 0);
        assert_eq!(
            decode_chunk(world.get(0, 0).unwrap()).unwrap().heights,
            before
        );
    }

    #[test]
    fn a_ramp_cannot_be_built_inside_unmodified_terrain() {
        let mut world = make_world();
        let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let corner = (2 * CHUNK_SIDE + 2) * crate::constants::terrain::CORNERS_PER_TILE as usize;
        data.heights[corner + 2] = 1;
        world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();
        let before = world.get(0, 0).unwrap().to_vec();
        let preview = world
            .preview_road_levels(
                &[(2, 1), (2, 4)],
                "street",
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 1,
                    constant_height: false,
                    join: true,
                },
            )
            .unwrap();
        assert_eq!(preview.status, "red");
        assert_eq!(preview.reasons[0].code, "terrain_above_road");
        assert_eq!(world.get(0, 0).unwrap(), before);
    }

    #[test]
    fn legacy_earthwork_ramps_load_without_rewriting_their_terrain_or_flags() {
        let mut world = make_world();
        let mut data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let corner = (2 * CHUNK_SIDE + 2) * crate::constants::terrain::CORNERS_PER_TILE as usize;
        data.heights[corner..corner + 4].copy_from_slice(&[1, 1, 0, 0]);
        world.put(0, 0, encode_chunk(&data).unwrap()).unwrap();
        let legacy = PlacedRoad {
            id: "core:street/slope".into(),
            x: 2,
            z: 2,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        world.place_road_pieces(&[legacy.clone()]).unwrap();
        let saved = world.get(0, 0).unwrap().to_vec();
        let mut loaded = make_world();
        loaded.put(0, 0, saved.clone()).unwrap();
        assert_eq!(loaded.road_pieces_at(2, 2).unwrap(), vec![legacy]);
        assert_eq!(loaded.get(0, 0).unwrap(), saved);
        assert_eq!(
            decode_chunk(loaded.get(0, 0).unwrap()).unwrap().heights,
            data.heights
        );
    }

    #[test]
    fn levelled_segments_can_continue_from_a_ramp_endpoint() {
        let mut world = make_world();
        let uphill = RoadLevelOptions {
            start_level: 0,
            end_level: 2,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(8, 8), (8, 14)], "street", uphill)
            .unwrap();
        let downhill = RoadLevelOptions {
            start_level: 2,
            end_level: 0,
            ..uphill
        };

        let rulers = world.road_rulers((8, 14), "street", downhill).unwrap();
        assert!(rulers.start_ok, "{:?}", rulers.reason);
        let endpoint = rulers.directions[0]
            .tiles
            .iter()
            .find(|tile| tile.tile == (8, 19))
            .unwrap();
        assert_ne!(endpoint.class, "blocked", "{:?}", endpoint.reason);
        world
            .build_road_path_levels(&[(8, 14), (8, 19)], "street", downhill)
            .unwrap();
    }

    #[test]
    fn constant_height_over_a_valley_uses_a_bridge() {
        let mut world = make_world();
        for z in 0..=4 {
            set_tile_terrain(&mut world, (0, z), if z == 2 { 0 } else { 2 }, false);
        }
        let preview = world
            .preview_road_levels(
                &[(0, 0), (0, 4)],
                "street",
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: true,
                    join: true,
                },
            )
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        assert!(!preview.bridges.is_empty());
        assert!(preview
            .pieces
            .iter()
            .any(|piece| piece.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0));
    }

    #[test]
    fn disabling_join_keeps_adjacent_segments_disconnected() {
        let mut world = make_world();
        let joined = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(0, 0), (0, 2)], "street", joined)
            .unwrap();
        let original = stored_roads(&world);
        let separated = RoadLevelOptions {
            join: false,
            ..joined
        };
        let preview = world
            .preview_road_levels(&[(0, 3), (0, 5)], "street", separated)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        world
            .build_road_path_levels(&[(0, 3), (0, 5)], "street", separated)
            .unwrap();
        let roads = stored_roads(&world);
        assert!(original.is_subset(&roads));
    }

    #[test]
    fn crossing_transit_end_preserves_both_axes() {
        for profile in ["transit", "transit_oneway"] {
            for join in [false, true] {
                for z in [-3, 3] {
                    for x in [-3, 3] {
                        let mut world = make_world();
                        let options = RoadLevelOptions {
                            start_level: 0,
                            end_level: 0,
                            constant_height: false,
                            join,
                        };
                        world
                            .build_road_path_levels(&[(0, 0), (0, z)], profile, options)
                            .unwrap();
                        world
                            .build_road_path_levels(&[(x, 0), (-x, 0)], profile, options)
                            .unwrap();
                        let roads = stored_roads(&world);
                        let at = |x, z| roads.iter().find(|r| r.x == x && r.z == z).unwrap();
                        for (dx, dz) in [(0, z.signum()), (-1, 0), (1, 0)] {
                            assert!(
                                roads_connected(at(0, 0), at(dx, dz)).unwrap(),
                                "{profile} {join} {x} {z} {roads:?}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn perpendicular_neighbor_joins_only_when_enabled() {
        for existing in ["transit", "street"] {
            for join in [true, false] {
                let mut world = make_world();
                let options = RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: false,
                    join,
                };
                world
                    .build_road_path_levels(&[(0, -3), (0, -1)], existing, options)
                    .unwrap();
                world
                    .build_road_path_levels(&[(-3, 0), (3, 0)], "transit", options)
                    .unwrap();
                let roads = stored_roads(&world);
                let at = |z| roads.iter().find(|r| r.x == 0 && r.z == z).unwrap();
                assert_eq!(roads_connected(at(-1), at(0)).unwrap(), join);
            }
        }
    }
    #[test]
    fn joined_segments_do_not_attach_to_bridge_ramps() {
        let mut world = make_world();
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 2,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(2, 1), (2, 6)], "street", options)
            .unwrap();
        let original = stored_roads(&world);
        let ground = RoadLevelOptions {
            end_level: 0,
            ..options
        };
        {
            let path = [(-2, 2), (1, 2)];
            world
                .build_road_path_levels(&path, "street", ground)
                .unwrap();
            let roads = stored_roads(&world);
            assert!(original.is_subset(&roads), "{path:?}");
            for road in roads.iter().filter(|road| !original.contains(*road)) {
                let shape = definition(catalog().unwrap(), road).unwrap();
                assert!(
                    matches!(shape.shape.as_str(), "straight" | "dead_end"),
                    "{path:?}: {road:?}"
                );
            }
        }
    }

    #[test]
    fn disabling_join_over_an_existing_road_keeps_it_unchanged() {
        let mut world = make_world();
        let joined = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(0, -4), (0, 4)], "street", joined)
            .unwrap();
        world
            .build_road_path_levels(&[(-3, 4), (3, 4)], "street", joined)
            .unwrap();
        let original = stored_roads(&world);
        let separated = RoadLevelOptions {
            join: false,
            ..joined
        };
        for path in [[(0, -1), (0, 1)], [(0, 1), (0, 4)], [(-1, 4), (1, 4)]] {
            let preview = world
                .preview_road_levels(&path, "street", separated)
                .unwrap();
            assert_ne!(preview.status, "red", "{path:?}: {:?}", preview.reasons);
            world
                .build_road_path_levels(&path, "street", separated)
                .unwrap();
            assert_eq!(stored_roads(&world), original, "{path:?}");
        }
    }

    #[test]
    fn disabling_join_over_t_turn_and_x_preserves_existing_connections() {
        let cases = [
            (
                "T",
                "core:street/t",
                vec![vec![(0, -3), (0, 3)], vec![(0, 0), (3, 0)]],
                vec![(0, -1), (0, 1)],
                3,
            ),
            (
                "turn",
                "core:street/turn_90",
                vec![vec![(0, -3), (0, 0), (3, 0)]],
                vec![(0, -1), (0, 0), (1, 0)],
                2,
            ),
            (
                "X",
                "core:street/x",
                vec![vec![(0, -3), (0, 3)], vec![(-3, 0), (3, 0)]],
                vec![(0, -1), (0, 1)],
                4,
            ),
        ];
        let joined = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        for (name, junction_id, network, through, connector_count) in cases {
            for profile in ["street", "dirt", "highway"] {
                let mut world = make_world();
                for path in &network {
                    world
                        .build_road_path_levels(path, "street", joined)
                        .unwrap();
                }
                let original = stored_roads(&world);
                assert!(
                    original
                        .iter()
                        .any(|road| road.id == junction_id && road.x == 0 && road.z == 0),
                    "{name} fixture did not produce {junction_id}: {original:?}"
                );
                let original_pieces = original.iter().collect::<Vec<_>>();
                let mut original_connections = BTreeSet::new();
                for first in 0..original_pieces.len() {
                    for second in first + 1..original_pieces.len() {
                        let first_road = original_pieces[first];
                        let second_road = original_pieces[second];
                        if roads_connected(first_road, second_road).unwrap() {
                            let first_position = (first_road.x, first_road.z);
                            let second_position = (second_road.x, second_road.z);
                            if first_position != second_position {
                                original_connections.insert(if first_position < second_position {
                                    (first_position, second_position)
                                } else {
                                    (second_position, first_position)
                                });
                            }
                        }
                    }
                }

                let separated = RoadLevelOptions {
                    join: false,
                    ..joined
                };
                let preview = world
                    .preview_road_levels(&through, profile, separated)
                    .unwrap();
                assert_ne!(
                    preview.status, "red",
                    "{name} with {profile}: {:?}",
                    preview.reasons
                );
                world
                    .build_road_path_levels(&through, profile, separated)
                    .unwrap();
                let result = stored_roads(&world);
                if profile == "highway" {
                    let junction = result
                        .iter()
                        .find(|road| road.x == 0 && road.z == 0)
                        .unwrap_or_else(|| panic!("{name} junction disappeared"));
                    assert_eq!(
                        definition(catalog().unwrap(), junction)
                            .unwrap()
                            .connectors
                            .len(),
                        connector_count,
                        "{name} connectors changed with {profile}: {junction:?}"
                    );
                    let result_pieces = result.iter().collect::<Vec<_>>();
                    let mut result_connections = BTreeSet::new();
                    for first in 0..result_pieces.len() {
                        for second in first + 1..result_pieces.len() {
                            let first_road = result_pieces[first];
                            let second_road = result_pieces[second];
                            if roads_connected(first_road, second_road).unwrap() {
                                let first_position = (first_road.x, first_road.z);
                                let second_position = (second_road.x, second_road.z);
                                if first_position != second_position {
                                    result_connections.insert(
                                        if first_position < second_position {
                                            (first_position, second_position)
                                        } else {
                                            (second_position, first_position)
                                        },
                                    );
                                }
                            }
                        }
                    }
                    assert_eq!(
                        result_connections, original_connections,
                        "{name} connections changed with {profile}"
                    );
                } else {
                    assert_eq!(
                        result, original,
                        "{name} connections changed with {profile}"
                    );
                }
            }
        }
    }

    #[test]
    fn disabling_join_keeps_parallel_one_way_lanes_mergeable() {
        let mut world = make_world();
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        world
            .build_road_path_levels(&[(-3, 0), (3, 0)], "street_oneway", options)
            .unwrap();
        let original = stored_roads(&world);
        let preview = world
            .preview_road_levels(
                &[(-3, 1), (3, 1)],
                "street_oneway",
                RoadLevelOptions {
                    join: false,
                    ..options
                },
            )
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        world
            .build_road_path_levels(
                &[(-3, 1), (3, 1)],
                "street_oneway",
                RoadLevelOptions {
                    join: false,
                    ..options
                },
            )
            .unwrap();
        let roads = stored_roads(&world);
        assert!(original.is_subset(&roads));
        assert!(roads.iter().all(|road| {
            matches!(
                definition(catalog().unwrap(), road).unwrap().shape.as_str(),
                "straight" | "dead_end"
            )
        }));
    }

    #[test]
    fn all_profiles_preview_and_build_straights_and_sharp_turns() {
        let paths = [
            vec![(0, -4), (0, 4)],
            vec![(0, -4), (0, 0), (4, 0)],
            vec![(0, -4), (0, 0), (4, 0), (4, 4)],
        ];
        for profile in ROAD_PROFILES {
            for (case, path) in paths.iter().enumerate() {
                let mut world = make_world();
                let preview = world
                    .preview_road(path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    preview.status, "green",
                    "{} case {case}: {:?}",
                    profile.id, preview.reasons
                );
                assert!(world.modified_chunks().is_empty());
                assert_eq!(
                    preview
                        .pieces
                        .iter()
                        .filter(|road| road.id.ends_with("/turn_90"))
                        .count(),
                    case,
                    "{} case {case}: {:?}",
                    profile.id,
                    preview
                        .pieces
                        .iter()
                        .map(|road| (&road.id, road.x, road.z, road.rot_mirror, road.flags))
                        .collect::<Vec<_>>()
                );
                world
                    .build_road_path(path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    stored_roads(&world),
                    preview.pieces.iter().cloned().collect()
                );
                let built = world.modified_chunks();
                world.undo().unwrap();
                assert!(stored_roads(&world).is_empty());
                world.redo().unwrap();
                assert_eq!(world.modified_chunks(), built);
            }
        }
    }

    #[test]
    fn preview_and_build_match_for_deterministic_path_samples() {
        let mut state = 0x5eed_u32;
        for case in 0..16 {
            let mut path = vec![(-12, -12)];
            for _ in 0..12 {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                let (x, z) = *path.last().unwrap();
                path.push(if state & 1 == 0 {
                    (x + 1, z)
                } else {
                    (x, z + 1)
                });
            }

            for profile in ROAD_PROFILES {
                let mut world = make_world();
                let preview = world
                    .preview_road(&path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    preview.status, "green",
                    "{} case {case}: {:?}",
                    profile.id, preview.reasons
                );
                world
                    .build_road_path(&path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    stored_roads(&world),
                    preview.pieces.iter().cloned().collect(),
                    "{} case {case}",
                    profile.id
                );
            }
        }
    }

    #[test]
    fn one_way_paths_keep_directionally_compatible_connectors() {
        for path in [
            vec![(0, -4), (0, 4)],
            vec![(0, -4), (0, 0), (4, 0)],
            vec![(0, -4), (0, 0), (4, 0), (4, 4)],
        ] {
            let mut world = make_world();
            let preview = world
                .preview_road(&path, "street_oneway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{:?}", preview.reasons);
            for first in &preview.pieces {
                for next in &preview.pieces {
                    if (first.x - next.x).abs() + (first.z - next.z).abs() == 1 {
                        assert!(
                            roads_connected(first, next).unwrap(),
                            "path {path:?}: {first:?} does not connect to {next:?}"
                        );
                    }
                }
            }
            world
                .build_road_path(&path, "street_oneway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(
                stored_roads(&world),
                preview.pieces.iter().cloned().collect()
            );
        }
    }

    #[test]
    fn adjacent_one_way_paths_keep_parallel_lanes_and_undo_separately() {
        for profile in ["highway", "street_oneway", "transit_oneway"] {
            for vertical in [false, true] {
                for side in [-1, 1] {
                    for opposing in [false, true] {
                        let point = |along, across| {
                            if vertical {
                                (across, along)
                            } else {
                                (along, across)
                            }
                        };
                        let first = [point(-3, 0), point(3, 0)];
                        let mut second = [point(-3, side), point(3, side)];
                        if opposing {
                            second.reverse();
                        }
                        let mut world = make_world();
                        world
                            .build_road_path(&first, profile, RoadHeightMode::Follow, 0.0)
                            .unwrap();
                        let before = central_chunks(&mut world);
                        let first_roads = stored_roads(&world);
                        let preview = world
                            .preview_road(&second, profile, RoadHeightMode::Follow, 0.0)
                            .unwrap_or_else(|error| {
                                panic!("{profile}, {vertical}, {side}, {opposing}: {error}")
                            });
                        assert_eq!(
                            preview.status, "green",
                            "{profile}, {vertical}, {side}, {opposing}: {:?}",
                            preview.reasons
                        );
                        world
                            .build_road_path(&second, profile, RoadHeightMode::Follow, 0.0)
                            .unwrap();
                        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
                        assert!(roads
                            .iter()
                            .cloned()
                            .collect::<BTreeSet<_>>()
                            .is_superset(&first_roads));
                        assert!(roads.iter().all(|road| {
                            let shape = &definition(catalog().unwrap(), road).unwrap().shape;
                            shape == "straight" || shape == "dead_end"
                        }));
                        for across in [0, side] {
                            for along in -3..3 {
                                let at = |tile| {
                                    roads.iter().find(|road| (road.x, road.z) == tile).unwrap()
                                };
                                assert!(
                                    roads_connected(
                                        at(point(along, across)),
                                        at(point(along + 1, across))
                                    )
                                    .unwrap(),
                                    "{profile}, {vertical}, {side}, {opposing}, {along}, {across}: {:?} -> {:?}",
                                    at(point(along, across)),
                                    at(point(along + 1, across))
                                );
                            }
                        }
                        let merges = compute_road_merges(&roads).unwrap();
                        assert_eq!(
                            merges.seams.len(),
                            if profile == "highway" {
                                7
                            } else if opposing {
                                0
                            } else {
                                5
                            },
                            "{profile}, {vertical}, {side}, {opposing}"
                        );
                        let after = central_chunks(&mut world);
                        world.undo().unwrap();
                        assert_eq!(central_chunks(&mut world), before);
                        world.redo().unwrap();
                        assert_eq!(central_chunks(&mut world), after);
                        world.remove_roads(&[point(0, side)]).unwrap();
                        assert!(stored_roads(&world).is_superset(&first_roads));
                        world.undo().unwrap();
                        assert_eq!(central_chunks(&mut world), after);
                    }
                }
            }
        }
    }

    #[test]
    fn four_highway_lanes_form_two_opposing_parallel_groups() {
        let mut world = make_world();
        for (z, reverse) in [(0, false), (1, false), (2, true), (3, true)] {
            let mut path = [(-3, z), (3, z)];
            if reverse {
                path.reverse();
            }
            let preview = world
                .preview_road(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{:?}", preview.reasons);
            world
                .build_road_path(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        let merges = compute_road_merges(&roads).unwrap();
        assert_eq!(roads.len(), 28);
        assert_eq!(merges.seams.len(), 21);
        let barriers = merges
            .seams
            .iter()
            .filter(|seam| seam.seam_type == super::super::road_merge::RoadSeamType::MedianBarrier)
            .collect::<Vec<_>>();
        assert_eq!(barriers.len(), 7);
        assert!(barriers
            .iter()
            .all(|seam| [seam.first.z, seam.second.z] == [1, 2]
                || [seam.first.z, seam.second.z] == [2, 1]));
        assert_eq!(
            merges
                .seams
                .iter()
                .filter(|seam| {
                    seam.seam_type == super::super::road_merge::RoadSeamType::LaneDivider
                })
                .count(),
            14
        );
    }

    #[test]
    fn four_lane_highway_crossing_with_street_forms_intersection_clusters() {
        let mut world = make_world();
        for (z, reverse) in [(0, false), (1, false), (2, true), (3, true)] {
            let mut path = [(-3, z), (3, z)];
            if reverse {
                path.reverse();
            }
            world
                .build_road_path(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }

        let crossing = [(0, -3), (0, 6)];
        let preview = world
            .preview_road(&crossing, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert!(preview
            .reasons
            .iter()
            .any(|reason| reason.code == "highway_at_grade"));
        world
            .build_road_path(&crossing, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();

        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        let clusters = compute_intersection_clusters(&roads).unwrap();
        let index = catalog().unwrap();
        assert!(
            clusters.iter().any(|cluster| {
                cluster.members.len() > 1
                    && cluster.members.iter().all(|road| {
                        let shape = definition(index, road).unwrap();
                        let profiles = shape
                            .connectors
                            .iter()
                            .map(|connector| connector.signature.profile.as_str())
                            .collect::<BTreeSet<_>>();
                        profiles.contains("highway") && profiles.contains("street")
                    })
            }),
            "{clusters:?}"
        );
        let graph = super::super::road_graph::build_lane_graph(&roads).unwrap();
        let start_lanes = graph
            .lanes
            .iter()
            .filter(|lane| lane.road_id == "core:highway/straight" && lane.id.contains("@-2,0,"))
            .map(|lane| lane.id.as_str())
            .collect::<BTreeSet<_>>();
        let end_lanes = graph
            .lanes
            .iter()
            .filter(|lane| lane.road_id == "core:highway/straight" && lane.id.contains("@2,0,"))
            .map(|lane| lane.id.as_str())
            .collect::<BTreeSet<_>>();
        assert!(
            start_lanes.iter().any(|start| {
                let mut reached = BTreeSet::from([*start]);
                for _ in 0..graph.lanes.len() {
                    for connection in &graph.connections {
                        if reached.contains(connection.from_lane.as_str()) {
                            reached.insert(connection.to_lane.as_str());
                        }
                    }
                }
                end_lanes.iter().any(|end| reached.contains(end))
            }),
            "{roads:?}"
        );
    }

    #[test]
    fn staggered_parallel_one_way_paths_do_not_form_intersections() {
        for profile in ["highway", "street_oneway", "transit_oneway"] {
            let mut world = make_world();
            world
                .build_road_path(&[(0, 0), (0, 6)], profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let second = [(1, 2), (1, 4)];
            let preview = world
                .preview_road(&second, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "{profile}: {:?}", preview.reasons);
            world
                .build_road_path(&second, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
            assert!(roads
                .iter()
                .all(|road| !road.id.ends_with("/t") && !road.id.ends_with("/x")));
            assert!(!compute_road_merges(&roads).unwrap().seams.is_empty());
        }
    }

    #[test]
    fn one_way_paths_still_form_real_crossings() {
        for profile in ["street_oneway", "transit_oneway"] {
            let mut world = make_world();
            world
                .build_road_path(&[(-3, 0), (3, 0)], profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let crossing = world
                .preview_road(&[(0, -3), (0, 3)], profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(
                crossing.status, "green",
                "{profile}: {:?}",
                crossing.reasons
            );
            assert!(crossing
                .pieces
                .iter()
                .any(|road| road.id == format!("core:{profile}/x")));
        }
    }

    #[test]
    fn template_next_to_parallel_highways_keeps_existing_lanes() {
        let mut world = make_world();
        for x in [0, 1] {
            world
                .build_road_path(&[(x, -3), (x, 3)], "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        let first = central_chunks(&mut world);
        let first_roads = stored_roads(&world);
        let piece = PlacedRoad {
            id: "core:street/straight".into(),
            x: 2,
            z: 0,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        world.place_road_template(&[piece], (2, 0)).unwrap();
        assert!(stored_roads(&world).is_superset(&first_roads));
        world.undo().unwrap();
        assert_eq!(central_chunks(&mut world), first);
    }

    #[test]
    fn parallel_highways_work_after_an_at_grade_crossing() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let source = GeneratedSource::new(0, bounds, "plain", 0).unwrap();
        let mut world = ChunkWorld::new(bounds, source).unwrap();
        let empty = central_chunks(&mut world);
        world
            .build_road_path(&[(2, 1), (2, 7)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let first = central_chunks(&mut world);
        let pieces = (1..=7)
            .flat_map(|z| world.road_pieces_at(2, z).unwrap())
            .collect::<Vec<_>>();
        let crossing = world
            .preview_road(&[(0, 4), (5, 4)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(crossing.status, "yellow");
        world
            .build_road_path(&[(0, 4), (5, 4)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world.undo().unwrap();
        assert_eq!(central_chunks(&mut world), first);
        let result = world.preview_road(&[(3, 1), (3, 7)], "highway", RoadHeightMode::Follow, 0.0);
        assert!(result.is_ok(), "{pieces:?}: {result:?}");
        let preview = result.unwrap();
        assert_ne!(preview.status, "red", "{pieces:?}: {:?}", preview.reasons);
        world
            .build_road_path(&[(3, 1), (3, 7)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        for x in [2, 3] {
            for z in 1..7 {
                let first = world.road_pieces_at(x, z).unwrap().pop().unwrap();
                let next = world.road_pieces_at(x, z + 1).unwrap().pop().unwrap();
                assert!(
                    roads_connected(&first, &next).unwrap(),
                    "{first:?} -> {next:?}"
                );
            }
        }
        world.undo().unwrap();
        assert_eq!(central_chunks(&mut world), first);
        world.undo().unwrap();
        assert_eq!(central_chunks(&mut world), empty);
    }

    #[test]
    fn plain_highways_build_on_empty_ground_without_crossing_warnings() {
        for path in [
            vec![(0, 0), (0, 8)],
            vec![(0, 8), (0, 0)],
            vec![(0, 0), (8, 0)],
            vec![(0, 0), (6, 6)],
            vec![(0, 0), (0, 6), (6, 6)],
            vec![(6, 6), (0, 6), (0, 0)],
        ] {
            let mut world = make_world();
            let preview = world
                .preview_road(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_ne!(preview.status, "red", "{path:?}: {:?}", preview.reasons);
            assert!(
                preview
                    .reasons
                    .iter()
                    .all(|reason| reason.code != "highway_at_grade"),
                "{path:?}: {:?}",
                preview.reasons
            );
            world
                .build_road_path(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert!(!stored_roads(&world).is_empty(), "{path:?}");
        }
    }

    #[test]
    fn highway_crossing_is_yellow_and_undoable() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -3), (0, 3)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let before = stored_roads(&world);
        let crossing = [(-3, 0), (3, 0)];
        let preview = world
            .preview_road(&crossing, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow");
        assert_eq!(preview.reasons[0].code, "highway_at_grade");
        world
            .build_road_path(&crossing, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_ne!(stored_roads(&world), before);
        assert!(world.can_undo() && !world.can_redo());
        world.undo().unwrap();
        assert_eq!(stored_roads(&world), before);
        world.redo().unwrap();
        assert_ne!(stored_roads(&world), before);
    }

    #[test]
    fn right_angle_ramp_extensions_join_in_all_orientations() {
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        for (offset, dx, dz, swap) in [0, 1].into_iter().flat_map(|offset| {
            [-1, 1].into_iter().flat_map(move |dx| {
                [-1, 1]
                    .into_iter()
                    .flat_map(move |dz| [false, true].map(|swap| (offset, dx, dz, swap)))
            })
        }) {
            let tile = |x, z| {
                if swap {
                    (z * dz, x * dx)
                } else {
                    (x * dx, z * dz)
                }
            };
            let profile = "ramp";
            let mut world = make_world();
            world
                .build_road_path_levels(&[tile(0, 0), tile(0, 5)], profile, options)
                .unwrap();
            world
                .build_road_path_levels(&[tile(offset, 5), tile(5, 5)], profile, options)
                .unwrap();
            let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
            let corner = roads
                .iter()
                .find(|road| (road.x, road.z) == tile(0, 5))
                .unwrap();
            for position in [tile(0, 4), tile(1, 5)] {
                let neighbor = roads
                    .iter()
                    .find(|road| (road.x, road.z) == position)
                    .unwrap();
                assert!(
                    roads_connected(corner, neighbor).unwrap(),
                    "{profile}: {corner:?} -> {neighbor:?}"
                );
            }
        }
    }

    #[test]
    fn rulers_reuse_chunk_snapshots_without_mutating_the_world() {
        use std::cell::RefCell;
        use std::rc::Rc;
        struct CountingSource {
            flat: FlatSource,
            loads: Rc<RefCell<BTreeMap<(i32, i32), usize>>>,
        }
        impl ChunkSource for CountingSource {
            fn load(&self, cx: i32, cz: i32) -> Result<Vec<u8>, WorldError> {
                *self.loads.borrow_mut().entry((cx, cz)).or_default() += 1;
                self.flat.load(cx, cz)
            }
            fn roads_use_builtin_catalog(&self) -> bool {
                true
            }
        }
        let loads = Rc::new(RefCell::new(BTreeMap::new()));
        let mut world = ChunkWorld::new(
            make_world().bounds(),
            CountingSource {
                flat: FlatSource::new().unwrap(),
                loads: loads.clone(),
            },
        )
        .unwrap();
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let rulers = world.road_rulers((0, 0), "highway", options).unwrap();
        assert!(rulers.start_ok);
        assert!(rulers
            .directions
            .iter()
            .all(|direction| !direction.tiles.is_empty()));
        assert!(
            loads.borrow().values().all(|&count| count <= 5),
            "{:?}",
            loads.borrow()
        );
        assert!(world.resident.is_empty());
        assert!(world.modified.is_empty());
        assert!(!world.can_undo());
        for direction in rulers.directions {
            for entry in direction.tiles.iter().step_by(9) {
                let preview = world
                    .preview_road_levels(&[(0, 0), entry.tile], "highway", options)
                    .unwrap();
                assert_eq!(
                    entry.class == "blocked",
                    preview.status == "red",
                    "{entry:?}"
                );
            }
        }
        world
            .build_road_path_levels(&[(-5, 3), (5, 3)], "street", options)
            .unwrap();
        let rulers = world.road_rulers((0, 0), "highway", options).unwrap();
        assert!(rulers.directions[0]
            .tiles
            .iter()
            .any(|tile| tile.tile == (0, 8) && tile.class != "blocked"));
        world
            .build_road_path_levels(&[(0, 0), (0, 8)], "highway", options)
            .unwrap();
    }

    #[test]
    fn preview_warns_for_short_auxiliary_lanes_and_rejects_left_ramps() {
        let mut short_world = make_world();
        short_world
            .build_road_path(&[(0, 0), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let short = short_world
            .preview_road(
                &[(1, 0), (1, 2), (3, 2)],
                "ramp",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        assert_eq!(short.status, "yellow", "{:?}", short.reasons);
        assert_eq!(short.reasons[0].code, "short_merge_lane");

        let mut long_world = make_world();
        long_world
            .build_road_path(&[(0, 0), (0, 4)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let long = long_world
            .preview_road(&[(1, 0), (1, 4)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(long.status, "green", "{:?}", long.reasons);

        let mut left_world = make_world();
        left_world
            .build_road_path(&[(0, 0), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let left = left_world
            .preview_road(&[(-1, 0), (-1, 2)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(left.status, "red");
        assert_eq!(left.reasons[0].code, "merge_left_not_allowed");
    }

    #[test]
    fn ramp_dead_ends_merge_only_as_the_end_of_a_merged_ramp() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, 0), (0, 4)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(1, 0), (1, 1)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        assert!(roads.iter().any(|road| road.id == "core:ramp/dead_end"));
        let merges = compute_road_merges(&roads).unwrap();
        assert!(merges.auxiliary_lanes.is_empty(), "{merges:?}");
        assert!(merges.invalid_left_ramps.is_empty());
    }

    #[test]
    fn building_highway_after_ramp_checks_merge_side_and_length() {
        for (highway, left_ramp, right_ramp) in [
            (
                [(0, 0), (0, 2)],
                vec![(-1, 0), (-1, 2)],
                vec![(1, 0), (1, 2), (3, 2)],
            ),
            (
                [(0, 0), (2, 0)],
                vec![(0, 1), (2, 1)],
                vec![(0, -1), (2, -1), (2, -3)],
            ),
            (
                [(16, 0), (16, 2)],
                vec![(15, 0), (15, 2)],
                vec![(17, 0), (17, 2), (19, 2)],
            ),
        ] {
            let mut left_world = make_world();
            left_world
                .build_road_path(&left_ramp, "ramp", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let before = left_world.modified_chunks();
            let left = left_world
                .preview_road(&highway, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(left.status, "red", "{:?}", left.reasons);
            assert_eq!(left.reasons[0].code, "merge_left_not_allowed");
            assert!(left_world
                .build_road_path(&highway, "highway", RoadHeightMode::Follow, 0.0)
                .is_err());
            assert_eq!(left_world.modified_chunks(), before);

            let mut right_world = make_world();
            right_world
                .build_road_path(&right_ramp, "ramp", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let right = right_world
                .preview_road(&highway, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(right.status, "yellow", "{:?}", right.reasons);
            assert!(right
                .reasons
                .iter()
                .any(|reason| reason.code == "short_merge_lane"));
        }
    }

    #[test]
    fn diagonal_paths_preview_and_build_for_every_profile() {
        let paths = [
            vec![(0, 0), (4, 4)],
            vec![(0, -4), (0, 0), (4, 4)],
            vec![(0, 0), (4, 4), (8, 0)],
            vec![(0, -4), (0, 0), (4, 4), (4, 8)],
        ];
        for profile in ROAD_PROFILES {
            for (case, path) in paths.iter().enumerate() {
                let mut world = make_world();
                let preview = world
                    .preview_road(path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    preview.status, "green",
                    "{} path {path:?}: {:?}",
                    profile.id, preview.reasons
                );
                assert!(
                    preview.pieces.iter().any(|road| road.id.ends_with("/diag")),
                    "{} path {path:?}: {:?}",
                    profile.id,
                    preview.pieces
                );
                if case == 3 {
                    assert!(
                        preview
                            .pieces
                            .iter()
                            .filter(|road| road.id.ends_with("/diag_in"))
                            .count()
                            >= 2,
                        "{} transition path: {:?}",
                        profile.id,
                        preview.pieces
                    );
                }
                if case == 2 {
                    assert!(
                        preview
                            .pieces
                            .iter()
                            .all(|road| !road.id.ends_with("/turn_90")),
                        "{} two-45-turn path: {:?}",
                        profile.id,
                        preview.pieces
                    );
                }
                world
                    .build_road_path(path, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    stored_roads(&world),
                    preview.pieces.iter().cloned().collect(),
                    "{} path {path:?}",
                    profile.id
                );
            }
        }
    }

    #[test]
    fn intermediate_diagonal_waypoints_keep_the_same_straight_path() {
        for (dx, dz) in [(1, 1), (1, -1), (-1, 1), (-1, -1)] {
            for profile in ROAD_PROFILES {
                let mut world = make_world();
                let endpoints = [(0, 0), (dx * 4, dz * 4)];
                let waypoints = (0..=4).map(|i| (dx * i, dz * i)).collect::<Vec<_>>();
                let direct = world
                    .preview_road(&endpoints, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let stepped = world
                    .preview_road(&waypoints, profile.id, RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(direct.status, "green", "{} {endpoints:?}", profile.id);
                assert_eq!(stepped.status, "green", "{} {waypoints:?}", profile.id);
                assert_eq!(
                    direct.pieces, stepped.pieces,
                    "{} {waypoints:?}",
                    profile.id
                );
            }
        }
    }

    #[test]
    fn diagonal_intersections_are_rejected_by_triangle_overlap() {
        let mut diagonal_world = make_world();
        diagonal_world
            .build_road_path(&[(-3, -3), (3, 3)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let diagonal_crossing = diagonal_world
            .preview_road(&[(-3, 3), (3, -3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(diagonal_crossing.status, "red");
    }

    #[test]
    fn oneway_corner_gaining_two_way_branch_keeps_every_turn() {
        use super::super::road_graph::build_lane_graph;
        let mut world = make_world();
        world
            .build_road_path(
                &[(0, 4), (0, 0), (-4, 0)],
                "street_oneway",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        world
            .build_road_path(&[(0, -4), (0, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        let graph = build_lane_graph(&roads).unwrap();
        let connects = |from: &str, to: &str| {
            graph.connections.iter().any(|connection| {
                connection.from_lane.contains(from) && connection.to_lane.contains(to)
            })
        };
        assert!(connects(
            "street_oneway/straight@0,1,",
            "street_oneway/t@0,0,"
        ));
        assert!(connects(
            "street_oneway/t@0,0,",
            "street_oneway/straight@-1,0,"
        ));
        assert!(connects(
            "street_oneway/t@0,0,",
            "end_join_street_oneway_00@0,-1,"
        ));
    }
    #[test]
    fn oncoming_ramp_bridges_over_a_highway_stay_separate_in_either_build_order() {
        let ground = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: true,
            join: true,
        };
        let bridge = RoadLevelOptions {
            start_level: 1,
            end_level: 1,
            ..ground
        };
        for highway_first in [true, false] {
            let mut world = make_world();
            let highway = (&[(-8, 0), (8, 0)][..], "highway", ground);
            let bridges = [
                (&[(0, -8), (0, 8)][..], "ramp", bridge),
                (&[(1, 8), (1, -8)][..], "ramp", bridge),
            ];
            if highway_first {
                world
                    .build_road_path_levels(highway.0, highway.1, highway.2)
                    .unwrap();
            }
            for (path, profile, options) in bridges {
                world
                    .build_road_path_levels(path, profile, options)
                    .unwrap();
            }
            if !highway_first {
                world
                    .build_road_path_levels(highway.0, highway.1, highway.2)
                    .unwrap();
            }
            let roads = stored_roads(&world);
            for road in roads
                .iter()
                .filter(|road| road.id.starts_with("core:ramp/") && road.z.abs() <= 3)
            {
                assert_eq!(road.id, "core:ramp/straight", "{highway_first}: {road:?}");
            }
        }
    }

    #[test]
    fn two_parallel_ramps_split_from_and_merge_into_a_highway_end() {
        use super::super::road_graph::{build_lane_graph, GraphConnectionKind};
        const JUNCTION: &str = "core:highway/ramp_junction";
        let length = crate::constants::roads::RAMP_JUNCTION_LENGTH_TILES;
        for (dx, dz) in [(0, 1), (1, 0), (0, -1), (-1, 0)] {
            for side in [1, -1] {
                for merge in [false, true] {
                    for order in 0..3 {
                        let case = format!("{dx},{dz} side={side} merge={merge} order={order}");
                        let tile =
                            |along, across| (dx * along + dz * across, dz * along - dx * across);
                        let path = |from: (i32, i32), to: (i32, i32)| {
                            if merge {
                                [to, from]
                            } else {
                                [from, to]
                            }
                        };
                        let highway = ("highway", path(tile(-4, 0), tile(-1, 0)));
                        let main = ("ramp", path(tile(0, 0), tile(5, 0)));
                        let other = ("ramp", path(tile(0, side), tile(5, side)));
                        let steps = match order {
                            0 => [highway, main, other],
                            1 => [highway, other, main],
                            _ => [main, other, highway],
                        };
                        let mut world = make_world();
                        for (profile, path) in &steps[..2] {
                            world
                                .build_road_path(path, profile, RoadHeightMode::Follow, 0.0)
                                .unwrap_or_else(|error| panic!("{case}: {error:?}"));
                        }
                        let (profile, last) = steps[2];
                        let preview = world
                            .preview_road(&last, profile, RoadHeightMode::Follow, 0.0)
                            .unwrap();
                        let junction = preview
                            .pieces
                            .iter()
                            .find(|piece| piece.id == JUNCTION)
                            .unwrap_or_else(|| panic!("{case}: {preview:?}"))
                            .clone();
                        world
                            .build_road_path(&last, profile, RoadHeightMode::Follow, 0.0)
                            .unwrap();
                        let roads = stored_roads(&world);
                        assert!(roads.contains(&junction), "{case}");
                        assert_eq!(
                            roads.iter().filter(|road| road.id == JUNCTION).count(),
                            1,
                            "{case}"
                        );
                        let graph =
                            build_lane_graph(&roads.into_iter().collect::<Vec<_>>()).unwrap();
                        let lanes = graph
                            .lanes
                            .iter()
                            .filter(|lane| lane.road_id == JUNCTION)
                            .map(|lane| lane.id.clone())
                            .collect::<Vec<_>>();
                        assert_eq!(lanes.len(), 2, "{case}");
                        let linked = |from: &str, to: &str| {
                            graph.connections.iter().any(|edge| {
                                edge.kind == GraphConnectionKind::Continue
                                    && edge.from_lane.starts_with(from)
                                    && edge.to_lane.starts_with(to)
                            })
                        };
                        for across in [0, side] {
                            let (x, z) = tile(length, across);
                            let ramp = format!("core:ramp/straight@{x},{z},");
                            assert!(
                                lanes.iter().any(|lane| if merge {
                                    linked(&ramp, lane)
                                } else {
                                    linked(lane, &ramp)
                                }),
                                "{case}: no lane continues through {ramp}"
                            );
                        }
                        for lane in &lanes {
                            let highway = "core:highway/straight@";
                            assert!(
                                if merge {
                                    linked(lane, highway)
                                } else {
                                    linked(highway, lane)
                                },
                                "{case}: {lane} is not fed from the highway"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn ramps_shorter_than_the_junction_keep_the_plain_end_join() {
        let mut world = make_world();
        let length = crate::constants::roads::RAMP_JUNCTION_LENGTH_TILES;
        for (profile, path) in [
            ("highway", [(0, -4), (0, -1)]),
            ("ramp", [(0, 0), (0, 5)]),
            ("ramp", [(1, 0), (1, length - 2)]),
        ] {
            world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        assert!(stored_roads(&world)
            .iter()
            .all(|road| road.id != "core:highway/ramp_junction"));
    }

    #[test]
    fn oncoming_ramp_does_not_replace_the_highway_end_join() {
        let mut world = make_world();
        for (profile, path) in [
            ("highway", [(0, -4), (0, -1)]),
            ("ramp", [(0, 0), (0, 4)]),
            ("ramp", [(1, 4), (1, 0)]),
        ] {
            world
                .build_road_path(&path, profile, RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        let join = world.road_pieces_at(0, 0).unwrap().remove(0);
        assert_eq!(
            definition(catalog().unwrap(), &join).unwrap().shape,
            "end_join"
        );
    }

    #[test]
    fn shorter_parallel_highway_gets_tapers_along_a_regional_carriageway() {
        use super::super::road_graph::{build_lane_graph, GraphConnectionKind};
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let mut world = make_world();
        let changed = world
            .build_road_path_levels(&[(-8, 0), (8, 0)], "highway", options)
            .unwrap();
        for (cx, cz) in changed {
            let mut chunk = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
            let mut section = decode_roads_section(&chunk.roads).unwrap();
            for piece in &mut section.pieces {
                piece.regional_id = 1;
                piece.flags |= crate::constants::world_format::ROAD_REGIONAL_FLAG as u8;
            }
            chunk.roads = encode_roads_section(&section).unwrap();
            world.put(cx, cz, encode_chunk(&chunk).unwrap()).unwrap();
        }
        world
            .build_road_path_levels(&[(-4, -1), (3, -1)], "highway", options)
            .unwrap();
        let roads = stored_roads(&world);
        let graph = build_lane_graph(&roads.iter().cloned().collect::<Vec<_>>()).unwrap();
        for x in [-5, 4] {
            assert!(
                roads.iter().any(|road| {
                    road.x == x
                        && road.z == 0
                        && road.regional_id == 1
                        && road.id.contains("diag_t")
                }),
                "missing regional taper at {x}"
            );
        }
        for (from, to) in [
            (
                "diag_t_highway_main_straight_00@-5,0,",
                "highway/diag_in@-4,-1,",
            ),
            (
                "highway/diag_in@4,-1,",
                "diag_t_highway_main_straight_00@4,0,",
            ),
            (
                "diag_t_highway_main_straight_00@4,0,",
                "highway/straight@6,0,",
            ),
        ] {
            assert!(
                graph.connections.iter().any(|connection| {
                    connection.from_lane.contains(from)
                        && connection.to_lane.contains(to)
                        && connection.kind == GraphConnectionKind::Continue
                }),
                "missing continuation from {from} to {to}"
            );
        }
    }

    #[test]
    fn shorter_parallel_highway_gets_drivable_diagonal_tapers_at_both_ends() {
        use super::super::road_graph::{build_lane_graph, GraphConnectionKind};
        for (dx, dz) in [(0, 1), (1, 0), (0, -1), (-1, 0)] {
            for side in [-1, 1] {
                let tile = |along, across| {
                    (
                        -16 + dx * along + dz * across,
                        -16 + dz * along - dx * across,
                    )
                };
                let trunk = [tile(0, 0), tile(10, 0)];
                let parallel = [tile(3, side), tile(7, side)];
                let mut world = make_world();
                world
                    .build_road_path(&trunk, "highway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let before = stored_roads(&world);
                let preview = world
                    .preview_road(&parallel, "highway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(
                    preview.status, "green",
                    "{parallel:?}: {:?}",
                    preview.reasons
                );
                world
                    .build_road_path(&parallel, "highway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                let roads = stored_roads(&world);
                let shapes = roads
                    .iter()
                    .map(|road| definition(catalog().unwrap(), road).unwrap().shape.as_str())
                    .collect::<Vec<_>>();
                assert_eq!(
                    shapes
                        .iter()
                        .filter(|&&shape| matches!(shape, "side_join" | "diag_t"))
                        .count(),
                    2,
                    "{parallel:?}: {roads:?}"
                );
                assert_eq!(
                    shapes.iter().filter(|&&shape| shape == "diag_in").count(),
                    2,
                    "{parallel:?}: {roads:?}"
                );
                let graph = build_lane_graph(&roads.iter().cloned().collect::<Vec<_>>()).unwrap();
                let turns = graph
                    .lanes
                    .iter()
                    .filter(|lane| lane.kink45)
                    .collect::<Vec<_>>();
                assert!(!turns.is_empty());
                for lane in turns {
                    assert!(
                        graph.connections.iter().any(|connection| connection.kind
                            == GraphConnectionKind::Continue
                            && connection.from_lane == lane.id),
                        "missing exit: {}",
                        lane.id
                    );
                    assert!(
                        graph.connections.iter().any(|connection| connection.kind
                            == GraphConnectionKind::Continue
                            && connection.to_lane == lane.id),
                        "missing entry: {}",
                        lane.id
                    );
                }
                world.undo().unwrap();
                assert_eq!(stored_roads(&world), before);
                world.undo().unwrap();
                assert!(stored_roads(&world).is_empty());
                world.redo().unwrap();
                assert_eq!(stored_roads(&world), before);
                world.redo().unwrap();
                assert_eq!(stored_roads(&world), roads);
            }
        }
    }

    #[test]
    fn opposite_parallel_highway_does_not_get_tapers() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, 0), (0, 10)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(1, 7), (1, 3)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert!(stored_roads(&world)
            .iter()
            .all(|road| definition(catalog().unwrap(), road).unwrap().shape == "straight"));
    }

    #[test]
    fn diagonal_paths_continue_straight_endpoints_without_a_junction() {
        for profile in ROAD_PROFILES {
            for rotation in 0..4 {
                let rotate = |(x, z): (i32, i32)| match rotation {
                    0 => (x, z),
                    1 => (z, -x),
                    2 => (-x, -z),
                    _ => (-z, x),
                };
                for reverse in [false, true] {
                    let mut paths = [
                        vec![rotate((0, -4)), rotate((0, 0))],
                        vec![rotate((0, 0)), rotate((4, 4))],
                    ];
                    if reverse {
                        paths.reverse();
                        for path in &mut paths {
                            path.reverse();
                        }
                    }
                    let mut world = make_world();
                    world
                        .build_road_path(&paths[0], profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let before = stored_roads(&world);
                    let preview = world
                        .preview_road(&paths[1], profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    assert_eq!(
                        preview.status, "green",
                        "{} {paths:?}: {:?}",
                        profile.id, preview.reasons
                    );
                    world
                        .build_road_path(&paths[1], profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let roads = stored_roads(&world);
                    let turn = roads
                        .iter()
                        .find(|road| {
                            definition(catalog().unwrap(), road).unwrap().shape == "diag_in"
                        })
                        .unwrap_or_else(|| panic!("{} {paths:?}: {roads:?}", profile.id));
                    let connected = roads
                        .iter()
                        .filter(|road| *road != turn)
                        .filter(|road| roads_connected(turn, road).unwrap())
                        .count();
                    assert_eq!(connected, 2, "{} {paths:?}", profile.id);
                    world.undo().unwrap();
                    assert_eq!(stored_roads(&world), before);
                    world.redo().unwrap();
                    assert_eq!(stored_roads(&world), roads);
                }
            }
        }
    }

    #[test]
    fn diagonals_leave_straight_road_ends_in_every_direction() {
        let connected = |roads: &[PlacedRoad], from: (i32, i32), to: (i32, i32)| {
            let owner = |tile| {
                roads
                    .iter()
                    .position(|road| footprint(catalog().unwrap(), road).unwrap().contains(&tile))
                    .unwrap_or_else(|| panic!("no road at {tile:?}: {roads:?}"))
            };
            let target = owner(to);
            let mut seen = BTreeSet::from([owner(from)]);
            let mut stack = seen.iter().copied().collect::<Vec<_>>();
            while let Some(current) = stack.pop() {
                for (next, road) in roads.iter().enumerate() {
                    if !seen.contains(&next) && roads_connected(&roads[current], road).unwrap() {
                        seen.insert(next);
                        stack.push(next);
                    }
                }
            }
            seen.contains(&target)
        };
        for profile in ROAD_PROFILES {
            for straight in [[(-4, 0), (0, 0)], [(0, -4), (0, 0)]] {
                for (dx, dz) in [(1, 1), (1, -1), (-1, 1), (-1, -1)] {
                    let path = [(0, 0), (dx * 3, dz * 3)];
                    let mut world = make_world();
                    world
                        .build_road_path(&straight, profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let before = stored_roads(&world);
                    let preview = world
                        .preview_road(&path, profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    assert_eq!(
                        preview.status, "green",
                        "{} {straight:?} {path:?}: {:?}",
                        profile.id, preview.reasons
                    );
                    world
                        .build_road_path(&path, profile.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
                    let covered = roads
                        .iter()
                        .flat_map(|road| footprint(catalog().unwrap(), road).unwrap())
                        .collect::<BTreeSet<_>>();
                    for road in &before {
                        assert!(
                            footprint(catalog().unwrap(), road)
                                .unwrap()
                                .iter()
                                .all(|tile| covered.contains(tile)),
                            "the diagonal must preserve every existing road tile"
                        );
                    }
                    assert!(
                        connected(&roads, straight[0], path[1]),
                        "{} {straight:?} {path:?}: {roads:?}",
                        profile.id
                    );
                    world.undo().unwrap();
                    assert_eq!(stored_roads(&world), before);
                }
            }
        }
        let mut world = make_world();
        world
            .build_road_path(&[(0, -4), (0, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let before = stored_roads(&world);
        world
            .build_road_path(&[(-1, 0), (1, 2)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert!(
            before.is_subset(&stored_roads(&world)),
            "an unconnected diagonal must not reshape the straight end"
        );
    }

    #[test]
    fn diagonal_endpoint_transitions_can_change_profile() {
        for (straight, diagonal) in [
            ("street", "regional"),
            ("regional", "street"),
            ("highway", "ramp"),
            ("ramp", "highway"),
        ] {
            let mut world = make_world();
            world
                .build_road_path(&[(0, -4), (0, 0)], straight, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let preview = world
                .preview_road(&[(0, 0), (4, 4)], diagonal, RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(
                preview.status, "green",
                "{straight} to {diagonal}: {:?}",
                preview.reasons
            );
            world
                .build_road_path(&[(0, 0), (4, 4)], diagonal, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let roads = stored_roads(&world);
            let turn = roads
                .iter()
                .find(|road| road.x == 0 && road.z == 0)
                .unwrap();
            assert_eq!(
                roads
                    .iter()
                    .filter(|road| *road != turn)
                    .filter(|road| roads_connected(turn, road).unwrap())
                    .count(),
                2
            );
        }
    }

    #[test]
    fn diagonal_roads_join_straight_roads_at_t_and_x_junctions() {
        let profiles = ROAD_PROFILES
            .iter()
            .filter(|profile| profile.id != "highway")
            .collect::<Vec<_>>();
        for (first_index, first) in profiles.iter().enumerate() {
            for second in profiles.iter().skip(first_index) {
                for straight_profile in BTreeSet::from([first.id, second.id]) {
                    let diagonal_profile = if straight_profile == first.id {
                        second.id
                    } else {
                        first.id
                    };
                    for rotation in 0..4 {
                        let rotate_path = |path: &[(i32, i32)]| {
                            path.iter()
                                .map(|&(x, z)| match rotation {
                                    0 => (x, z),
                                    1 => (z, -x),
                                    2 => (-x, -z),
                                    _ => (-z, x),
                                })
                                .collect::<Vec<_>>()
                        };
                        let straight_path = rotate_path(&[(-3, 0), (3, 0)]);
                        for (shape, path) in [
                            ("diag_t", vec![(-3, -3), (0, 0)]),
                            ("diag_x", vec![(-3, -3), (3, 3)]),
                            ("diag_x", vec![(-3, 3), (3, -3)]),
                        ] {
                            let path = rotate_path(&path);
                            let mut world = make_world();
                            world
                                .build_road_path(
                                    &straight_path,
                                    straight_profile,
                                    RoadHeightMode::Follow,
                                    0.0,
                                )
                                .unwrap();
                            let preview = world
                                .preview_road(&path, diagonal_profile, RoadHeightMode::Follow, 0.0)
                                .unwrap();
                            assert_eq!(
                            preview.status, "green",
                        "{straight_profile} x {diagonal_profile} {shape} rotation {rotation}: {:?}",
                            preview.reasons
                        );
                            let junction = preview
                            .pieces
                            .iter()
                            .find_map(|road| {
                                let piece = definition(catalog().unwrap(), road).ok()?;
                                (piece.shape == shape).then_some(piece)
                            })
                            .unwrap_or_else(|| {
                                panic!(
                                    "{straight_profile} x {diagonal_profile} {shape} rotation {rotation}: {:?}",
                                    preview.pieces
                                )
                            });
                            assert_eq!(
                                junction.mesh_hints["junction"]["straightProfile"],
                                straight_profile
                            );
                            assert_eq!(
                                junction.mesh_hints["junction"]["diagonalProfile"],
                                diagonal_profile
                            );
                            world
                                .build_road_path(
                                    &path,
                                    diagonal_profile,
                                    RoadHeightMode::Follow,
                                    0.0,
                                )
                                .unwrap();
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn diagonals_follow_flat_ground_above_and_below_zero() {
        for ground in [-5, 7] {
            for profile in ROAD_PROFILES {
                for mode in [
                    RoadHeightMode::Follow,
                    RoadHeightMode::Hold,
                    RoadHeightMode::Fixed,
                ] {
                    let mut world = make_world();
                    for (cx, cz) in [(-1, -1), (-1, 0), (0, -1), (0, 0)] {
                        let mut chunk = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
                        chunk.heights.fill(ground);
                        world.put(cx, cz, encode_chunk(&chunk).unwrap()).unwrap();
                    }
                    let before = central_chunks(&mut world);
                    let path = [(-2, -2), (2, 2)];
                    let preview = world
                        .preview_road(&path, profile.id, mode, f64::from(ground))
                        .unwrap();
                    assert_eq!(
                        preview.status, "green",
                        "{ground}, {}, {mode:?}: {:?}",
                        profile.id, preview.reasons
                    );
                    assert!(preview.pieces.iter().any(|road| road.id.ends_with("/diag")));
                    assert!(preview.pieces.iter().all(|road| road.base_height == ground));
                    assert!(preview.terrain_changes.is_empty());
                    world
                        .build_road_path(&path, profile.id, mode, f64::from(ground))
                        .unwrap();
                    assert_eq!(stored_roads(&world), preview.pieces.into_iter().collect());
                    world.undo().unwrap();
                    assert_eq!(central_chunks(&mut world), before);
                }
            }
        }
    }

    #[test]
    fn diagonal_on_generated_map_crosses_negative_chunk_boundary() {
        let bounds = WorldBounds {
            min_x: -64,
            min_z: -64,
            max_x: 63,
            max_z: 63,
        };
        let mut world =
            ChunkWorld::new(bounds, GeneratedSource::new(0, bounds, "plain", 0).unwrap()).unwrap();
        let path = [(-35, 5), (-34, 6), (-33, 7), (-32, 8)];
        let preview = world
            .preview_road(&path, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        assert!(preview.pieces.iter().any(|road| road.id.ends_with("/diag")));
        assert!(preview.pieces.iter().all(|road| road.base_height != 0));
        world
            .build_road_path(&path, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert!(preview
            .pieces
            .iter()
            .all(|road| world.road_pieces_at(road.x, road.z).unwrap().contains(road)));
    }

    #[test]
    fn diagonal_fixed_level_cannot_raise_or_cut_the_ground() {
        for level in [-1.0, 1.0, 2.0] {
            let mut world = make_world();
            let before = central_chunks(&mut world);
            let path = [(-2, -2), (2, 2)];
            let preview = world
                .preview_road(&path, "street", RoadHeightMode::Fixed, level)
                .unwrap();
            assert_eq!(preview.status, "red", "{level}: {:?}", preview.reasons);
            assert!(world
                .build_road_path(&path, "street", RoadHeightMode::Fixed, level)
                .is_err());
            assert_eq!(central_chunks(&mut world), before);
        }
    }

    #[test]
    fn sloped_diagonal_uses_a_buildable_orthogonal_fallback() {
        let mut world = make_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let tile_offset = CHUNK_SIDE + 1;
        chunk.heights[tile_offset * crate::constants::terrain::CORNERS_PER_TILE as usize] = 1;
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();

        let path = [(0, 0), (2, 2)];
        let preview = world
            .preview_road(&path, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert_eq!(preview.reasons[0].code, "diagonal_requires_flat");
        assert!(preview
            .pieces
            .iter()
            .all(|road| !road.id.ends_with("/diag") && !road.id.ends_with("/diag_in")));
        world
            .build_road_path(&path, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(
            stored_roads(&world),
            preview.pieces.iter().cloned().collect()
        );
    }

    #[test]
    fn diagonal_route_can_cross_a_bridge_on_its_straight_section() {
        let mut world = make_world();
        for tile in [(-8, 0), (-7, 0), (-6, 0)] {
            set_tile_terrain(&mut world, tile, 0, true);
        }

        let path = [(-12, 0), (-2, 0), (2, 4), (2, 8)];
        let preview = world
            .preview_road(&path, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        assert!(preview.pieces.iter().any(|road| road.id.contains("/diag")));
        assert!(preview
            .pieces
            .iter()
            .any(|road| road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0));
    }

    #[test]
    fn ramp_diagonals_stay_available_on_bridges() {
        let level = f64::from(crate::constants::terrain::BRIDGE_LEVEL_STEPS);
        let path = [(-8, 0), (-2, 0), (2, 4), (2, 10)];
        let mut world = make_world();
        let preview = world
            .preview_road(&path, "ramp", RoadHeightMode::Fixed, level)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        let diagonals = preview
            .pieces
            .iter()
            .filter(|road| is_diagonal_road(&road.id))
            .collect::<Vec<_>>();
        assert!(!diagonals.is_empty());
        assert!(diagonals.iter().all(|road| {
            road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                && road.base_height == level as i16
        }));
        world
            .build_road_path(&path, "ramp", RoadHeightMode::Fixed, level)
            .unwrap();
        assert_eq!(
            stored_roads(&world),
            preview.pieces.iter().cloned().collect()
        );

        let street = make_world()
            .preview_road(&path, "street", RoadHeightMode::Fixed, level)
            .unwrap();
        assert!(street
            .pieces
            .iter()
            .all(|road| !is_diagonal_road(&road.id) || street.status == "red"));

        let mut world = make_world();
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let tile_offset = CHUNK_SIDE;
        chunk.heights[tile_offset * crate::constants::terrain::CORNERS_PER_TILE as usize] = 1;
        chunk.heights[(tile_offset + 1) * crate::constants::terrain::CORNERS_PER_TILE as usize] = 1;
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let bridged = world
            .preview_road(&path, "ramp", RoadHeightMode::Fixed, level)
            .unwrap();
        assert_ne!(bridged.status, "red", "{:?}", bridged.reasons);
        assert!(bridged.pieces.iter().any(|road| is_diagonal_road(&road.id)));
        let ground = world
            .preview_road(&[(0, 0), (2, 2)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(ground.status, "yellow", "{:?}", ground.reasons);
        assert_eq!(ground.reasons[0].code, "diagonal_requires_flat");
        assert!(ground.pieces.iter().all(|road| !is_diagonal_road(&road.id)));

        // On uneven ground a ramp diagonal between straight sections is raised as a flat bridge.
        let mut world = make_world();
        set_tile_terrain(&mut world, (0, 2), 1, false);
        let raised = world
            .preview_road(&path, "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_ne!(raised.status, "red", "{:?}", raised.reasons);
        let diagonals = raised
            .pieces
            .iter()
            .filter(|road| is_diagonal_road(&road.id))
            .collect::<Vec<_>>();
        assert!(!diagonals.is_empty());
        assert!(diagonals.iter().all(|road| {
            road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0 && road.base_height == 1
        }));
        world
            .build_road_path(&path, "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(
            stored_roads(&world),
            raised.pieces.iter().cloned().collect()
        );
    }

    #[test]
    fn elevated_ramp_rulers_offer_all_diagonal_directions_on_flat_and_uneven_ground() {
        for level in [1, 2] {
            for uneven in [false, true] {
                for (dx, dz) in [(1, 1), (1, -1), (-1, -1), (-1, 1)] {
                    let mut world = make_world();
                    let start = (8, 8);
                    if uneven {
                        set_tile_terrain(&mut world, (start.0 + dx, start.1 + dz), 1, false);
                    }
                    let options = RoadLevelOptions {
                        start_level: level,
                        end_level: level,
                        constant_height: false,
                        join: true,
                    };
                    let end = (start.0 + dx * 3, start.1 + dz * 3);
                    let rulers = world.road_rulers(start, "ramp", options).unwrap();
                    assert!(rulers.start_ok, "{:?}", rulers.reason);
                    let ruler = rulers
                        .directions
                        .iter()
                        .find(|direction| direction.dx == dx && direction.dz == dz)
                        .unwrap();
                    assert!(
                        ruler
                            .tiles
                            .iter()
                            .any(|tile| tile.tile == end && tile.class != "blocked"),
                        "level={level}, uneven={uneven}, direction=({dx},{dz}): {ruler:?}"
                    );
                    let preview = world
                        .preview_road_levels(&[start, end], "ramp", options)
                        .unwrap();
                    assert_ne!(
                        preview.status, "red",
                        "level={level}, uneven={uneven}, direction=({dx},{dz}): {:?}",
                        preview.reasons
                    );
                    assert!(
                        preview.pieces.iter().any(|road| {
                            is_diagonal_road(&road.id)
                                && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                        }),
                        "level={level}, uneven={uneven}, direction=({dx},{dz})"
                    );
                    world
                        .build_road_path_levels(&[start, end], "ramp", options)
                        .unwrap();
                    assert_eq!(
                        stored_roads(&world),
                        preview.pieces.iter().cloned().collect(),
                        "level={level}, uneven={uneven}, direction=({dx},{dz})"
                    );
                }
            }
        }
    }

    #[test]
    fn elevated_ramp_rulers_starting_at_a_highway_merge_taper_keep_diagonals() {
        let mut world = make_world();
        world
            .build_road_path(&[(-6, 0), (6, 0)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(-4, -1), (0, -1)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();

        let start = (0, -1);
        for level in [1, 2] {
            let options = RoadLevelOptions {
                start_level: level,
                end_level: level,
                constant_height: false,
                join: true,
            };
            let rulers = world.road_rulers(start, "ramp", options).unwrap();
            assert!(rulers.start_ok, "{:?}", rulers.reason);
            for (dx, dz) in [(1, 1), (1, -1), (-1, -1), (-1, 1)] {
                let end = (start.0 + dx * 2, start.1 + dz * 2);
                let ruler = rulers
                    .directions
                    .iter()
                    .find(|direction| direction.dx == dx && direction.dz == dz)
                    .unwrap();
                assert!(ruler
                    .tiles
                    .iter()
                    .any(|tile| tile.tile == end && tile.class != "blocked"));
                let preview = world
                    .preview_road_levels(&[start, end], "ramp", options)
                    .unwrap();
                assert_ne!(
                    preview.status, "red",
                    "level={level}, direction=({dx},{dz}): {:?}",
                    preview.reasons
                );
                assert!(
                    preview.pieces.iter().any(|road| {
                        is_diagonal_road(&road.id)
                            && road.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0
                    }),
                    "level={level}, direction=({dx},{dz})"
                );
            }
        }
    }

    #[test]
    fn parallel_diagonal_halves_share_a_tile_without_sharing_triangles() {
        let mut world = make_world();
        let first = PlacedRoad {
            id: "core:street/diag".into(),
            x: 0,
            z: 0,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        };
        let second = PlacedRoad {
            rot_mirror: 2,
            ..first.clone()
        };
        let roads = [first, second];
        world.place_road_pieces(&roads).unwrap();
        for side in [RoadTriangle::North, RoadTriangle::West] {
            assert_eq!(
                world.road_pieces_at_triangle(0, 0, side).unwrap(),
                [roads[0].clone()]
            );
        }
        for side in [RoadTriangle::East, RoadTriangle::South] {
            assert_eq!(
                world.road_pieces_at_triangle(0, 0, side).unwrap(),
                [roads[1].clone()]
            );
        }
    }

    #[test]
    fn matching_profiles_form_t_and_x_and_highway_crossings_warn() {
        let mut world = make_world();
        world
            .build_road_path(&[(-3, 0), (3, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let t = world
            .preview_road(&[(0, 0), (0, 3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(t.status, "green", "{:?}", t.reasons);
        assert!(t.pieces.iter().any(|road| road.id == "core:street/t"));
        world
            .build_road_path(&[(0, 0), (0, 3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let x = world
            .preview_road(&[(0, -3), (0, 3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(x.status, "green", "{:?}", x.reasons);
        assert!(x.pieces.iter().any(|road| road.id == "core:street/x"));

        let mut world = make_world();
        world
            .build_road_path(&[(0, -3), (0, 3)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let crossing = world
            .preview_road(&[(-3, 0), (3, 0)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(crossing.status, "yellow");
        assert_eq!(crossing.reasons[0].code, "highway_at_grade");
    }

    #[test]
    fn junctions_on_inclined_bridge_tiles_fail_without_edits() {
        let ramp = RoadLevelOptions {
            start_level: 0,
            end_level: 2,
            constant_height: false,
            join: true,
        };
        for profile in ["street", "ramp", "transit"] {
            let mut world = make_world();
            world
                .build_road_path_levels(&[(0, 0), (0, 5)], profile, ramp)
                .unwrap();
            let original = stored_roads(&world);
            for z in 1..5 {
                let slope = world.road_pieces_at(0, z).unwrap().remove(0);
                assert_eq!(
                    definition(catalog().unwrap(), &slope).unwrap().shape,
                    "slope"
                );
                assert_ne!(slope.flags & crate::constants::roads::BRIDGE_FLAG as u8, 0);
                let low = i32::from(slope.base_height);
                for level in 0..=2 {
                    let options = RoadLevelOptions {
                        start_level: level,
                        end_level: level,
                        constant_height: true,
                        join: true,
                    };
                    let height = level * crate::constants::terrain::BRIDGE_LEVEL_STEPS;
                    let meets_deck = (low..=low + 1).contains(&height);
                    // T-branch ending on the inclined tile, then a full X crossing.
                    for path in [vec![(3, z), (0, z)], vec![(-3, z), (3, z)]] {
                        let label = format!("{profile} z={z} level={level} {path:?}");
                        let chunks = world.modified_chunks();
                        let preview = world.preview_road_levels(&path, profile, options).unwrap();
                        let result = world.build_road_path_levels(&path, profile, options);
                        if meets_deck {
                            assert_eq!(preview.status, "red", "{label}");
                            assert_eq!(preview.reasons[0].code, "footprint_occupied", "{label}");
                            assert!(result.is_err(), "{label}");
                            assert_eq!(world.modified_chunks(), chunks, "{label}");
                        }
                        if result.is_ok() {
                            // Crossing over or under the incline is a separate layer, never a junction.
                            let at_tile = world.road_pieces_at(0, z).unwrap();
                            assert!(at_tile.contains(&slope), "{label}");
                            assert!(
                                at_tile.iter().all(|road| !matches!(
                                    definition(catalog().unwrap(), road).unwrap().shape.as_str(),
                                    "t" | "x" | "side_join"
                                )),
                                "{label}: {at_tile:?}"
                            );
                            world.undo().unwrap();
                        }
                        assert_eq!(stored_roads(&world), original, "{label}");
                    }
                }
            }
        }
    }

    #[test]
    fn bridge_junctions_match_ground_junctions_and_preserve_terrain() {
        for profile in ROAD_PROFILES {
            for shape in ["t", "x"] {
                let mut world = make_world();
                let options = RoadLevelOptions {
                    start_level: 1,
                    end_level: 1,
                    constant_height: true,
                    join: true,
                };
                world
                    .build_road_path_levels(&[(-3, 0), (3, 0)], profile.id, options)
                    .unwrap();
                let path = if shape == "t" {
                    vec![(0, 0), (0, 3)]
                } else {
                    vec![(0, -3), (0, 3)]
                };
                let before = central_chunks(&mut world)
                    .iter()
                    .map(|bytes| decode_chunk(bytes).unwrap().heights)
                    .collect::<Vec<_>>();
                let preview = world
                    .preview_road_levels(&path, profile.id, options)
                    .unwrap();
                assert_ne!(
                    preview.status, "red",
                    "{} {shape}: {:?}",
                    profile.id, preview.reasons
                );
                world
                    .build_road_path_levels(&path, profile.id, options)
                    .unwrap();
                let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
                assert_eq!(
                    definition(catalog().unwrap(), &junction).unwrap().shape,
                    shape
                );
                assert_ne!(
                    junction.flags & crate::constants::roads::BRIDGE_FLAG as u8,
                    0
                );
                let after = central_chunks(&mut world)
                    .iter()
                    .map(|bytes| decode_chunk(bytes).unwrap().heights)
                    .collect::<Vec<_>>();
                assert_eq!(before, after);
            }
        }
    }

    #[test]
    fn different_profile_branch_extends_a_corner_with_transition_after_junction() {
        for level in [0, 1] {
            for rotation in 0..4 {
                for reverse in [false, true] {
                    let rotate = |(x, z): (i32, i32)| match rotation {
                        0 => (x, z),
                        1 => (z, -x),
                        2 => (-x, -z),
                        _ => (-z, x),
                    };
                    let mut world = make_world();
                    let options = RoadLevelOptions {
                        start_level: level,
                        end_level: level,
                        constant_height: true,
                        join: true,
                    };
                    world
                        .build_road_path_levels(
                            &[rotate((-3, 0)), rotate((0, 0)), rotate((0, 3))],
                            "transit",
                            options,
                        )
                        .unwrap();
                    let before = stored_roads(&world);
                    let mut path = vec![rotate((0, 0)), rotate((3, 0))];
                    if reverse {
                        path.reverse();
                    }
                    let preview = world.preview_road_levels(&path, "ramp", options).unwrap();
                    assert_ne!(
                        preview.status, "red",
                        "{level} {rotation} {reverse}: {:?}",
                        preview.reasons
                    );
                    world
                        .build_road_path_levels(&path, "ramp", options)
                        .unwrap();
                    let at = |world: &mut ChunkWorld<FlatSource>, tile| {
                        let tile = rotate(tile);
                        world.road_pieces_at(tile.0, tile.1).unwrap().remove(0)
                    };
                    let junction = at(&mut world, (0, 0));
                    assert_eq!(junction.id, "core:transit/t");
                    let transition = at(&mut world, (1, 0));
                    assert_eq!(
                        definition(catalog().unwrap(), &transition).unwrap().shape,
                        "end_join"
                    );
                    for neighbor in [(-1, 0), (0, 1)] {
                        assert!(roads_connected(&junction, &at(&mut world, neighbor)).unwrap());
                    }
                    assert!(roads_connected(&junction, &transition).unwrap());
                    assert!(roads_connected(&transition, &at(&mut world, (2, 0))).unwrap());
                    let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
                    let graph = super::super::road_graph::build_lane_graph(&roads).unwrap();
                    let (from, to) = if reverse {
                        (at(&mut world, (2, 0)), at(&mut world, (-2, 0)))
                    } else {
                        (at(&mut world, (-2, 0)), at(&mut world, (2, 0)))
                    };
                    let from = super::super::road_graph::lane_id_prefix(&from);
                    let to = super::super::road_graph::lane_id_prefix(&to);
                    let mut reached = graph
                        .lanes
                        .iter()
                        .filter(|lane| lane.id.starts_with(&from))
                        .map(|lane| lane.id.as_str())
                        .collect::<BTreeSet<_>>();
                    for _ in 0..graph.lanes.len() {
                        for connection in &graph.connections {
                            if reached.contains(connection.from_lane.as_str()) {
                                reached.insert(connection.to_lane.as_str());
                            }
                        }
                    }
                    assert!(
                        reached.iter().any(|id| id.starts_with(&to)),
                        "{level} {rotation} {reverse}"
                    );
                    if level != 0 {
                        let parts =
                            serde_json::to_value(world.bridge_render_parts(0, 0).unwrap()).unwrap();
                        assert!(!parts["abutments"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|part| { part["x"] == junction.x && part["z"] == junction.z }));
                    }
                    let built = stored_roads(&world);
                    world.undo().unwrap();
                    assert_eq!(stored_roads(&world), before);
                    world.redo().unwrap();
                    assert_eq!(stored_roads(&world), built);
                }
            }
        }
    }

    #[test]
    fn short_different_profile_corner_branch_keeps_transition_on_next_tile() {
        let mut world = make_world();
        world
            .build_road_path(
                &[(-3, 0), (0, 0), (0, 3)],
                "transit",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        world
            .build_road_path(&[(0, 0), (1, 0)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
        let transition = world.road_pieces_at(1, 0).unwrap().remove(0);
        assert_eq!(junction.id, "core:transit/t");
        assert_eq!(
            definition(catalog().unwrap(), &transition).unwrap().shape,
            "end_join"
        );
        assert!(roads_connected(&junction, &transition).unwrap());
        world
            .build_road_path(&[(0, 0), (0, -3)], "ramp", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(world.road_pieces_at(0, 0).unwrap()[0].id, "core:transit/x");
    }

    #[test]
    fn bridge_junction_over_water_does_not_require_flat_ground() {
        let mut world = make_world();
        set_tile_terrain(&mut world, (0, 0), -1, true);
        let mut chunk = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        chunk.heights[0] = -2;
        world.put(0, 0, encode_chunk(&chunk).unwrap()).unwrap();
        let ground = chunk.heights;
        let options = RoadLevelOptions {
            start_level: 1,
            end_level: 1,
            constant_height: true,
            join: true,
        };
        world
            .build_road_path_levels(&[(-3, 0), (3, 0)], "transit", options)
            .unwrap();
        world
            .build_road_path_levels(&[(0, -3), (0, 3)], "ramp", options)
            .unwrap();
        let junction = world.road_pieces_at(0, 0).unwrap().remove(0);
        assert_eq!(
            definition(catalog().unwrap(), &junction).unwrap().shape,
            "x"
        );
        assert_ne!(
            junction.flags & crate::constants::roads::BRIDGE_FLAG as u8,
            0
        );
        assert_eq!(
            decode_chunk(world.get(0, 0).unwrap()).unwrap().heights,
            ground
        );
    }

    #[test]
    fn different_profiles_form_intersections_and_end_joins() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, 0), (0, 2)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let crossing = world
            .preview_road(&[(-2, 1), (2, 1)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(crossing.status, "green", "{:?}", crossing.reasons);
        assert!(
            crossing
                .pieces
                .iter()
                .any(|road| road.id.starts_with("core:regional/x_street_")),
            "{:?}",
            crossing.pieces
        );

        let adjacent = world
            .preview_road(&[(0, 2), (0, 4)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(adjacent.status, "green", "{:?}", adjacent.reasons);
        assert!(adjacent
            .pieces
            .iter()
            .any(|road| road.id.starts_with("core:regional/end_join_street_")));
    }

    #[test]
    fn auxiliary_ramp_paths_merge_on_parallel_tiles() {
        for length in [1, 2, 5, 10] {
            for diagonal in [false, true] {
                for entry in [false, true] {
                    for rotation in 0..4 {
                        let mut world = make_world();
                        let rotate = |(x, z): (i32, i32)| match rotation {
                            0 => (x, z),
                            1 => (z, -x),
                            2 => (-x, -z),
                            _ => (-z, x),
                        };
                        world
                            .build_road_path(
                                &[rotate((0, -3)), rotate((0, length + 5))],
                                "highway",
                                RoadHeightMode::Follow,
                                0.0,
                            )
                            .unwrap();
                        let path = if entry && diagonal {
                            let extra = i32::from(rotation % 2 == 1);
                            vec![(4, -3), (1, 0), (1, length + extra)]
                        } else if entry {
                            vec![(4, -1), (1, -1), (1, length)]
                        } else if diagonal {
                            vec![(1, 0), (1, length), (4, length + 3)]
                        } else {
                            vec![(1, 0), (1, length + 1), (4, length + 1)]
                        };
                        let path = path.into_iter().map(rotate).collect::<Vec<_>>();
                        world
                            .build_road_path(&path, "ramp", RoadHeightMode::Follow, 0.0)
                            .unwrap();
                        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
                        let merges = compute_road_merges(&roads).unwrap();
                        assert_eq!(
                            merges.auxiliary_lanes.len(),
                            1,
                            "{length} {diagonal} {entry}"
                        );
                        let group = &merges.auxiliary_lanes[0];
                        let unrotate = |(x, z): (i32, i32)| match rotation {
                            0 => (x, z),
                            1 => (-z, x),
                            2 => (-x, -z),
                            _ => (z, -x),
                        };
                        let beside = roads
                            .iter()
                            .filter(|road| {
                                matches!(
                                    road.id.as_str(),
                                    "core:ramp/straight" | "core:ramp/dead_end"
                                ) && unrotate((road.x, road.z)).0 == 1
                            })
                            .collect::<BTreeSet<_>>();
                        assert!(
                            beside.iter().any(|road| road.id == "core:ramp/dead_end"),
                            "{length} {diagonal} {entry} {roads:?}"
                        );
                        assert_eq!(
                            group.ramp_pieces.iter().collect::<BTreeSet<_>>(),
                            beside,
                            "merge must include the dead end: {length} {diagonal} {entry} {roads:?}"
                        );
                        assert_eq!(
                            group.length_tiles,
                            beside.len(),
                            "{length} {diagonal} {entry} {roads:?}"
                        );
                        for &index in &group.seam_indices {
                            let seam = &merges.seams[index];
                            assert_eq!(
                                seam.gore,
                                if entry { seam.aux_start } else { seam.aux_end },
                                "{length} {diagonal} {entry} {seam:?}"
                            );
                        }
                        let graph = super::super::road_graph::build_lane_graph(&roads).unwrap();
                        let taper_roads = group
                            .seam_indices
                            .iter()
                            .map(|&index| &merges.seams[index])
                            .filter(|seam| (seam.aux_start || seam.aux_end) && !seam.gore)
                            .map(|seam| &seam.second)
                            .collect::<BTreeSet<_>>();
                        assert!(
                            !taper_roads.is_empty()
                                && taper_roads
                                    .iter()
                                    .all(|road| road.id == "core:ramp/dead_end"),
                            "taper must sit on the dead end: {length} {diagonal} {entry} {taper_roads:?}"
                        );
                        let mut lane_changes = 0;
                        for ramp in &group.ramp_pieces {
                            let prefix = super::super::road_graph::lane_id_prefix(ramp);
                            let taper = taper_roads.contains(ramp);
                            assert_eq!(
                                graph.lanes.iter().any(|lane| lane.id.starts_with(&prefix)),
                                !taper,
                                "taper lane endpoint: {length} {diagonal} {entry} {ramp:?}"
                            );
                            if taper {
                                assert!(
                                    !graph.connections.iter().any(|connection| {
                                        connection.kind
                                            == super::super::road_graph::GraphConnectionKind::LaneChange
                                            && (connection.from_lane.starts_with(&prefix)
                                                || connection.to_lane.starts_with(&prefix))
                                    }),
                                    "taper tile must not have a ramp lane change: {length} {diagonal} {entry} {ramp:?}"
                                );
                                continue;
                            }
                            lane_changes += 1;
                            assert!(
                                graph.connections.iter().any(|connection| {
                                    connection.kind
                                        == super::super::road_graph::GraphConnectionKind::LaneChange
                                        && if entry {
                                            connection.from_lane.starts_with(&prefix)
                                        } else {
                                            connection.to_lane.starts_with(&prefix)
                                        }
                                }),
                                "{length} {diagonal} {entry} {ramp:?}"
                            );
                            assert!(
                                !graph.connections.iter().any(|connection| {
                                    connection.kind
                                        == super::super::road_graph::GraphConnectionKind::LaneChange
                                        && if entry {
                                            connection.to_lane.starts_with(&prefix)
                                        } else {
                                            connection.from_lane.starts_with(&prefix)
                                        }
                                }),
                                "wrong lane-change direction: {length} {diagonal} {entry} {ramp:?}"
                            );
                        }
                        assert_eq!(
                            lane_changes,
                            group.length_tiles - 1,
                            "lane changes must stop at taper start: {length} {diagonal} {entry}"
                        );
                        let branch = roads
                            .iter()
                            .find(|road| {
                                road.id
                                    == if diagonal {
                                        "core:ramp/diag_in"
                                    } else {
                                        "core:ramp/turn_90"
                                    }
                            })
                            .unwrap();
                        let highway = group
                            .seam_indices
                            .iter()
                            .map(|&index| &merges.seams[index])
                            .find(|seam| if entry { seam.aux_end } else { seam.aux_start })
                            .unwrap();
                        let branch_prefix = super::super::road_graph::lane_id_prefix(branch);
                        let highway_prefix =
                            super::super::road_graph::lane_id_prefix(&highway.first);
                        let (from, to) = if entry {
                            (&branch_prefix, &highway_prefix)
                        } else {
                            (&highway_prefix, &branch_prefix)
                        };
                        let mut reached = graph
                            .lanes
                            .iter()
                            .filter(|lane| lane.id.starts_with(from))
                            .map(|lane| lane.id.as_str())
                            .collect::<BTreeSet<_>>();
                        for _ in 0..graph.lanes.len() {
                            for connection in &graph.connections {
                                if reached.contains(connection.from_lane.as_str()) {
                                    reached.insert(connection.to_lane.as_str());
                                }
                            }
                        }
                        assert!(
                            reached.iter().any(|id| id.starts_with(to)),
                            "unreachable branch: {length} {diagonal} {entry} {rotation}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn built_highway_ramp_transition_connects_both_highway_lanes() {
        for (direction, reverse, highway_first) in [(0, 1), (1, 0), (0, -1), (-1, 0)]
            .into_iter()
            .flat_map(|direction| {
                [(false, false), (false, true), (true, false), (true, true)]
                    .into_iter()
                    .map(move |(reverse, highway_first)| (direction, reverse, highway_first))
            })
        {
            let mut world = make_world();
            let origin = (CHUNK_SIDE as i32, CHUNK_SIDE as i32);
            let tile = |distance| {
                (
                    origin.0 + direction.0 * distance,
                    origin.1 + direction.1 * distance,
                )
            };
            let ramp_path = if reverse {
                [tile(0), tile(-3)]
            } else {
                [tile(-3), tile(0)]
            };
            let highway_path = if reverse {
                [tile(2), tile(0)]
            } else {
                [tile(0), tile(2)]
            };
            let paths = if highway_first {
                [(&highway_path, "highway"), (&ramp_path, "ramp")]
            } else {
                [(&ramp_path, "ramp"), (&highway_path, "highway")]
            };
            world
                .build_road_path(paths[0].0, paths[0].1, RoadHeightMode::Follow, 0.0)
                .unwrap();
            let before = stored_roads(&world);
            world
                .build_road_path(paths[1].0, paths[1].1, RoadHeightMode::Follow, 0.0)
                .unwrap_or_else(|error| {
                    panic!(
                        "direction {direction:?}, reverse {reverse}, \
                         highway_first {highway_first}: {error}"
                    )
                });
            let after = stored_roads(&world);
            world.undo().unwrap();
            assert_eq!(stored_roads(&world), before);
            world.redo().unwrap();
            assert_eq!(stored_roads(&world), after);
            let roads = after.into_iter().collect::<Vec<_>>();
            let graph = super::super::road_graph::build_lane_graph(&roads).unwrap();
            let ramp_coordinate = tile(-2);
            let highway_coordinate = tile(2);
            let ramp_position = format!("@{},{},", ramp_coordinate.0, ramp_coordinate.1);
            let highway_position = format!("@{},{},", highway_coordinate.0, highway_coordinate.1);
            let ramps = graph
                .lanes
                .iter()
                .filter(|lane| {
                    lane.road_id == "core:ramp/straight" && lane.id.contains(&ramp_position)
                })
                .collect::<Vec<_>>();
            let highway = graph
                .lanes
                .iter()
                .filter(|lane| {
                    lane.road_id == "core:highway/straight" && lane.id.contains(&highway_position)
                })
                .collect::<Vec<_>>();
            assert_eq!(ramps.len(), 1, "{roads:?}");
            assert_eq!(highway.len(), 2, "{roads:?}");
            for lane in highway {
                let (from, to) = if reverse {
                    (&lane.id, &ramps[0].id)
                } else {
                    (&ramps[0].id, &lane.id)
                };
                let mut reached = BTreeSet::from([from.as_str()]);
                for _ in 0..graph.lanes.len() {
                    for connection in &graph.connections {
                        if connection.kind
                            == super::super::road_graph::GraphConnectionKind::Continue
                            && reached.contains(connection.from_lane.as_str())
                        {
                            reached.insert(connection.to_lane.as_str());
                        }
                    }
                }
                assert!(reached.contains(to.as_str()), "{roads:?}");
            }
        }
    }

    #[test]
    fn every_profile_pair_builds_t_and_x_junctions_with_priority() {
        let profiles = ROAD_PROFILES.iter().collect::<Vec<_>>();
        for (first_index, first) in profiles.iter().enumerate() {
            for second in profiles.iter().skip(first_index + 1) {
                let equal_priority = first.priority_class == second.priority_class;
                let main_profile = if first.priority_class > second.priority_class
                    || (equal_priority && first.id < second.id)
                {
                    first.id
                } else {
                    second.id
                };
                let minor_profile = if main_profile == first.id {
                    second.id
                } else {
                    first.id
                };
                for (shape, path) in [("t", vec![(-2, 0), (0, 0)]), ("x", vec![(-2, 0), (2, 0)])] {
                    for level in [0, 1] {
                        let mut world = make_world();
                        let options = RoadLevelOptions {
                            start_level: level,
                            end_level: level,
                            constant_height: true,
                            join: true,
                        };
                        world
                            .build_road_path_levels(&[(0, -2), (0, 2)], first.id, options)
                            .unwrap();
                        let preview = world
                            .preview_road_levels(&path, second.id, options)
                            .unwrap();
                        assert_eq!(
                            preview.status,
                            if first.id == "highway" || second.id == "highway" {
                                "yellow"
                            } else {
                                "green"
                            },
                            "{} x {} {shape}: {:?}",
                            first.id,
                            second.id,
                            preview.reasons
                        );
                        let intersection = preview
                            .pieces
                            .iter()
                            .find(|road| {
                                definition(catalog().unwrap(), road).is_ok_and(|piece| {
                                    if shape == "t" {
                                        matches!(piece.shape.as_str(), "t" | "side_join")
                                    } else {
                                        piece.shape == shape
                                    }
                                }) && definition(catalog().unwrap(), road)
                                    .is_ok_and(|piece| piece.mesh_hints.get("junction").is_some())
                            })
                            .unwrap_or_else(|| {
                                panic!("{} x {} {shape}: {:?}", first.id, second.id, preview.pieces)
                            });
                        let piece = definition(catalog().unwrap(), intersection).unwrap();
                        let junction = piece.mesh_hints.get("junction").unwrap();
                        assert_eq!(junction["mainProfile"], main_profile);
                        assert_eq!(junction["minorProfile"], minor_profile);
                        assert_eq!(junction["equalPriority"], equal_priority);
                        world
                            .build_road_path_levels(&path, second.id, options)
                            .unwrap();
                    }
                }
            }
        }
    }

    #[test]
    fn two_way_side_joins_keep_lane_directions_on_either_highway_flow() {
        let same = |a: &super::road_graph::GraphPoint, b: &super::road_graph::GraphPoint| {
            (a.x - b.x).abs() < 1e-6 && (a.y - b.y).abs() < 1e-6 && (a.z - b.z).abs() < 1e-6
        };
        for highway in [[(0, -3), (0, 3)], [(0, 3), (0, -3)]] {
            for profile in ["transit", "street", "dirt"] {
                for start_x in [-3, 3] {
                    let mut world = make_world();
                    world
                        .build_road_path(&highway, "highway", RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    world
                        .build_road_path(
                            &[(start_x, 0), (0, 0)],
                            profile,
                            RoadHeightMode::Follow,
                            0.0,
                        )
                        .unwrap();
                    let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
                    let graph = super::super::road_graph::build_lane_graph(&roads).unwrap();
                    let joins = graph
                        .lanes
                        .iter()
                        .filter(|lane| lane.road_id.contains("/side_join_"))
                        .collect::<Vec<_>>();
                    assert!(!joins.is_empty(), "{highway:?} {profile} {start_x}");
                    // A reversed two-way junction leaves lanes that nothing feeds or
                    // that lead nowhere.
                    for lane in joins {
                        let start = lane.points.first().unwrap();
                        let end = lane.points.last().unwrap();
                        assert!(
                            graph
                                .lanes
                                .iter()
                                .any(|other| same(other.points.last().unwrap(), start)),
                            "{highway:?} {profile} {start_x}: {} is unreachable",
                            lane.id
                        );
                        assert!(
                            graph
                                .lanes
                                .iter()
                                .any(|other| same(other.points.first().unwrap(), end)),
                            "{highway:?} {profile} {start_x}: {} is a dead end",
                            lane.id
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn highway_side_joins_and_at_grade_crossings_are_allowed_with_warning() {
        for start_x in [-2, 2] {
            let mut world = make_world();
            world
                .build_road_path(&[(0, -2), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let preview = world
                .preview_road(
                    &[(start_x, 0), (0, 0)],
                    "street",
                    RoadHeightMode::Follow,
                    0.0,
                )
                .unwrap();
            assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
            assert!(preview
                .reasons
                .iter()
                .any(|reason| reason.code == "highway_at_grade"));
            assert!(preview.pieces.iter().any(|road| {
                definition(catalog().unwrap(), road).is_ok_and(|piece| piece.shape == "side_join")
            }));
        }

        let mut diagonal_join_world = make_world();
        diagonal_join_world
            .build_road_path(&[(-3, 0), (3, 0)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let diagonal_join = diagonal_join_world
            .preview_road(&[(-3, -3), (0, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(
            diagonal_join.status, "yellow",
            "{:?}",
            diagonal_join.reasons
        );
        assert!(diagonal_join.pieces.iter().any(|road| {
            definition(catalog().unwrap(), road).is_ok_and(|piece| {
                matches!(piece.shape.as_str(), "side_join" | "diag_x")
                    && piece.mesh_hints["junction"]["diagonalProfile"] == "street"
            })
        }));

        let mut diagonal_crossing_world = make_world();
        diagonal_crossing_world
            .build_road_path(&[(-3, 0), (3, 0)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let diagonal_crossing = diagonal_crossing_world
            .preview_road(&[(-3, -3), (3, 3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(
            diagonal_crossing.status, "yellow",
            "{:?}",
            diagonal_crossing
        );
        assert!(diagonal_crossing
            .reasons
            .iter()
            .any(|reason| reason.code == "highway_at_grade"));

        let mut world = make_world();
        world
            .build_road_path(&[(0, -2), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let crossing = world
            .preview_road(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(crossing.status, "yellow", "{:?}", crossing);
        assert!(crossing
            .reasons
            .iter()
            .any(|reason| reason.code == "highway_at_grade"));
    }

    #[test]
    fn highway_joins_never_reach_the_opposite_carriageway_and_keep_the_barrier() {
        let build_pair = || {
            let mut world = make_world();
            world
                .build_road_path(&[(0, -3), (0, 3)], "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            world
                .build_road_path(&[(1, 3), (1, -3)], "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            world
        };
        for (path, near) in [([(3, 0), (0, 0)], (1, 0)), ([(-3, 0), (1, 0)], (0, 0))] {
            let mut world = build_pair();
            let preview = world
                .preview_road(&path, "street", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "red", "{path:?}");
            assert_eq!(preview.reasons[0].code, "highway_opposite_join");

            let outer = [path[0], near];
            world
                .build_road_path(&outer, "street", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
            let join = roads.iter().find(|road| (road.x, road.z) == near).unwrap();
            assert_eq!(
                definition(catalog().unwrap(), join).unwrap().shape,
                "side_join",
                "{path:?}"
            );
            let merges = compute_road_merges(&roads).unwrap();
            assert!(
                merges.seams.iter().any(|seam| {
                    seam.seam_type == super::super::road_merge::RoadSeamType::MedianBarrier
                        && ((seam.first.x, seam.first.z) == near
                            || (seam.second.x, seam.second.z) == near)
                }),
                "{path:?}"
            );
        }
    }

    #[test]
    fn neighboring_intersections_across_parallel_one_way_roads_form_one_cluster() {
        for road_count in [2, 3] {
            let intersections = (0..road_count)
                .map(|x| PlacedRoad {
                    id: "core:regional/x_street_oneway_00".into(),
                    x,
                    z: 0,
                    rot_mirror: 1,
                    base_height: 0,
                    flags: 0,
                    regional_id: 0,
                    overrides_index: 65535,
                })
                .collect::<Vec<_>>();
            let clusters = compute_intersection_clusters(&intersections).unwrap();
            assert_eq!(clusters.len(), 1, "{:?}", clusters);
            assert_eq!(clusters[0].members.len(), road_count as usize);
        }
    }

    #[test]
    fn diagonal_intersections_join_clusters_by_their_full_footprints() {
        let piece = catalog()
            .unwrap()
            .variants
            .values()
            .flatten()
            .find(|piece| {
                piece.shape == "diag_x"
                    && piece
                        .mesh_hints
                        .get("junction")
                        .and_then(|junction| junction.get("straightProfile"))
                        .and_then(serde_json::Value::as_str)
                        == Some("street_oneway")
            })
            .unwrap();
        let intersections = [0, 2].map(|x| PlacedRoad {
            id: piece.id.clone(),
            x,
            z: 0,
            rot_mirror: 0,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        });
        let clusters = compute_intersection_clusters(&intersections).unwrap();
        assert_eq!(clusters.len(), 1, "{clusters:?}");
        assert_eq!(clusters[0].members.len(), 2);
    }

    #[test]
    fn repainting_an_existing_tile_replaces_its_road_type() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let preview = world
            .preview_road(&[(0, 0)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        world
            .build_road_path(&[(0, 0)], "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let roads = stored_roads(&world);
        assert_eq!(roads.len(), 1);
        assert_eq!(roads.iter().next().unwrap().id, "core:regional/dead_end");
    }

    #[test]
    fn repainting_an_existing_path_replaces_its_road_type_and_is_undoable() {
        let mut world = make_world();
        let path = [(0, 0), (0, 3)];
        world
            .build_road_path(&path, "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let before = stored_roads(&world);
        let preview = world
            .preview_road(&path, "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        world
            .build_road_path(&path, "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let after = stored_roads(&world);
        assert_eq!(after.len(), 4);
        assert!(after
            .iter()
            .all(|road| road.id.starts_with("core:regional/")));
        world.undo().unwrap();
        assert_eq!(stored_roads(&world), before);
        world.redo().unwrap();
        assert_eq!(stored_roads(&world), after);
    }

    #[test]
    fn repainting_paths_between_road_profiles() {
        let rank = |id: &str| road_profile(id).unwrap().priority_class;
        for path in [[(0, 0), (0, 3)], [(0, 0), (3, 3)]] {
            for from in ROAD_PROFILES {
                for to in ROAD_PROFILES {
                    if from.id == to.id {
                        continue;
                    }
                    let mut world = make_world();
                    world
                        .build_road_path(&path, from.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let preview = world
                        .preview_road(&path, to.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    assert_eq!(
                        preview.status, "green",
                        "{path:?}: {} to {}: {:?}",
                        from.id, to.id, preview.reasons
                    );
                    world
                        .build_road_path(&path, to.id, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    let kept = if rank(to.id) >= rank(from.id) {
                        to.id
                    } else {
                        from.id
                    };
                    assert!(
                        stored_roads(&world)
                            .iter()
                            .all(|road| road.id.starts_with(&format!("core:{kept}/"))),
                        "{path:?}: {} to {}: {:?}",
                        from.id,
                        to.id,
                        stored_roads(&world)
                    );
                }
            }
        }
    }

    #[test]
    fn repainting_a_middle_section_connects_to_the_existing_road() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -3), (0, 3)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let path = [(0, -1), (0, 1)];
        world
            .build_road_path(&path, "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let roads = stored_roads(&world);
        assert_eq!(
            roads
                .iter()
                .filter(|road| road.id.contains("/end_join_"))
                .count(),
            2,
            "{roads:?}"
        );
        let graph =
            super::super::road_graph::build_lane_graph(&roads.iter().cloned().collect::<Vec<_>>())
                .unwrap();
        for (start, end) in [("@0,-2,", "@0,2,"), ("@0,2,", "@0,-2,")] {
            let mut reached = graph
                .lanes
                .iter()
                .filter(|lane| lane.road_id == "core:street/straight" && lane.id.contains(start))
                .map(|lane| lane.id.as_str())
                .collect::<BTreeSet<_>>();
            assert!(!reached.is_empty());
            for _ in 0..graph.lanes.len() {
                for connection in &graph.connections {
                    if connection.kind == super::super::road_graph::GraphConnectionKind::Continue
                        && reached.contains(connection.from_lane.as_str())
                    {
                        reached.insert(connection.to_lane.as_str());
                    }
                }
            }
            assert!(
                graph.lanes.iter().any(|lane| {
                    lane.road_id == "core:street/straight"
                        && lane.id.contains(end)
                        && reached.contains(lane.id.as_str())
                }),
                "{roads:?}"
            );
        }
    }

    #[test]
    fn repainting_a_path_allows_crossing_an_existing_highway() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -2), (0, 2)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(-3, 0), (-2, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let before = stored_roads(&world);
        let path = [(-3, 0), (1, 0)];
        let preview = world
            .preview_road(&path, "regional", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow");
        assert!(preview
            .reasons
            .iter()
            .any(|reason| reason.code == "highway_at_grade"));
        assert!(world
            .build_road_path(&path, "regional", RoadHeightMode::Follow, 0.0)
            .is_ok());
        let after = stored_roads(&world);
        assert_ne!(after, before);
        assert!(after
            .iter()
            .any(|road| road.id == "core:highway/x_regional_00"));
        world.undo().unwrap();
        assert_eq!(stored_roads(&world), before);
        world.redo().unwrap();
        assert_eq!(stored_roads(&world), after);
    }

    #[test]
    fn building_over_a_road_follows_profile_ranks() {
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let profiles = |world: &ChunkWorld<FlatSource>| {
            stored_roads(world)
                .iter()
                .map(|road| {
                    (
                        (road.x, road.z),
                        road_profile_id(&road.id).unwrap().to_owned(),
                    )
                })
                .collect::<BTreeMap<_, _>>()
        };
        // Higher and equal ranks replace the type; a lower rank keeps it untouched.
        for (from, to, kept) in [
            ("street", "transit", "transit"),
            ("street", "street_oneway", "street_oneway"),
            ("transit_oneway", "transit", "transit"),
            ("regional", "ramp", "ramp"),
            ("transit", "street", "transit"),
            ("highway", "dirt", "highway"),
        ] {
            let mut world = make_world();
            world
                .build_road_path_levels(&[(0, 0), (0, 3)], from, options)
                .unwrap();
            let before = stored_roads(&world);
            world
                .build_road_path_levels(&[(0, 0), (0, 3)], to, options)
                .unwrap();
            assert!(
                profiles(&world).values().all(|profile| profile == kept),
                "{from} to {to}: {:?}",
                stored_roads(&world)
            );
            if kept == from {
                assert_eq!(stored_roads(&world), before, "{from} to {to}");
            }
        }
        // A longer lower-rank path extends the kept road and joins it at both ends.
        let mut world = make_world();
        world
            .build_road_path_levels(&[(0, 0), (0, 3)], "transit", options)
            .unwrap();
        world
            .build_road_path_levels(&[(0, -2), (0, 5)], "street", options)
            .unwrap();
        let tiles = profiles(&world);
        for z in 0..=3 {
            assert_eq!(tiles[&(0, z)], "transit", "{tiles:?}");
        }
        for z in [-2, -1, 4, 5] {
            assert_eq!(tiles[&(0, z)], "street", "{tiles:?}");
        }
        let roads = stored_roads(&world);
        assert_eq!(
            roads
                .iter()
                .filter(|road| road.id == "core:street/end_join_transit_00")
                .map(|road| road.z)
                .collect::<BTreeSet<_>>(),
            BTreeSet::from([-1, 4]),
            "{roads:?}"
        );
        assert!(roads
            .iter()
            .filter(|road| (0..=3).contains(&road.z))
            .all(|road| road.id == "core:transit/straight"));
    }

    #[test]
    fn rebuilding_one_way_roads_in_reverse_flips_their_direction() {
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        for profile in ["street_oneway", "transit_oneway", "highway"] {
            let mut world = make_world();
            world
                .build_road_path_levels(&[(0, 0), (0, 3)], profile, options)
                .unwrap();
            let before = stored_roads(&world);
            world
                .build_road_path_levels(&[(0, 3), (0, 0)], profile, options)
                .unwrap();
            let flipped = before
                .iter()
                .map(|road| PlacedRoad {
                    flags: road.flags ^ ONEWAY_REVERSE,
                    ..road.clone()
                })
                .collect::<BTreeSet<_>>();
            assert_eq!(stored_roads(&world), flipped, "{profile}");
            world.undo().unwrap();
            assert_eq!(stored_roads(&world), before, "{profile}");
        }
    }

    #[test]
    fn dirt_across_two_unjoined_transit_roads_forms_intersections() {
        let joined = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        let mut world = make_world();
        world
            .build_road_path_levels(&[(0, -3), (0, 3)], "transit", joined)
            .unwrap();
        world
            .build_road_path_levels(
                &[(1, -3), (1, 3)],
                "transit",
                RoadLevelOptions {
                    join: false,
                    ..joined
                },
            )
            .unwrap();
        world
            .build_road_path_levels(&[(-2, 0), (3, 0)], "dirt", joined)
            .unwrap();
        let roads = stored_roads(&world);
        for x in [0, 1] {
            assert!(roads
                .iter()
                .any(|road| (road.x, road.z) == (x, 0) && road.id == "core:transit/x_dirt_00"));
            for z in [-3, -2, -1, 1, 2, 3] {
                let road = roads
                    .iter()
                    .find(|road| (road.x, road.z) == (x, z))
                    .unwrap();
                assert!(
                    matches!(
                        road.id.as_str(),
                        "core:transit/straight" | "core:transit/dead_end"
                    ),
                    "{roads:?}"
                );
            }
        }
        let graph =
            super::super::road_graph::build_lane_graph(&roads.iter().cloned().collect::<Vec<_>>())
                .unwrap();
        let mut reached = graph
            .lanes
            .iter()
            .filter(|lane| lane.road_id == "core:dirt/straight" && lane.id.contains("@-1,0,"))
            .map(|lane| lane.id.as_str())
            .collect::<BTreeSet<_>>();
        for _ in 0..graph.lanes.len() {
            for connection in &graph.connections {
                if reached.contains(connection.from_lane.as_str()) {
                    reached.insert(connection.to_lane.as_str());
                }
            }
        }
        for x in [0, 1] {
            assert!(
                graph.lanes.iter().any(|lane| {
                    lane.road_id == "core:transit/straight"
                        && lane.id.contains(&format!("@{x},2,"))
                        && reached.contains(lane.id.as_str())
                }),
                "transit at x={x} is not reachable from the dirt road"
            );
        }
    }

    #[test]
    fn follow_flattens_earthwork_and_undo_restores_terrain_and_roads() {
        let mut world = make_world();
        set_tile_terrain(&mut world, (2, 0), 1, false);
        let original = world.get(0, 0).unwrap().to_vec();
        let preview = world
            .preview_road(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert_eq!(preview.reasons[0].code, "terrain_will_change");
        assert!(!preview.terrain_changes.is_empty());
        assert!(preview
            .pieces
            .iter()
            .any(|road| road.id == "core:street/slope"));
        world
            .build_road_path(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let built = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        assert!(built.roads.len() > decode_chunk(&original).unwrap().roads.len());
        world.undo().unwrap();
        assert_eq!(world.get(0, 0).unwrap(), original);
        world.redo().unwrap();
        assert!(stored_roads(&world)
            .iter()
            .any(|road| road.id == "core:street/slope"));
    }

    #[test]
    fn terrain_and_road_changes_cross_chunk_seams_in_one_history_step() {
        let mut world = make_world();
        set_tile_terrain(&mut world, (15, 0), 1, false);
        let before_left = world.get(0, 0).unwrap().to_vec();
        let before_right = world.get(1, 0).unwrap().to_vec();
        let preview = world
            .preview_road(&[(14, 0), (17, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        world
            .build_road_path(&[(14, 0), (17, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let changed = world.undo().unwrap();
        assert!(changed.contains(&(0, 0)));
        assert!(changed.contains(&(1, 0)));
        assert_eq!(world.get(0, 0).unwrap(), before_left);
        assert_eq!(world.get(1, 0).unwrap(), before_right);
    }

    #[test]
    fn intersections_flatten_single_step_terrain_and_undo_with_the_roads() {
        let mut world = make_world();
        world
            .build_road_path(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        set_tile_terrain(&mut world, (0, 0), 1, false);
        let before = world.get(0, 0).unwrap().to_vec();
        let preview = world
            .preview_road(&[(0, -2), (0, 2)], "street", RoadHeightMode::Fixed, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert_eq!(preview.reasons[0].code, "terrain_will_change");
        world
            .build_road_path(&[(0, -2), (0, 2)], "street", RoadHeightMode::Fixed, 0.0)
            .unwrap();
        let data = decode_chunk(world.get(0, 0).unwrap()).unwrap();
        let center = (usize::from(local_of(0)) * CHUNK_SIDE + usize::from(local_of(0)))
            * crate::constants::terrain::CORNERS_PER_TILE as usize;
        assert_eq!(&data.heights[center..center + 4], &[0; 4]);
        assert!(stored_roads(&world)
            .iter()
            .any(|road| road.id == "core:street/x" && road.x == 0 && road.z == 0));
        world.undo().unwrap();
        assert_eq!(world.get(0, 0).unwrap(), before);
    }

    #[test]
    fn follow_builds_a_clearance_bridge_over_water() {
        let mut world = make_world();
        set_tile_terrain(&mut world, (0, 0), 0, true);
        let preview = world
            .preview_road(&[(-3, 0), (3, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        assert_eq!(preview.bridges.len(), 1);
        assert_eq!(
            preview.bridges[0]["tiles"],
            serde_json::json!([[-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0]]),
            "{:?}",
            preview.bridges
        );
        assert_eq!(
            preview
                .pieces
                .iter()
                .find(|road| road.x == 0 && road.z == 0)
                .unwrap()
                .base_height,
            crate::constants::roads::BRIDGE_CLEARANCE_STEPS as i16
        );
        assert_ne!(
            preview
                .pieces
                .iter()
                .find(|road| road.x == 0 && road.z == 0)
                .unwrap()
                .flags
                & crate::constants::roads::BRIDGE_FLAG as u8,
            0
        );
    }

    #[test]
    fn bridge_spans_use_deterministic_piers_and_reject_unavailable_supports() {
        let mut world = make_world();
        for x in -3..=3 {
            set_tile_terrain(&mut world, (x, 0), -2, false);
        }
        let preview = world
            .preview_road(&[(-4, 0), (4, 0)], "street", RoadHeightMode::Hold, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        assert_eq!(preview.bridges.len(), 1);
        assert_eq!(preview.bridges[0]["piers"], serde_json::json!([[0, 0]]));

        for x in -1..=1 {
            for z in -2..=2 {
                set_tile_terrain(&mut world, (x, z), -2, false);
            }
            world
                .build_road_path(&[(x, -2), (x, 2)], "dirt", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        let blocked = world
            .preview_road(&[(-4, 0), (4, 0)], "street", RoadHeightMode::Hold, 0.0)
            .unwrap();
        assert_eq!(blocked.status, "red");
        assert_eq!(blocked.reasons[0].code, "bridge_span_too_long");
    }

    #[test]
    fn parallel_bridges_share_piers_at_matching_deck_heights() {
        let mut world = make_world();
        let tiles = (-4..=4).map(|x| (x, 1)).collect::<Vec<_>>();
        let bridge_flag = crate::constants::roads::BRIDGE_FLAG as u8;
        let planned = tiles
            .iter()
            .map(|&(x, z)| PlacedRoad {
                id: "core:street_oneway/straight".into(),
                x,
                z,
                rot_mirror: 1,
                base_height: 2,
                flags: bridge_flag,
                regional_id: 0,
                overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
            })
            .collect::<Vec<_>>();
        let existing = (-4..=4)
            .map(|x| {
                GlobalRoadPiece::from_placed(&PlacedRoad {
                    id: "core:street_oneway/straight".into(),
                    x,
                    z: 0,
                    rot_mirror: 1,
                    base_height: 2,
                    flags: bridge_flag,
                    regional_id: 0,
                    overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
                })
            })
            .collect::<Vec<_>>();
        let path = ExpandedPath {
            tiles,
            diagonal_edges: vec![false; 8],
            diagonal_transitions: vec![false; 7],
        };
        let runs = [elevation::BridgeRun {
            tile_indices: (0..=8).collect(),
            pier_indices: vec![3, 6],
        }];
        let bridges = resolve_bridge_supports(
            &mut world,
            catalog().unwrap(),
            &path,
            &planned,
            &existing,
            &runs,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            bridges[0]["sharedPiers"],
            serde_json::json!([[-1, 0], [2, 0]])
        );
    }

    #[test]
    fn height_table_rejects_excessive_cut_and_fixed_mode_creates_end_ramps() {
        let mut world = make_world();
        for x in -2..=2 {
            set_tile_terrain(&mut world, (x, 0), 2, false);
        }
        let cut = world
            .preview_road(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Fixed, 0.0)
            .unwrap();
        assert_eq!(cut.status, "red");
        assert_eq!(cut.reasons[0].code, "terrain_above_road");

        let mut world = make_world();
        let elevated = world
            .preview_road(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Fixed, 2.0)
            .unwrap();
        assert_eq!(elevated.status, "green");
        assert_eq!(
            elevated
                .pieces
                .iter()
                .filter(|road| road.id == "core:street/slope")
                .count(),
            4
        );
    }

    #[test]
    fn bridge_ramps_preserve_ground_in_both_directions_on_every_axis() {
        for (dx, dz) in [(1, 0), (0, 1), (-1, 0), (0, -1)] {
            let mut world = make_world();
            world
                .build_road_path(
                    &[(-4 * dx, -4 * dz), (4 * dx, 4 * dz)],
                    "street",
                    RoadHeightMode::Fixed,
                    f64::from(crate::constants::terrain::BRIDGE_LEVEL_STEPS),
                )
                .unwrap();
            let mut ascending = 0;
            let mut descending = 0;
            for road in stored_roads(&world) {
                if road.id != "core:street/slope" {
                    continue;
                }
                assert_ne!(road.flags & crate::constants::roads::BRIDGE_FLAG as u8, 0);
                let cx = road.x.div_euclid(CHUNK_SIDE as i32);
                let cz = road.z.div_euclid(CHUNK_SIDE as i32);
                let data = decode_chunk(world.get(cx, cz).unwrap()).unwrap();
                let offset = (usize::from(local_of(road.z)) * CHUNK_SIDE
                    + usize::from(local_of(road.x)))
                    * crate::constants::terrain::CORNERS_PER_TILE as usize;
                let corners = &data.heights[offset..offset + 4];
                let shape = definition(catalog().unwrap(), &road).unwrap();
                let direction = Direction::between((0, 0), (dx, dz)).unwrap();
                let entry = shape
                    .connectors
                    .iter()
                    .find(|connector| connector.side == direction.opposite().side())
                    .unwrap();
                let exit = shape
                    .connectors
                    .iter()
                    .find(|connector| connector.side == direction.side())
                    .unwrap();
                if entry.height_steps < exit.height_steps {
                    ascending += 1;
                } else {
                    descending += 1;
                }
                assert_eq!(corners, &[0; 4], "path ({dx},{dz}), road {road:?}");
            }
            assert!(ascending > 0 && descending > 0, "path ({dx},{dz})");
        }
    }

    #[test]
    fn fixed_mode_reports_water_clearance_and_preserves_outside_world_errors() {
        let mut world = make_world();
        set_tile_terrain(&mut world, (0, 0), 0, true);
        let low = world
            .preview_road(&[(-2, 0), (2, 0)], "street", RoadHeightMode::Fixed, 1.0)
            .unwrap();
        assert_eq!(low.status, "red");
        assert_eq!(low.reasons[0].code, "insufficient_bridge_clearance");
        assert_eq!(
            world
                .preview_road(&[(63, 0), (64, 0)], "street", RoadHeightMode::Follow, 0.0)
                .unwrap()
                .reasons[0]
                .code,
            "outside_world"
        );
    }

    #[test]
    fn parallel_one_way_roads_at_different_heights_warn_and_do_not_glue() {
        let mut world = make_world();
        world
            .build_road_path(
                &[(0, -2), (0, 2)],
                "street_oneway",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        let preview = world
            .preview_road(
                &[(1, -2), (1, 2)],
                "street_oneway",
                RoadHeightMode::Fixed,
                1.0,
            )
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert!(preview
            .reasons
            .iter()
            .any(|reason| reason.code == "parallel_height_mismatch"));
    }

    #[test]
    fn adjacent_one_way_and_opposing_highways_share_sloped_profiles() {
        for (profile, opposite) in [("street_oneway", false), ("highway", true)] {
            for turns in 0..4 {
                let rotate = |(mut x, mut z): (i32, i32)| {
                    for _ in 0..turns {
                        (x, z) = (z, -x);
                    }
                    (x, z)
                };
                let mut world = make_world();
                world
                    .build_road_path(
                        &[(0, -6), (0, 6)].map(rotate),
                        profile,
                        RoadHeightMode::Fixed,
                        f64::from(crate::constants::terrain::BRIDGE_LEVEL_STEPS),
                    )
                    .unwrap();
                let second = if opposite {
                    [(1, 7), (1, -7)].map(rotate)
                } else {
                    [(1, -7), (1, 7)].map(rotate)
                };
                let levels = RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: false,
                    join: true,
                };
                let preview = if opposite {
                    world.preview_road_levels(&second, profile, levels)
                } else {
                    world.preview_road(&second, profile, RoadHeightMode::Follow, 0.0)
                }
                .unwrap();
                assert_ne!(preview.status, "red", "{profile}: {:?}", preview.reasons);
                if opposite {
                    world
                        .build_road_path_levels(&second, profile, levels)
                        .unwrap();
                } else {
                    world
                        .build_road_path(&second, profile, RoadHeightMode::Follow, 0.0)
                        .unwrap();
                    world
                        .build_road_path(
                            &[(2, -8), (2, 8)].map(rotate),
                            profile,
                            RoadHeightMode::Follow,
                            0.0,
                        )
                        .unwrap();
                }

                let roads = stored_roads(&world);
                let index = catalog().unwrap();
                let vertical = turns % 2 == 0;
                let sides = if vertical {
                    [RoadSide::South, RoadSide::North]
                } else {
                    [RoadSide::West, RoadSide::East]
                };
                for z in -5..=5 {
                    let sections = (0..if opposite { 2 } else { 3 })
                        .map(|x| {
                            let tile = rotate((x, z));
                            let road = roads
                                .iter()
                                .find(|road| (road.x, road.z) == tile)
                                .unwrap_or_else(|| panic!("{profile}, {tile:?}: {roads:?}"));
                            let shape = definition(index, road).unwrap();
                            let heights = sides.map(|side| {
                                i32::from(road.base_height)
                                    + shape
                                        .connectors
                                        .iter()
                                        .find(|connector| connector.side == side)
                                        .unwrap()
                                        .height_steps
                            });
                            let flow = one_way_flow_axis(road, shape, profile, vertical).unwrap();
                            (heights, flow)
                        })
                        .collect::<Vec<_>>();
                    for section in &sections[1..] {
                        assert_eq!(sections[0].0, section.0, "{profile}, turns={turns}, z={z}");
                        assert_eq!(sections[0].1 != section.1, opposite);
                    }
                }
                let merges = compute_road_merges(&roads.into_iter().collect::<Vec<_>>()).unwrap();
                assert!(merges.seams.iter().any(|seam| {
                    seam.first.id.ends_with("/slope")
                        && seam.second.id.ends_with("/slope")
                        && seam.seam_type
                            == if opposite {
                                RoadSeamType::MedianBarrier
                            } else {
                                RoadSeamType::LaneDivider
                            }
                }));
            }
        }
    }

    #[test]
    fn water_clearance_prevents_adoption_and_warns_without_gluing() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -6), (0, 6)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        set_tile_terrain(&mut world, (1, 0), 0, true);
        let second = [(1, 7), (1, -7)];
        let preview = world
            .preview_road(&second, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert!(preview
            .reasons
            .iter()
            .any(|reason| reason.code == "parallel_height_mismatch"));
        world
            .build_road_path(&second, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        let merges = compute_road_merges(&roads).unwrap();
        assert!(!merges.seams.iter().any(|seam| {
            seam.seam_type == RoadSeamType::MedianBarrier && seam.first.z == 0 && seam.second.z == 0
        }));
    }

    #[test]
    fn opposing_carriageway_can_start_on_the_existing_end_slope() {
        let mut world = make_world();
        world
            .build_road_path(
                &[(0, -6), (0, 6)],
                "highway",
                RoadHeightMode::Fixed,
                f64::from(crate::constants::terrain::BRIDGE_LEVEL_STEPS),
            )
            .unwrap();
        let path = [(1, 6), (1, -6)];
        let preview = world
            .preview_road(&path, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_ne!(preview.status, "red", "{:?}", preview.reasons);
        assert!(!preview
            .reasons
            .iter()
            .any(|reason| reason.code == "parallel_height_mismatch"));
        world
            .build_road_path(&path, "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        let merges = compute_road_merges(&roads).unwrap();
        assert!(merges.seams.iter().any(|seam| {
            seam.seam_type == RoadSeamType::MedianBarrier
                && seam.first.z == 6
                && seam.second.z == 6
                && seam.first.id.ends_with("/slope")
                && seam.second.id.ends_with("/slope")
        }));
    }

    #[test]
    fn opposing_highways_warn_when_a_requested_fixed_height_cannot_match() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -3), (0, 3)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let preview = world
            .preview_road(&[(1, 3), (1, -3)], "highway", RoadHeightMode::Fixed, 1.0)
            .unwrap();
        assert_eq!(preview.status, "yellow", "{:?}", preview.reasons);
        assert!(preview
            .reasons
            .iter()
            .any(|reason| reason.code == "parallel_height_mismatch"));
        assert_eq!(
            preview
                .pieces
                .iter()
                .find(|road| (road.x, road.z) == (1, 0))
                .unwrap()
                .base_height,
            1
        );
    }

    #[test]
    fn preview_does_not_keep_nonresident_chunks_loaded() {
        let mut world = make_world();
        let preview = world
            .preview_road(
                &[(40, 40), (44, 40)],
                "regional",
                RoadHeightMode::Follow,
                0.0,
            )
            .unwrap();
        assert_eq!(preview.status, "green", "{:?}", preview.reasons);
        assert!(world.resident.is_empty());
        assert!(world.modified_chunks().is_empty());
    }

    #[test]
    fn empty_building_layer_does_not_block_roads() {
        let mut world = make_world();
        assert!(!world.building_occupies((0, 0)).unwrap());
        let preview = world
            .preview_road(&[(0, 0)], "street", RoadHeightMode::Follow, 0.0)
            .unwrap();
        assert_eq!(preview.status, "green");
    }

    #[test]
    fn parallel_highway_diagonal_turns_fill_tiles_and_glue_lanes() {
        let first = vec![(0, 0), (5, 0), (9, -4), (9, -9)];
        let second = vec![(0, 1), (5, 1), (10, -4), (10, -9)];
        for reverse in [false, true] {
            let mut world = make_world();
            world
                .build_road_path(&first, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let first_roads = stored_roads(&world);
            let second_path = if reverse {
                second.iter().rev().copied().collect::<Vec<_>>()
            } else {
                second.clone()
            };
            let preview = world
                .preview_road(&second_path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            assert_eq!(preview.status, "green", "reverse={reverse}");
            world
                .build_road_path(&second_path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
            let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
            // Both carriageways share every tile on the diagonal, leaving no grass between them.
            for x in 6..=9 {
                let z = 6 - x;
                for side in [
                    RoadTriangle::North,
                    RoadTriangle::East,
                    RoadTriangle::South,
                    RoadTriangle::West,
                ] {
                    assert!(
                        !world
                            .road_pieces_at_triangle(x, z, side)
                            .unwrap()
                            .is_empty(),
                        "({x},{z}) {side:?} reverse={reverse}"
                    );
                }
            }
            assert!(roads.iter().any(|road| road.id == "core:highway/diag_in"
                && roads
                    .iter()
                    .any(|other| other != road && other.x == road.x && other.z == road.z)));

            let between =
                |a: &PlacedRoad, b: &PlacedRoad| first_roads.contains(a) != first_roads.contains(b);
            let merges = super::super::road_merge::compute_road_merges(&roads).unwrap();
            let glued_diagonals = merges
                .seams
                .iter()
                .filter(|seam| {
                    seam.seam_type == super::super::road_merge::RoadSeamType::LaneDivider
                        && between(&seam.first, &seam.second)
                        && !seam.first.id.ends_with("/straight")
                })
                .count();
            let graph = super::super::road_graph::build_lane_graph(&roads).unwrap();
            let owner = |lane: &str| {
                roads
                    .iter()
                    .find(|road| {
                        lane.starts_with(&format!(
                            "{}@{},{},{},",
                            road.id, road.x, road.z, road.rot_mirror
                        ))
                    })
                    .unwrap()
                    .clone()
            };
            let changes = graph
                .connections
                .iter()
                .filter(|connection| {
                    connection.kind == super::super::road_graph::GraphConnectionKind::LaneChange
                })
                .map(|connection| (owner(&connection.from_lane), owner(&connection.to_lane)))
                .filter(|(from, to)| between(from, to) && !from.id.ends_with("/straight"))
                .collect::<Vec<_>>();
            if reverse {
                assert_eq!(glued_diagonals, 0);
                assert!(changes.is_empty());
                let barriers = merges
                    .seams
                    .iter()
                    .filter(|seam| {
                        seam.seam_type == super::super::road_merge::RoadSeamType::MedianBarrier
                            && between(&seam.first, &seam.second)
                            && !seam.first.id.ends_with("/straight")
                    })
                    .collect::<Vec<_>>();
                assert!(barriers.len() >= 4, "{barriers:?}");
                assert!(barriers.iter().all(|seam| {
                    seam.first.x == seam.second.x && seam.first.z == seam.second.z
                }));
            } else {
                assert!(glued_diagonals >= 7, "{glued_diagonals}");
                for forward in [true, false] {
                    assert!(changes
                        .iter()
                        .any(|(from, _)| first_roads.contains(from) == forward));
                }
                assert!(changes.iter().any(|(from, to)| {
                    from.id == "core:highway/diag_in" || to.id == "core:highway/diag_in"
                }));
            }
        }
    }

    #[test]
    fn glued_highway_turn_keeps_corner_pieces_on_the_shared_layout() {
        let mut world = make_world();
        for path in [
            vec![(0, 0), (5, 0), (9, -4), (9, -9)],
            vec![(0, 1), (5, 1), (10, -4), (10, -9)],
        ] {
            world
                .build_road_path(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        let roads = stored_roads(&world).into_iter().collect::<Vec<_>>();
        let merges = super::super::road_merge::compute_road_merges(&roads).unwrap();
        let layouts = super::super::compute_lane_layouts(&roads, &merges).unwrap();
        let render = layouts.render_layouts(&roads).unwrap();
        let corners = roads
            .iter()
            .filter(|road| road.id == "core:highway/diag_in")
            .filter(|road| {
                !merges
                    .parallel_groups
                    .iter()
                    .any(|group| group.members.contains(road))
            })
            .collect::<Vec<_>>();
        assert_eq!(corners.len(), 2, "{corners:?}");
        for corner in corners {
            assert!(layouts.flexible.contains(corner), "{corner:?}");
            let layout = render
                .iter()
                .find(|layout| &layout.road == corner)
                .unwrap_or_else(|| panic!("{corner:?} has no render layout"));
            // Native half widths along the edge: 5 px straight, 4·√2 px diagonal.
            // The corner must follow the glued pitch so no shoulder shows.
            assert!(!layout.lanes.is_empty());
            for lane in &layout.lanes {
                for half in [lane.start_half_width, lane.end_half_width] {
                    assert!(
                        (half - 5.0).abs() > 0.1 && (half - 4.0 * 2f64.sqrt()).abs() > 0.1,
                        "{corner:?}: {lane:?}"
                    );
                }
            }
        }
    }
    #[test]
    fn parallel_highway_turning_one_tile_later_still_fills_the_diagonal() {
        let segments = |path: &[(i32, i32)]| {
            path.windows(2)
                .map(|pair| {
                    let ((ax, az), (bx, bz)) = (pair[0], pair[1]);
                    let length = (bx - ax).abs().max((bz - az).abs());
                    (0..=length)
                        .map(|step| {
                            (
                                ax + (bx - ax).signum() * step,
                                az + (bz - az).signum() * step,
                            )
                        })
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        };
        let inner = vec![(0, 0), (5, 0), (9, -4), (9, -9)];
        let outer = vec![(0, 1), (5, 1), (10, -4), (10, -9)];
        let outer_late = vec![(0, 1), (6, 1), (10, -3), (10, -9)];
        let inner_late = vec![(0, 0), (6, 0), (9, -3), (9, -9)];
        let mut cases = Vec::new();
        for (first, second) in [(&inner, &outer_late), (&outer, &inner_late)] {
            cases.push((vec![first.clone()], vec![second.clone()]));
            cases.push((
                vec![first.clone()],
                vec![second.iter().rev().copied().collect()],
            ));
        }
        cases.push((segments(&inner), segments(&outer_late)));
        for (first, second) in cases {
            let mut world = make_world();
            for path in first.iter().chain(&second) {
                let preview = world
                    .preview_road(path, "highway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
                assert_eq!(preview.status, "green", "{path:?}: {:?}", preview.reasons);
                world
                    .build_road_path(path, "highway", RoadHeightMode::Follow, 0.0)
                    .unwrap();
            }
            for x in 6..=9 {
                let z = 6 - x;
                for side in [
                    RoadTriangle::North,
                    RoadTriangle::East,
                    RoadTriangle::South,
                    RoadTriangle::West,
                ] {
                    assert!(
                        !world
                            .road_pieces_at_triangle(x, z, side)
                            .unwrap()
                            .is_empty(),
                        "({x},{z}) {side:?} {second:?}"
                    );
                }
            }
        }

        // Both outer carriageways turn one tile later than the aligned corner.
        let mut world = make_world();
        for path in [
            [(0, 0), (5, 0), (9, -4), (9, -9)],
            [(0, 1), (6, 1), (10, -3), (10, -9)],
            [(0, 2), (6, 2), (11, -3), (11, -9)],
        ] {
            world
                .build_road_path(&path, "highway", RoadHeightMode::Follow, 0.0)
                .unwrap();
        }
        for (sum, xs) in [(6, 6..=9), (7, 6..=10)] {
            for x in xs {
                for side in [
                    RoadTriangle::North,
                    RoadTriangle::East,
                    RoadTriangle::South,
                    RoadTriangle::West,
                ] {
                    assert!(
                        !world
                            .road_pieces_at_triangle(x, sum - x, side)
                            .unwrap()
                            .is_empty(),
                        "({x},{}) {side:?}",
                        sum - x
                    );
                }
            }
        }
    }

    #[test]
    fn continuing_from_a_bridge_ramp_end_keeps_its_join_to_the_slope() {
        for (direction, profile, turn, join) in [(0, 1), (1, 0), (0, -1), (-1, 0)]
            .into_iter()
            .flat_map(|direction| {
                [
                    ("ramp", 0),
                    ("ramp", 1),
                    ("ramp", -1),
                    ("street_oneway", 1),
                    ("highway", 0),
                ]
                .into_iter()
                .flat_map(move |(profile, turn)| {
                    [true, false]
                        .into_iter()
                        .map(move |join| (direction, profile, turn, join))
                })
            })
        {
            let case = format!("{direction:?} {profile} turn={turn} join={join}");
            let mut world = make_world();
            let tile = |distance: i32| (direction.0 * distance, direction.1 * distance);
            let up = RoadLevelOptions {
                start_level: 0,
                end_level: 1,
                constant_height: false,
                join: true,
            };
            world
                .build_road_path_levels(&[tile(0), tile(5)], profile, up)
                .unwrap();
            let slope_at = |world: &mut ChunkWorld<FlatSource>| {
                world
                    .road_pieces_at(tile(4).0, tile(4).1)
                    .unwrap()
                    .into_iter()
                    .find(|road| road.id.ends_with("/slope"))
                    .unwrap_or_else(|| panic!("{case}: no slope"))
            };
            let end_connected = |world: &mut ChunkWorld<FlatSource>| {
                let slope = slope_at(world);
                world
                    .road_pieces_at(tile(5).0, tile(5).1)
                    .unwrap()
                    .iter()
                    .any(|road| roads_connected(road, &slope).unwrap())
            };
            assert!(end_connected(&mut world), "{case}: first segment");
            let next = match turn {
                0 => direction,
                1 => (direction.1, -direction.0),
                _ => (-direction.1, direction.0),
            };
            let target = (tile(5).0 + next.0 * 4, tile(5).1 + next.1 * 4);
            world
                .build_road_path_levels(
                    &[tile(5), target],
                    profile,
                    RoadLevelOptions {
                        start_level: 1,
                        end_level: 1,
                        constant_height: false,
                        join,
                    },
                )
                .unwrap();
            assert!(end_connected(&mut world), "{case}: continued segment");
            let first_new = (tile(5).0 + next.0, tile(5).1 + next.1);
            let after = world.road_pieces_at(first_new.0, first_new.1).unwrap();
            assert!(
                world
                    .road_pieces_at(tile(5).0, tile(5).1)
                    .unwrap()
                    .iter()
                    .any(|road| after
                        .iter()
                        .any(|other| roads_connected(road, other).unwrap())),
                "{case}: new segment is not attached"
            );
        }
    }

    #[test]
    fn turning_from_a_highway_end_keeps_the_end_and_forms_a_corner() {
        for (direction, turn, join, level) in [(0, 1), (1, 0), (0, -1), (-1, 0)]
            .into_iter()
            .flat_map(|direction| {
                [(1, true), (1, false), (-1, true), (-1, false)]
                    .into_iter()
                    .flat_map(move |(turn, join)| {
                        [0, 1]
                            .into_iter()
                            .map(move |level| (direction, turn, join, level))
                    })
            })
        {
            let case = format!("{direction:?} turn={turn} join={join} level={level}");
            let mut world = make_world();
            let tile = |distance: i32| (direction.0 * distance, direction.1 * distance);
            let options = |start_level| RoadLevelOptions {
                start_level,
                end_level: level,
                constant_height: false,
                join,
            };
            world
                .build_road_path_levels(&[tile(0), tile(5)], "highway", options(0))
                .unwrap();
            let before = world.road_pieces_at(tile(4).0, tile(4).1).unwrap();
            let next = if turn == 1 {
                (direction.1, -direction.0)
            } else {
                (-direction.1, direction.0)
            };
            let first_new = (tile(5).0 + next.0, tile(5).1 + next.1);
            world
                .build_road_path_levels(
                    &[tile(5), (tile(5).0 + next.0 * 4, tile(5).1 + next.1 * 4)],
                    "highway",
                    options(level),
                )
                .unwrap();
            assert_eq!(
                world.road_pieces_at(tile(4).0, tile(4).1).unwrap(),
                before,
                "{case}: the existing road changed"
            );
            let end = world.road_pieces_at(tile(5).0, tile(5).1).unwrap();
            assert!(
                end.iter().any(|road| road.id == "core:highway/turn_90"),
                "{case}: {end:?}"
            );
            for neighbor in [tile(4), first_new] {
                let pieces = world.road_pieces_at(neighbor.0, neighbor.1).unwrap();
                assert!(
                    end.iter().any(|road| pieces
                        .iter()
                        .any(|other| roads_connected(road, other).unwrap())),
                    "{case}: {neighbor:?} is not attached"
                );
            }
        }
    }

    #[test]
    fn highway_branching_from_the_middle_of_a_highway_forms_a_t() {
        let mut world = make_world();
        world
            .build_road_path(&[(0, -5), (0, 5)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        world
            .build_road_path(&[(0, 0), (5, 0)], "highway", RoadHeightMode::Follow, 0.0)
            .unwrap();
        let junction = world.road_pieces_at(0, 0).unwrap();
        assert!(
            junction
                .iter()
                .any(|road| definition(catalog().unwrap(), road).unwrap().shape == "t"),
            "{junction:?}"
        );
    }

    #[test]
    fn segments_over_a_turn_t_or_dead_end_join_it_in_both_join_modes() {
        let networks = [
            ("dead end reverse", vec![vec![(0, 0), (0, -3)]]),
            ("turn", vec![vec![(0, -3), (0, 0), (3, 0)]]),
            ("t", vec![vec![(0, -3), (0, 3)], vec![(0, 0), (3, 0)]]),
            ("dead end", vec![vec![(0, -3), (0, 0)]]),
        ];
        let paths = [
            vec![(-3, 0), (3, 0)],
            vec![(0, 0), (-3, 0)],
            vec![(-3, 0), (0, 0)],
            vec![(0, 0), (0, 3)],
            vec![(-3, 0), (0, 0), (0, 3)],
        ];
        let links = |roads: &BTreeSet<PlacedRoad>| {
            let roads = roads.iter().collect::<Vec<_>>();
            let mut links = BTreeSet::new();
            for (position, first) in roads.iter().enumerate() {
                for second in &roads[position + 1..] {
                    if roads_connected(first, second).unwrap() {
                        let pair = ((first.x, first.z), (second.x, second.z));
                        links.insert(if pair.0 < pair.1 {
                            pair
                        } else {
                            (pair.1, pair.0)
                        });
                    }
                }
            }
            links
        };
        let options = RoadLevelOptions {
            start_level: 0,
            end_level: 0,
            constant_height: false,
            join: true,
        };
        for (name, network) in &networks {
            for path in &paths {
                for (existing, profile) in [
                    ("street", "dirt"),
                    ("dirt", "street"),
                    ("transit", "transit"),
                ] {
                    for join in [true, false] {
                        let case = format!("{name} {existing} + {profile} {path:?} join={join}");
                        let mut world = make_world();
                        for segment in network {
                            world
                                .build_road_path_levels(segment, existing, options)
                                .unwrap();
                        }
                        let before = links(&stored_roads(&world));
                        world
                            .build_road_path_levels(
                                path,
                                profile,
                                RoadLevelOptions { join, ..options },
                            )
                            .unwrap_or_else(|error| panic!("{case}: {error:?}"));
                        let after = links(&stored_roads(&world));
                        assert!(
                            before.is_subset(&after),
                            "{case}: lost {:?}",
                            before.difference(&after)
                        );
                        let mut tiles = vec![path[0]];
                        for corner in &path[1..] {
                            while tiles.last() != Some(corner) {
                                let &(x, z) = tiles.last().unwrap();
                                tiles.push((
                                    x + (corner.0 - x).signum(),
                                    z + (corner.1 - z).signum(),
                                ));
                            }
                        }
                        for pair in tiles.windows(2) {
                            let pair = if pair[0] < pair[1] {
                                (pair[0], pair[1])
                            } else {
                                (pair[1], pair[0])
                            };
                            assert!(after.contains(&pair), "{case}: {pair:?} not joined");
                        }
                    }
                }
            }
        }
    }
}
