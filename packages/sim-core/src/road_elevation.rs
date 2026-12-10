use super::*;
use world_format::ChunkData;

pub(super) struct RoadElevationPlan {
    pub terrain_targets: Vec<((i32, i32), [i16; 4])>,
    pub terrain_changes: Vec<serde_json::Value>,
    pub bridges: Vec<BridgeRun>,
    pub used_shared_profile: bool,
}

pub(super) struct BridgeRun {
    pub tile_indices: Vec<usize>,
    pub pier_indices: Vec<usize>,
}

#[derive(Clone, Copy)]
pub(super) struct RoadElevationRequest<'a> {
    pub index: &'a CatalogIndex,
    pub profile: &'a str,
    pub path: &'a ExpandedPath,
    pub existing: &'a [GlobalRoadPiece],
    pub mode: RoadHeightMode,
    pub level: i32,
    pub level_options: Option<RoadLevelOptions>,
    pub companion_path: Option<&'a ExpandedPath>,
}

#[derive(Clone, Copy)]
struct TerrainSample {
    height: i32,
    corners: [i16; 4],
    water: bool,
}

fn sample(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    tile: (i32, i32),
) -> Result<TerrainSample, WorldError> {
    let (data, offset) = tile_data(chunks, tile)?;
    let start = offset * crate::constants::terrain::CORNERS_PER_TILE as usize;
    let corners: [i16; 4] = data.heights[start..start + 4]
        .try_into()
        .expect("terrain tiles have four corners");
    let height = corners
        .iter()
        .map(|&value| i32::from(value))
        .sum::<i32>()
        .div_euclid(crate::constants::terrain::CORNERS_PER_TILE);
    let water =
        data.water_mask[offset / u8::BITS as usize] & (1 << (offset % u8::BITS as usize)) != 0;
    Ok(TerrainSample {
        height,
        corners,
        water,
    })
}

/// Cheap ruler estimate from the planner's height profile, without pieces, joins or piers.
/// Returns whether the road changes height, terrain or crosses water, or the rejection code.
pub(super) fn ruler_estimate(
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    path: &ExpandedPath,
    options: RoadLevelOptions,
) -> Result<Result<bool, &'static str>, WorldError> {
    let samples = path
        .tiles
        .iter()
        .map(|&tile| sample(chunks, tile))
        .collect::<Result<Vec<_>, _>>()?;
    let levels = if options.start_level == 0
        && options.end_level == 0
        && !options.constant_height
        && samples.iter().any(|sample| sample.water)
    {
        tile_height_profile(&samples, RoadHeightMode::Follow, 0)
    } else {
        tile_height_profile_levels(&samples, path, options)
    };
    let levels = match levels {
        Ok(levels) => levels,
        Err(code) => return Ok(Err(code)),
    };
    let mut changed = false;
    for (position, sample) in samples.iter().enumerate() {
        let deck = position
            .checked_sub(1)
            .map_or(levels[position], |previous| {
                levels[previous].min(levels[position])
            });
        if deck - sample.height < -crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE {
            return Ok(Err("terrain_above_road"));
        }
        let top = i32::from(*sample.corners.iter().max().expect("four corners"));
        if sample.water && deck < top + crate::constants::roads::BRIDGE_CLEARANCE_STEPS {
            return Ok(Err("insufficient_bridge_clearance"));
        }
        changed |= sample.water
            || levels[position] != sample.height
            || position > 0 && levels[position] != levels[position - 1]
            || sample
                .corners
                .iter()
                .any(|&corner| i32::from(corner) != sample.height);
    }
    Ok(Ok(changed))
}

fn ground_height_profile(samples: &[TerrainSample]) -> Vec<i32> {
    let mut heights = samples
        .iter()
        .map(|sample| sample.height)
        .collect::<Vec<_>>();
    for _ in 0..heights.len() {
        for position in 1..heights.len() {
            if position + 1 < heights.len() {
                heights[position] = heights[position].clamp(
                    heights[position - 1] - crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                    heights[position - 1] + crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                );
            }
        }
        for position in (0..heights.len().saturating_sub(1)).rev() {
            if position > 0 {
                heights[position] = heights[position].clamp(
                    heights[position + 1] - crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                    heights[position + 1] + crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                );
            }
        }
    }
    heights
}

fn tile_height_profile(
    samples: &[TerrainSample],
    mode: RoadHeightMode,
    level: i32,
) -> Result<Vec<i32>, &'static str> {
    let Some(first) = samples.first() else {
        return Err("unsupported_piece");
    };
    let last = samples.last().expect("non-empty samples");
    let mut heights = vec![0; samples.len()];
    match mode {
        RoadHeightMode::Follow => {
            heights = ground_height_profile(samples);
            for (position, sample) in samples.iter().enumerate() {
                if sample.water {
                    let clearance = i32::from(*sample.corners.iter().max().expect("four corners"))
                        + crate::constants::roads::BRIDGE_CLEARANCE_STEPS;
                    let start = position.saturating_sub(1);
                    for height in &mut heights[start..=position] {
                        *height = (*height).max(clearance);
                    }
                }
            }
            for _ in 0..heights.len() {
                for position in 1..heights.len() {
                    heights[position] = heights[position].max(
                        heights[position - 1]
                            - crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                    );
                }
                for position in (0..heights.len().saturating_sub(1)).rev() {
                    heights[position] = heights[position].max(
                        heights[position + 1]
                            - crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                    );
                }
            }
            let first_is_bridged_endpoint = first.water
                && heights.first().is_some_and(|&height| {
                    height >= first.height + crate::constants::roads::BRIDGE_CLEARANCE_STEPS
                });
            let last_is_bridged_endpoint = last.water
                && heights.last().is_some_and(|&height| {
                    height >= last.height + crate::constants::roads::BRIDGE_CLEARANCE_STEPS
                });
            if (heights.first() != Some(&first.height) && !first_is_bridged_endpoint)
                || (heights.last() != Some(&last.height) && !last_is_bridged_endpoint)
            {
                return Err("grade_too_steep");
            }
            if heights.windows(2).any(|pair| {
                (pair[1] - pair[0]).abs() > crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE
            }) {
                return Err("grade_too_steep");
            }
        }
        RoadHeightMode::Hold | RoadHeightMode::Fixed => {
            let target = if mode == RoadHeightMode::Hold {
                first.height
            } else {
                level
            };
            heights.fill(target);
            let rise = crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE;
            let start_delta = (target - first.height).abs();
            let end_delta = (target - last.height).abs();
            let start_steps = (start_delta + rise - 1) / rise;
            let end_steps = (end_delta + rise - 1) / rise;
            let last_index =
                i32::try_from(samples.len().saturating_sub(1)).map_err(|_| "grade_too_steep")?;
            if start_steps + end_steps > last_index {
                return Err("grade_too_steep");
            }
            for position in 0..=start_steps {
                heights[position as usize] =
                    first.height + (target - first.height).signum() * rise * position;
            }
            for steps_from_end in 0..=end_steps {
                let position = last_index - steps_from_end;
                let value = last.height + (target - last.height).signum() * rise * steps_from_end;
                if heights[position as usize] != target && heights[position as usize] != value {
                    return Err("grade_too_steep");
                }
                heights[position as usize] = value;
            }
        }
    }

    for (position, sample) in samples.iter().enumerate() {
        if sample.water
            && heights[position]
                < i32::from(*sample.corners.iter().max().expect("four corners"))
                    + crate::constants::roads::BRIDGE_CLEARANCE_STEPS
        {
            return Err("insufficient_bridge_clearance");
        }
    }
    Ok(heights)
}

fn tile_height_profile_levels(
    samples: &[TerrainSample],
    path: &ExpandedPath,
    options: RoadLevelOptions,
) -> Result<Vec<i32>, &'static str> {
    let Some(first) = samples.first() else {
        return Err("unsupported_piece");
    };
    if options.constant_height && options.start_level != options.end_level {
        return Err("level_out_of_range");
    }

    let level_steps = crate::constants::terrain::BRIDGE_LEVEL_STEPS;
    let start_offset = options.start_level * level_steps;
    let end_offset = options.end_level * level_steps;
    let mut heights = samples
        .iter()
        .map(|sample| sample.height + start_offset)
        .collect::<Vec<_>>();
    if options.constant_height {
        heights.fill(first.height + start_offset);
    } else {
        let level_delta = options.end_level - options.start_level;
        if level_delta != 0 {
            let ramp_edges = level_delta.abs() * level_steps;
            if heights.len().saturating_sub(1) < ramp_edges as usize + 1 {
                return Err("ramp_too_short");
            }
            let ramp_start_edge = heights.len() - 2 - ramp_edges as usize;
            let ramp_direction = path
                .tiles
                .windows(2)
                .nth(ramp_start_edge)
                .and_then(|pair| Direction::between(pair[0], pair[1]));
            if path.diagonal_edges[ramp_start_edge..]
                .iter()
                .any(|&diagonal| diagonal)
                || ramp_direction.is_none()
                || path.tiles[ramp_start_edge..]
                    .windows(2)
                    .any(|pair| Direction::between(pair[0], pair[1]) != ramp_direction)
            {
                return Err("ramp_not_straight");
            }
            let direction = level_delta.signum();
            for step in 1..=ramp_edges {
                let position = ramp_start_edge + step as usize;
                heights[position] += direction * step;
            }
            *heights.last_mut().expect("non-empty samples") += end_offset - start_offset;
            if heights[heights.len() - 2] != heights[heights.len() - 1] {
                return Err("grade_too_steep");
            }
        } else {
            for (height, sample) in heights.iter_mut().zip(samples) {
                *height = sample.height + start_offset;
            }
        }
        if heights.last().copied() != samples.last().map(|sample| sample.height + end_offset) {
            return Err("grade_too_steep");
        }
    }

    if heights.windows(2).any(|pair| {
        (pair[1] - pair[0]).abs() > crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE
    }) {
        return Err("grade_too_steep");
    }
    Ok(heights)
}

fn slope_corners(direction: Direction, low: i16, high: i16) -> [i16; 4] {
    match direction {
        Direction::North => [high, high, low, low],
        Direction::East => [low, high, high, low],
        Direction::South => [low, low, high, high],
        Direction::West => [high, low, low, high],
    }
}

fn road_surface_corners(
    previous: Option<i32>,
    current: i32,
    position: usize,
    directions: &[Direction],
) -> Result<[i16; 4], WorldError> {
    if let Some(previous) = previous.filter(|&height| height != current) {
        let low = i16::try_from(previous.min(current))
            .map_err(|_| WorldError::EditRejected(EditRejection::RoadHeightOutOfRange))?;
        let high = i16::try_from(previous.max(current))
            .map_err(|_| WorldError::EditRejected(EditRejection::RoadHeightOutOfRange))?;
        let direction = directions
            .get(position.saturating_sub(1))
            .copied()
            .ok_or_else(|| WorldError::InvalidEdit("road slope has no direction".into()))?;
        Ok(slope_corners(
            if previous < current {
                direction
            } else {
                direction.opposite()
            },
            low,
            high,
        ))
    } else {
        let height = i16::try_from(current)
            .map_err(|_| WorldError::EditRejected(EditRejection::RoadHeightOutOfRange))?;
        Ok([height; 4])
    }
}

struct SharedProfile {
    levels: Vec<Option<i32>>,
    start_entry: Option<i32>,
    bridges: BTreeSet<usize>,
    ground: BTreeSet<usize>,
}

fn shared_profile(
    request: RoadElevationRequest<'_>,
    planned: &[PlacedRoad],
) -> Result<Option<SharedProfile>, WorldError> {
    let mut by_tile = BTreeMap::<(i32, i32), Vec<PlacedRoad>>::new();
    for road in request.existing.iter().map(GlobalRoadPiece::placed) {
        by_tile.entry((road.x, road.z)).or_default().push(road);
    }
    let mut profile = SharedProfile {
        levels: vec![None; planned.len()],
        start_entry: None,
        bridges: BTreeSet::new(),
        ground: BTreeSet::new(),
    };
    let mut found = false;
    for (position, road) in planned.iter().enumerate() {
        let direction = position
            .checked_sub(1)
            .and_then(|previous| {
                Direction::between(request.path.tiles[previous], request.path.tiles[position])
            })
            .or_else(|| {
                request
                    .path
                    .tiles
                    .get(position + 1)
                    .and_then(|&next| Direction::between(request.path.tiles[position], next))
            });
        let Some(direction) = direction else {
            continue;
        };
        if !is_straight_piece(request.path, position) {
            continue;
        }
        for (dx, dz) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
            let (Some(x), Some(z)) = (road.x.checked_add(dx), road.z.checked_add(dz)) else {
                continue;
            };
            for other in by_tile.get(&(x, z)).into_iter().flatten() {
                let Some((_, heights)) = parallel_profiles(request.index, road, other)? else {
                    continue;
                };
                let [entry, exit] = match direction {
                    Direction::North | Direction::East => heights,
                    Direction::South | Direction::West => [heights[1], heights[0]],
                };
                if position == 0 {
                    if profile.start_entry.is_some_and(|height| height != entry) {
                        return Ok(None);
                    }
                    profile.start_entry = Some(entry);
                } else if profile.levels[position - 1].is_some_and(|height| height != entry) {
                    return Ok(None);
                } else {
                    profile.levels[position - 1] = Some(entry);
                }
                if profile.levels[position].is_some_and(|height| height != exit) {
                    return Ok(None);
                }
                profile.levels[position] = Some(exit);
                if other.flags & crate::constants::roads::BRIDGE_FLAG as u8 != 0 {
                    profile.bridges.insert(position);
                } else {
                    profile.ground.insert(position);
                }
                found = true;
            }
        }
    }
    Ok(found.then_some(profile))
}

fn fit_shared_profile(levels: &mut [i32], profile: &SharedProfile) -> bool {
    let mut fixed = profile.levels.clone();
    if let Some(entry) = profile.start_entry {
        if entry != levels[0] {
            return false;
        }
    } else {
        if fixed[0].is_some_and(|height| height != levels[0]) {
            return false;
        }
        fixed[0] = Some(levels[0]);
    }
    let last = levels.len() - 1;
    if fixed[last].is_some_and(|height| height != levels[last]) {
        return false;
    }
    fixed[last] = Some(levels[last]);
    let mut lower = fixed
        .iter()
        .map(|height| height.unwrap_or(i32::MIN / 2))
        .collect::<Vec<_>>();
    let mut upper = fixed
        .iter()
        .map(|height| height.unwrap_or(i32::MAX / 2))
        .collect::<Vec<_>>();
    let rise = crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE;
    for position in 1..levels.len() {
        lower[position] = lower[position].max(lower[position - 1] - rise);
        upper[position] = upper[position].min(upper[position - 1] + rise);
    }
    for position in (0..levels.len() - 1).rev() {
        lower[position] = lower[position].max(lower[position + 1] - rise);
        upper[position] = upper[position].min(upper[position + 1] + rise);
    }
    if lower.iter().zip(&upper).any(|(low, high)| low > high) {
        return false;
    }
    for (position, height) in levels.iter_mut().enumerate() {
        *height = (*height).clamp(lower[position], upper[position]);
    }
    true
}

pub(super) fn apply(
    request: RoadElevationRequest<'_>,
    planned: &mut [PlacedRoad],
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    allow_shared_profile: bool,
) -> Result<Result<RoadElevationPlan, RoadPreviewReason>, WorldError> {
    let can_follow_shared = allow_shared_profile
        && request
            .level_options
            .map_or(request.mode == RoadHeightMode::Follow, |options| {
                options.start_level == 0 && options.end_level == 0 && !options.constant_height
            });
    if can_follow_shared {
        if let Some(profile) = shared_profile(request, planned)? {
            let mut candidate = planned.to_vec();
            if let Ok(plan) = apply_profile(request, &mut candidate, chunks, Some(&profile))? {
                planned.clone_from_slice(&candidate);
                return Ok(Ok(plan));
            }
        }
    }
    apply_profile(request, planned, chunks, None)
}

fn apply_profile(
    request: RoadElevationRequest<'_>,
    planned: &mut [PlacedRoad],
    chunks: &BTreeMap<(i32, i32), ChunkData>,
    shared: Option<&SharedProfile>,
) -> Result<Result<RoadElevationPlan, RoadPreviewReason>, WorldError> {
    let RoadElevationRequest {
        index,
        profile,
        path,
        existing,
        mode,
        level,
        level_options,
        companion_path,
    } = request;
    let samples = path
        .tiles
        .iter()
        .map(|&tile| sample(chunks, tile))
        .collect::<Result<Vec<_>, _>>()?;
    let companion_samples = companion_path
        .map(|companion| {
            let companion_axes = companion
                .tiles
                .iter()
                .enumerate()
                .filter_map(|(position, &tile)| {
                    straight_direction(companion, position).map(|direction| {
                        (
                            tile,
                            matches!(direction, Direction::North | Direction::South),
                        )
                    })
                })
                .collect::<BTreeMap<_, _>>();
            path.tiles
                .iter()
                .enumerate()
                .map(|(position, &(x, z))| {
                    let Some(direction) = straight_direction(path, position) else {
                        return Ok(samples[position]);
                    };
                    let vertical = matches!(direction, Direction::North | Direction::South);
                    let offsets = if vertical {
                        [(-1, 0), (1, 0)]
                    } else {
                        [(0, -1), (0, 1)]
                    };
                    let matching = offsets.into_iter().find_map(|(dx, dz)| {
                        let tile = (x.checked_add(dx)?, z.checked_add(dz)?);
                        (companion_axes.get(&tile) == Some(&vertical)).then_some(tile)
                    });
                    match matching {
                        Some(tile) => sample(chunks, tile),
                        None => Ok(samples[position]),
                    }
                })
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let levels = match level_options {
        Some(options)
            if options.start_level == 0
                && options.end_level == 0
                && !options.constant_height
                && samples.iter().any(|sample| sample.water) =>
        {
            tile_height_profile(&samples, RoadHeightMode::Follow, 0)
        }
        Some(options) => tile_height_profile_levels(&samples, path, options),
        None => tile_height_profile(&samples, mode, level),
    };
    let mut levels = match levels {
        Ok(levels) => levels,
        Err(code) => {
            return Ok(Err(RoadPreviewReason {
                code,
                tiles: path.tiles.clone(),
            }));
        }
    };

    if let Some(companion) = &companion_samples {
        let other_levels = match tile_height_profile(companion, RoadHeightMode::Follow, 0) {
            Ok(levels) => levels,
            Err(code) => {
                return Ok(Err(RoadPreviewReason {
                    code,
                    tiles: path.tiles.clone(),
                }));
            }
        };
        for (height, other) in levels.iter_mut().zip(other_levels) {
            *height = (*height).max(other);
        }
    }
    let follows_ground = level_options.map_or(mode == RoadHeightMode::Follow, |options| {
        options.start_level == 0 && options.end_level == 0 && !options.constant_height
    });
    let raised_diagonals = if profile == "ramp" {
        uneven_diagonal_runs(index, path, planned, chunks)?
    } else {
        Vec::new()
    };
    let forced_bridges = raised_diagonals
        .iter()
        .flat_map(|run| run.positions.iter().copied())
        .collect::<BTreeSet<_>>();
    let automatic_bridge = (samples
        .iter()
        .chain(companion_samples.iter().flatten())
        .any(|sample| sample.water)
        || !raised_diagonals.is_empty())
        && follows_ground;
    let ground_levels = automatic_bridge.then(|| ground_height_profile(&samples));
    if automatic_bridge {
        let mut road_heights = BTreeMap::<(i32, i32), Vec<i32>>::new();
        let path_tiles = path.tiles.iter().copied().collect::<BTreeSet<_>>();
        for piece in existing {
            let road = piece.placed();
            let (_, high) = road_height_range(index, &road)?;
            for tile in footprint(index, &road)? {
                if path_tiles.contains(&tile) {
                    road_heights.entry(tile).or_default().push(high);
                }
            }
        }
        loop {
            let mut changed = false;
            for position in 0..levels.len() {
                let previous = position.saturating_sub(1);
                let natural = ground_levels.as_ref().expect("automatic bridge profile");
                let elevated = samples[position].water
                    || forced_bridges.contains(&position)
                    || companion_samples
                        .as_ref()
                        .is_some_and(|samples| samples[position].water)
                    || levels[position] > natural[position]
                    || levels[previous] > natural[previous];
                if elevated {
                    if position == 0 {
                        let ground = std::iter::once(&samples[position])
                            .chain(companion_samples.iter().map(|samples| &samples[position]))
                            .flat_map(|sample| sample.corners)
                            .map(i32::from)
                            .max()
                            .expect("four corners");
                        if levels[position] < ground {
                            levels[position] = ground;
                            changed = true;
                        }
                    } else {
                        let direction =
                            Direction::between(path.tiles[previous], path.tiles[position])
                                .ok_or_else(|| {
                                    WorldError::InvalidEdit(
                                        "road elevation path is not axis-aligned".into(),
                                    )
                                })?;
                        let ends = slope_corners(direction, 0, 1);
                        for end in 0..=1 {
                            let ground = std::iter::once(&samples[position])
                                .chain(companion_samples.iter().map(|samples| &samples[position]))
                                .flat_map(|sample| sample.corners.into_iter().zip(ends))
                                .filter(|(_, side)| *side == end)
                                .map(|(height, _)| i32::from(height))
                                .max()
                                .expect("road end has two corners");
                            let index = if end == 0 { previous } else { position };
                            if levels[index] < ground {
                                levels[index] = ground;
                                changed = true;
                            }
                        }
                    }
                }
                let high = levels[position].max(levels[previous]);
                let lower = road_heights
                    .get(&path.tiles[position])
                    .into_iter()
                    .flatten()
                    .copied()
                    .filter(|&height| height < high)
                    .max();
                if let Some(lower) = lower.filter(|_| elevated) {
                    let clearance = lower + crate::constants::roads::BRIDGE_CLEARANCE_STEPS;
                    for index in [previous, position] {
                        if levels[index] < clearance {
                            levels[index] = clearance;
                            changed = true;
                        }
                    }
                }
            }
            // A raised diagonal is a flat deck: slopes stay on the straight pieces around it.
            for run in &raised_diagonals {
                let deck = run
                    .level_positions()
                    .map(|position| levels[position])
                    .fold(run.deck, i32::max);
                for position in run.level_positions() {
                    if levels[position] < deck {
                        levels[position] = deck;
                        changed = true;
                    }
                }
            }
            if !changed {
                break;
            }
            let rise = crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE;
            for position in 1..levels.len() {
                levels[position] = levels[position].max(levels[position - 1] - rise);
            }
            for position in (0..levels.len() - 1).rev() {
                levels[position] = levels[position].max(levels[position + 1] - rise);
            }
        }
        let first = samples.first().expect("non-empty samples");
        let last = samples.last().expect("non-empty samples");
        let companion_first = companion_samples.as_ref().map(|samples| &samples[0]);
        let companion_last = companion_samples
            .as_ref()
            .map(|samples| &samples[samples.len() - 1]);
        let first_height =
            companion_first.map_or(first.height, |other| first.height.max(other.height));
        let last_height = companion_last.map_or(last.height, |other| last.height.max(other.height));
        if (!first.water
            && companion_first.is_none_or(|other| !other.water)
            && levels[0] != first_height)
            || (!last.water
                && companion_last.is_none_or(|other| !other.water)
                && levels[levels.len() - 1] != last_height)
        {
            return Ok(Err(RoadPreviewReason {
                code: "grade_too_steep",
                tiles: path.tiles.clone(),
            }));
        }
    } else {
        for run in &raised_diagonals {
            let deck_position = run.entry.unwrap_or(run.positions[0]);
            let deck = levels[deck_position];
            for position in run.level_positions() {
                levels[position] = deck;
            }
        }
    }

    let mut directions = Vec::with_capacity(path.tiles.len().saturating_sub(1));
    for pair in path.tiles.windows(2) {
        directions.push(Direction::between(pair[0], pair[1]).ok_or_else(|| {
            WorldError::InvalidEdit("road elevation path is not axis-aligned".into())
        })?);
    }
    let straight = directions
        .first()
        .is_none_or(|first| directions.iter().all(|direction| direction == first));
    if !straight
        && level_options.is_none()
        && mode == RoadHeightMode::Follow
        && raised_diagonals.is_empty()
        && samples
            .iter()
            .chain(companion_samples.iter().flatten())
            .all(|sample| !sample.water)
    {
        let min_height = samples
            .iter()
            .chain(companion_samples.iter().flatten())
            .map(|sample| sample.height)
            .min()
            .unwrap_or(0);
        let max_height = samples
            .iter()
            .chain(companion_samples.iter().flatten())
            .map(|sample| sample.height)
            .max()
            .unwrap_or(0);
        if max_height - min_height <= crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE {
            levels.fill(max_height);
        }
    }
    if let Some(shared) = shared {
        if !fit_shared_profile(&mut levels, shared) {
            return Ok(Err(RoadPreviewReason {
                code: "parallel_height_mismatch",
                tiles: path.tiles.clone(),
            }));
        }
    }
    let explicit_ramp = level_options
        .filter(|options| !options.constant_height && options.start_level != options.end_level)
        .map(|options| {
            let length = ((options.end_level - options.start_level).abs()
                * crate::constants::terrain::BRIDGE_LEVEL_STEPS) as usize;
            let start = levels.len() - 2 - length;
            (start + 1)..=(start + length)
        });
    let start_entry = shared.and_then(|profile| profile.start_entry);
    let previous_at = |position: usize| {
        position
            .checked_sub(1)
            .map(|previous| levels[previous])
            .or(start_entry.filter(|_| position == 0))
    };
    let mut bridge_indices = BTreeSet::new();
    for position in 0..planned.len() {
        let previous = previous_at(position);
        let deck = previous.map_or(levels[position], |height| height.min(levels[position]));
        let delta = deck - samples[position].height;
        if delta < -crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE {
            return Ok(Err(RoadPreviewReason {
                code: "terrain_above_road",
                tiles: vec![path.tiles[position]],
            }));
        }
        if samples[position].water {
            let water_height = i32::from(
                *samples[position]
                    .corners
                    .iter()
                    .max()
                    .expect("four corners"),
            );
            if deck < water_height + crate::constants::roads::BRIDGE_CLEARANCE_STEPS {
                return Ok(Err(RoadPreviewReason {
                    code: "insufficient_bridge_clearance",
                    tiles: vec![path.tiles[position]],
                }));
            }
        }
        let elevated_slope = previous.is_some_and(|height| {
            if height == levels[position] {
                return false;
            }
            if let Some(ground_levels) = &ground_levels {
                levels[position] > ground_levels[position]
                    || height > ground_levels[position.saturating_sub(1)]
            } else if level_options.is_none() && mode == RoadHeightMode::Follow {
                false
            } else {
                levels[position] > samples[position].height
                    || height > samples[position.saturating_sub(1)].height
            }
        });
        let automatic_elevation = ground_levels.as_ref().is_some_and(|natural| {
            levels[position] > natural[position]
                || previous.is_some_and(|height| height > natural[position.saturating_sub(1)])
        });
        let mut bridge = delta >= crate::constants::terrain::BRIDGE_LEVEL_STEPS
            || samples[position].water
            || forced_bridges.contains(&position)
            || elevated_slope
            || automatic_elevation
            || shared.is_some_and(|profile| profile.bridges.contains(&position))
            || explicit_ramp
                .as_ref()
                .is_some_and(|indices| indices.contains(&position));
        if shared.is_some_and(|profile| {
            profile.ground.contains(&position) && !profile.bridges.contains(&position)
        }) && !samples[position].water
            && !forced_bridges.contains(&position)
        {
            let surface = road_surface_corners(previous, levels[position], position, &directions)?;
            if samples[position]
                .corners
                .iter()
                .zip(surface)
                .all(|(&ground, height)| {
                    (i32::from(ground) - i32::from(height)).abs()
                        <= crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE
                })
            {
                bridge = false;
            }
        }
        if bridge {
            bridge_indices.insert(position);
        }
    }
    // Ramps keep their 45° diagonals on bridge decks; slopes still need straight pieces.
    let diagonal_bridges = profile == "ramp";
    let has_unsupported_bridge = !diagonal_bridges
        && bridge_indices
            .iter()
            .any(|&position| touches_diagonal_edge(path, position));
    let has_unsupported_slope =
        start_entry.is_some_and(|entry| entry != levels[0] && !is_straight_piece(path, 0))
            || levels.windows(2).enumerate().any(|(position, pair)| {
                pair[0] != pair[1] && !is_straight_piece(path, position + 1)
            });
    if has_unsupported_bridge || has_unsupported_slope {
        return Ok(Err(RoadPreviewReason {
            code: "unsupported_piece",
            tiles: path.tiles.clone(),
        }));
    }

    let one_way = road_profile(profile)
        .ok_or_else(|| WorldError::InvalidEdit(format!("unknown road profile {profile}")))?
        .backward_lanes
        == 0;
    let mut terrain_targets = Vec::new();
    for position in 0..planned.len() {
        let mut road = planned[position].clone();
        let previous = previous_at(position);
        if let Some(previous) = previous.filter(|&height| height != levels[position]) {
            let direction = directions[position.saturating_sub(1)];
            let candidates = variants(
                index,
                profile,
                "slope",
                path.tiles[position],
                direction.opposite(),
                direction,
                one_way,
            )?;
            let expected = levels[position] - previous;
            let mut selected = None;
            for mut candidate in candidates {
                let shape = definition(index, &candidate)?;
                let entry_side = direction.opposite().side();
                let exit_side = direction.side();
                let Some(entry) = shape
                    .connectors
                    .iter()
                    .find(|connector| connector.side == entry_side)
                else {
                    continue;
                };
                let Some(exit) = shape
                    .connectors
                    .iter()
                    .find(|connector| connector.side == exit_side)
                else {
                    continue;
                };
                if exit.height_steps - entry.height_steps != expected {
                    continue;
                }
                let base = previous - entry.height_steps;
                let Ok(base) = i16::try_from(base) else {
                    return Err(WorldError::EditRejected(
                        EditRejection::RoadHeightOutOfRange,
                    ));
                };
                candidate.base_height = base;
                selected = Some(candidate);
                break;
            }
            let Some(slope) = selected else {
                return Ok(Err(RoadPreviewReason {
                    code: "grade_too_steep",
                    tiles: vec![path.tiles[position]],
                }));
            };
            road = slope;
        } else {
            let Ok(height) = i16::try_from(levels[position]) else {
                return Err(WorldError::EditRejected(
                    EditRejection::RoadHeightOutOfRange,
                ));
            };
            road.base_height = height;
        }

        let deck = previous.map_or(levels[position], |height| height.min(levels[position]));
        let delta = deck - samples[position].height;
        if bridge_indices.contains(&position) {
            let surface = road_surface_corners(previous, levels[position], position, &directions)?;
            if samples[position]
                .corners
                .iter()
                .zip(surface)
                .any(|(&ground, road_height)| ground > road_height)
            {
                return Ok(Err(RoadPreviewReason {
                    code: "terrain_above_road",
                    tiles: vec![path.tiles[position]],
                }));
            }
            road.flags |= crate::constants::roads::BRIDGE_FLAG as u8;
        } else {
            road.flags &= !(crate::constants::roads::BRIDGE_FLAG as u8);
        }

        if delta <= crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE
            && !bridge_indices.contains(&position)
        {
            let before = samples[position].corners;
            let after = road_surface_corners(previous, levels[position], position, &directions)?;
            if before != after {
                terrain_targets.push((path.tiles[position], after));
            }
        }
        planned[position] = road;
    }

    let bridges = bridge_runs(&bridge_indices, &path.tiles, planned, index)?;
    Ok(Ok(RoadElevationPlan {
        terrain_targets,
        terrain_changes: Vec::new(),
        bridges,
        used_shared_profile: shared.is_some(),
    }))
}

fn touches_diagonal_edge(path: &ExpandedPath, position: usize) -> bool {
    (position > 0 && path.diagonal_edges[position - 1])
        || path.diagonal_edges.get(position).copied().unwrap_or(false)
}

/// Diagonal stretch of a ramp that cannot lie on the ground and is raised as a flat bridge deck.
struct RaisedDiagonal {
    positions: Vec<usize>,
    /// The straight piece before the diagonal: a slope cannot sit on the transition piece.
    entry: Option<usize>,
    deck: i32,
}

impl RaisedDiagonal {
    fn level_positions(&self) -> impl Iterator<Item = usize> + '_ {
        self.entry.into_iter().chain(self.positions.iter().copied())
    }
}

fn uneven_diagonal_runs(
    index: &CatalogIndex,
    path: &ExpandedPath,
    planned: &[PlacedRoad],
    chunks: &BTreeMap<(i32, i32), ChunkData>,
) -> Result<Vec<RaisedDiagonal>, WorldError> {
    let mut runs = Vec::new();
    let mut position = 0;
    while position < planned.len() {
        if !touches_diagonal_edge(path, position) {
            position += 1;
            continue;
        }
        let start = position;
        while position < planned.len() && touches_diagonal_edge(path, position) {
            position += 1;
        }
        let mut tiles = BTreeSet::new();
        for road in &planned[start..position] {
            tiles.extend(footprint(index, road)?);
        }
        tiles.extend(path.tiles[start..position].iter().copied());
        let mut heights = BTreeSet::new();
        let mut water = false;
        let mut deck = i32::MIN;
        for &tile in &tiles {
            let sample = sample(chunks, tile)?;
            water |= sample.water;
            heights.extend(sample.corners);
            deck = deck.max(i32::from(
                *sample.corners.iter().max().expect("four corners"),
            ));
        }
        if water || heights.len() > 1 {
            runs.push(RaisedDiagonal {
                positions: (start..position).collect(),
                entry: start.checked_sub(1),
                deck,
            });
        }
    }
    Ok(runs)
}

fn is_straight_piece(path: &ExpandedPath, position: usize) -> bool {
    let before_diagonal = position > 0 && path.diagonal_edges[position - 1];
    let after_diagonal = path.diagonal_edges.get(position).copied().unwrap_or(false);
    if before_diagonal || after_diagonal {
        return false;
    }
    let incoming = position
        .checked_sub(1)
        .and_then(|previous| Direction::between(path.tiles[previous], path.tiles[position]));
    let outgoing = path
        .tiles
        .get(position + 1)
        .and_then(|&next| Direction::between(path.tiles[position], next));
    match (incoming, outgoing) {
        (Some(incoming), Some(outgoing)) => incoming == outgoing,
        _ => true,
    }
}

fn straight_direction(path: &ExpandedPath, position: usize) -> Option<Direction> {
    if !is_straight_piece(path, position) {
        return None;
    }
    position
        .checked_sub(1)
        .and_then(|previous| Direction::between(path.tiles[previous], path.tiles[position]))
        .or_else(|| {
            path.tiles
                .get(position + 1)
                .and_then(|&next| Direction::between(path.tiles[position], next))
        })
}

fn bridge_runs(
    bridge_indices: &BTreeSet<usize>,
    tiles: &[(i32, i32)],
    planned: &[PlacedRoad],
    index: &CatalogIndex,
) -> Result<Vec<BridgeRun>, WorldError> {
    let mut runs = Vec::new();
    let mut start = None;
    let mut previous = 0;
    for &position in bridge_indices {
        if start.is_some() && position != previous + 1 {
            runs.push((start.expect("bridge run has a start"), previous));
            start = None;
        }
        start.get_or_insert(position);
        previous = position;
    }
    if let Some(start) = start {
        runs.push((start, previous));
    }
    runs.into_iter()
        .map(|(start, end)| {
            let mut pier_indices = Vec::new();
            for position in start..=end {
                let slope = definition(index, &planned[position])?.shape == "slope";
                let station = position > start
                    && position < end
                    && super::super::bridge::is_piece_pier_station(
                        definition(index, &planned[position])?,
                        tiles[position],
                        (
                            tiles[position].0 - tiles[position - 1].0,
                            tiles[position].1 - tiles[position - 1].1,
                        ),
                    );
                if slope || station {
                    pier_indices.push(position);
                }
            }
            Ok(BridgeRun {
                tile_indices: (start..=end).collect(),
                pier_indices,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn samples(heights: &[i32]) -> Vec<TerrainSample> {
        heights
            .iter()
            .map(|&height| TerrainSample {
                height,
                corners: [height as i16; 4],
                water: false,
            })
            .collect()
    }

    fn path(tiles: &[(i32, i32)]) -> ExpandedPath {
        ExpandedPath {
            tiles: tiles.to_vec(),
            diagonal_edges: vec![false; tiles.len().saturating_sub(1)],
            diagonal_transitions: vec![false; tiles.len()],
        }
    }

    #[test]
    fn level_offsets_follow_terrain_or_hold_the_start_height() {
        let terrain = samples(&[0, 1, 2, 1]);
        let route = path(&[(0, 0), (1, 0), (2, 0), (3, 0)]);
        assert_eq!(
            tile_height_profile_levels(
                &terrain,
                &route,
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: false,
                    join: true,
                },
            ),
            Ok(vec![0, 1, 2, 1]),
        );
        assert_eq!(
            tile_height_profile_levels(
                &terrain,
                &route,
                RoadLevelOptions {
                    start_level: 2,
                    end_level: 2,
                    constant_height: false,
                    join: true,
                },
            ),
            Ok(vec![4, 5, 6, 5]),
        );
        assert_eq!(
            tile_height_profile_levels(
                &terrain,
                &route,
                RoadLevelOptions {
                    start_level: 2,
                    end_level: 2,
                    constant_height: true,
                    join: true,
                },
            ),
            Ok(vec![4, 4, 4, 4]),
        );
    }

    #[test]
    fn follow_mode_allows_bridges_to_reach_water_boundaries() {
        let mut terrain = samples(&[0, 0, 0]);
        terrain[0].water = true;
        terrain[2].water = true;
        let heights = tile_height_profile(&terrain, RoadHeightMode::Follow, 0).unwrap();
        assert_eq!(
            heights,
            vec![crate::constants::roads::BRIDGE_CLEARANCE_STEPS; 3]
        );
    }

    #[test]
    fn follow_mode_raises_only_the_missing_step_at_a_high_bank() {
        let mut terrain = samples(&[1, 1, 0, 1, 1]);
        terrain[2].water = true;
        assert_eq!(
            tile_height_profile(&terrain, RoadHeightMode::Follow, 0),
            Ok(vec![1, 2, 2, 1, 1])
        );
    }

    #[test]
    fn end_ramps_require_a_long_enough_straight_and_preserve_grade() {
        let flat = samples(&[0; 6]);
        let straight = path(&[(0, 0), (1, 0), (2, 0), (3, 0), (4, 0), (5, 0)]);
        assert_eq!(
            tile_height_profile_levels(
                &flat,
                &straight,
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 2,
                    constant_height: false,
                    join: true,
                },
            ),
            Ok(vec![0, 1, 2, 3, 4, 4]),
        );
        assert_eq!(
            tile_height_profile_levels(
                &samples(&[0; 5]),
                &path(&[(0, 0), (1, 0), (2, 0), (3, 0), (4, 0)]),
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 2,
                    constant_height: false,
                    join: true,
                },
            ),
            Err("ramp_too_short"),
        );
        assert_eq!(
            tile_height_profile_levels(
                &flat,
                &path(&[(0, 0), (1, 0), (1, 1), (1, 2), (1, 3), (1, 4)]),
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 2,
                    constant_height: false,
                    join: true,
                },
            ),
            Err("ramp_not_straight"),
        );
        assert_eq!(
            tile_height_profile_levels(
                &flat,
                &straight,
                RoadLevelOptions {
                    start_level: 2,
                    end_level: 0,
                    constant_height: false,
                    join: true,
                },
            ),
            Ok(vec![4, 3, 2, 1, 0, 0]),
        );
        assert_eq!(
            tile_height_profile_levels(
                &samples(&[0, 2]),
                &path(&[(0, 0), (1, 0)]),
                RoadLevelOptions {
                    start_level: 0,
                    end_level: 0,
                    constant_height: false,
                    join: true,
                },
            ),
            Err("grade_too_steep"),
        );
    }
}
