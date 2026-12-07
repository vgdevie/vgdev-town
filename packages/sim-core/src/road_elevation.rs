use super::*;
use world_format::ChunkData;

pub(super) struct RoadElevationPlan {
    pub terrain_targets: Vec<((i32, i32), [i16; 4])>,
    pub terrain_changes: Vec<serde_json::Value>,
    pub bridges: Vec<BridgeRun>,
}

pub(super) struct BridgeRun {
    pub tile_indices: Vec<usize>,
    pub pier_indices: Vec<usize>,
}

pub(super) struct RoadElevationRequest<'a> {
    pub index: &'a CatalogIndex,
    pub profile: &'a str,
    pub path: &'a ExpandedPath,
    pub existing: &'a [GlobalRoadPiece],
    pub mode: RoadHeightMode,
    pub level: i32,
    pub level_options: Option<RoadLevelOptions>,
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

pub(super) fn apply(
    request: RoadElevationRequest<'_>,
    planned: &mut [PlacedRoad],
    chunks: &BTreeMap<(i32, i32), ChunkData>,
) -> Result<Result<RoadElevationPlan, RoadPreviewReason>, WorldError> {
    let RoadElevationRequest {
        index,
        profile,
        path,
        existing,
        mode,
        level,
        level_options,
    } = request;
    let samples = path
        .tiles
        .iter()
        .map(|&tile| sample(chunks, tile))
        .collect::<Result<Vec<_>, _>>()?;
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

    let automatic_bridge = samples.iter().any(|sample| sample.water)
        && level_options.map_or(mode == RoadHeightMode::Follow, |options| {
            options.start_level == 0 && options.end_level == 0 && !options.constant_height
        });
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
                    || levels[position] > natural[position]
                    || levels[previous] > natural[previous];
                if elevated {
                    if position == 0 {
                        let ground = i32::from(
                            *samples[position]
                                .corners
                                .iter()
                                .max()
                                .expect("four corners"),
                        );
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
                            let ground = samples[position]
                                .corners
                                .iter()
                                .zip(ends)
                                .filter(|(_, side)| *side == end)
                                .map(|(&height, _)| i32::from(height))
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
        if (!first.water && levels[0] != first.height)
            || (!last.water && levels[levels.len() - 1] != last.height)
        {
            return Ok(Err(RoadPreviewReason {
                code: "grade_too_steep",
                tiles: path.tiles.clone(),
            }));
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
        && samples.iter().all(|sample| !sample.water)
    {
        let min_height = samples
            .iter()
            .map(|sample| sample.height)
            .min()
            .unwrap_or(0);
        let max_height = samples
            .iter()
            .map(|sample| sample.height)
            .max()
            .unwrap_or(0);
        if max_height - min_height <= crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE {
            levels.fill(max_height);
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
    let mut bridge_indices = BTreeSet::new();
    for position in 0..planned.len() {
        let previous = position.checked_sub(1).map(|p| levels[p]);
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
                levels[position] > ground_levels[position] || height > ground_levels[position - 1]
            } else if level_options.is_none() && mode == RoadHeightMode::Follow {
                false
            } else {
                levels[position] > samples[position].height || height > samples[position - 1].height
            }
        });
        let automatic_elevation = ground_levels.as_ref().is_some_and(|natural| {
            levels[position] > natural[position]
                || previous.is_some_and(|height| height > natural[position - 1])
        });
        let bridge = delta >= crate::constants::terrain::BRIDGE_LEVEL_STEPS
            || samples[position].water
            || elevated_slope
            || automatic_elevation
            || explicit_ramp
                .as_ref()
                .is_some_and(|indices| indices.contains(&position));
        if bridge {
            bridge_indices.insert(position);
        }
    }
    let has_unsupported_bridge = bridge_indices
        .iter()
        .any(|&position| !is_straight_piece(path, position));
    let has_unsupported_slope = levels
        .windows(2)
        .enumerate()
        .any(|(position, pair)| pair[0] != pair[1] && !is_straight_piece(path, position + 1));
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
        let previous = position.checked_sub(1).map(|p| levels[p]);
        if let Some(previous) = previous.filter(|&height| height != levels[position]) {
            let direction = directions[position - 1];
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

        let previous = position.checked_sub(1).map(|p| levels[p]);
        let deck = previous.map_or(levels[position], |height| height.min(levels[position]));
        let delta = deck - samples[position].height;
        if bridge_indices.contains(&position) {
            let surface = if let Some(previous) =
                previous.filter(|&height| height != levels[position])
            {
                let low = i16::try_from(previous.min(levels[position]))
                    .map_err(|_| WorldError::EditRejected(EditRejection::RoadHeightOutOfRange))?;
                let high = i16::try_from(previous.max(levels[position]))
                    .map_err(|_| WorldError::EditRejected(EditRejection::RoadHeightOutOfRange))?;
                let direction = directions[position - 1];
                slope_corners(
                    if previous < levels[position] {
                        direction
                    } else {
                        direction.opposite()
                    },
                    low,
                    high,
                )
            } else {
                [road.base_height; 4]
            };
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
            let after =
                if let Some(previous) = previous.filter(|&height| height != levels[position]) {
                    let low = i16::try_from(previous.min(levels[position])).map_err(|_| {
                        WorldError::EditRejected(EditRejection::TerrainHeightOutOfRange)
                    })?;
                    let high = i16::try_from(previous.max(levels[position])).map_err(|_| {
                        WorldError::EditRejected(EditRejection::TerrainHeightOutOfRange)
                    })?;
                    let direction = directions[position - 1];
                    slope_corners(
                        if previous < levels[position] {
                            direction
                        } else {
                            direction.opposite()
                        },
                        low,
                        high,
                    )
                } else {
                    let height = i16::try_from(levels[position]).map_err(|_| {
                        WorldError::EditRejected(EditRejection::TerrainHeightOutOfRange)
                    })?;
                    [height; 4]
                };
            if before != after {
                terrain_targets.push((path.tiles[position], after));
            }
        }
        planned[position] = road;
    }

    let bridges = bridge_runs(&bridge_indices, &path.tiles);
    Ok(Ok(RoadElevationPlan {
        terrain_targets,
        terrain_changes: Vec::new(),
        bridges,
    }))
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

fn bridge_runs(bridge_indices: &BTreeSet<usize>, tiles: &[(i32, i32)]) -> Vec<BridgeRun> {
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
        .map(|(start, end)| BridgeRun {
            tile_indices: (start..=end).collect(),
            pier_indices: (start + 1..end)
                .filter(|&position| {
                    let tile = tiles[position];
                    let previous = tiles[position - 1];
                    super::super::bridge::is_pier_station(
                        tile,
                        (tile.0 - previous.0, tile.1 - previous.1),
                    )
                })
                .collect(),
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
