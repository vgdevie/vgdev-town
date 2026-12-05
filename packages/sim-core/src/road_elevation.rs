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
    pub mode: RoadHeightMode,
    pub level: i32,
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
            for (height, sample) in heights.iter_mut().zip(samples) {
                *height = sample.height;
            }
            for (position, sample) in samples.iter().enumerate() {
                if sample.water {
                    let clearance = sample.height + crate::constants::roads::BRIDGE_CLEARANCE_STEPS;
                    let start = position.saturating_sub(1);
                    let end = (position + 1).min(heights.len() - 1);
                    for height in &mut heights[start..=end] {
                        *height = (*height).max(clearance);
                    }
                }
            }
            for _ in 0..heights.len() {
                for position in 1..heights.len() {
                    if position + 1 < heights.len() {
                        heights[position] = heights[position].clamp(
                            heights[position - 1]
                                - crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                            heights[position - 1]
                                + crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                        );
                    }
                }
                for position in (0..heights.len().saturating_sub(1)).rev() {
                    if position > 0 {
                        heights[position] = heights[position].clamp(
                            heights[position + 1]
                                - crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                            heights[position + 1]
                                + crate::constants::terrain::MAX_ROAD_RISE_STEPS_PER_TILE,
                        );
                    }
                }
            }
            for (position, sample) in samples.iter().enumerate() {
                if sample.water {
                    let clearance = sample.height + crate::constants::roads::BRIDGE_CLEARANCE_STEPS;
                    let start = position.saturating_sub(1);
                    let end = (position + 1).min(heights.len() - 1);
                    for height in &mut heights[start..=end] {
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
            if heights.first() != Some(&first.height) || heights.last() != Some(&last.height) {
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
            && heights[position] < sample.height + crate::constants::roads::BRIDGE_CLEARANCE_STEPS
        {
            return Err("insufficient_bridge_clearance");
        }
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
        mode,
        level,
    } = request;
    let samples = path
        .tiles
        .iter()
        .map(|&tile| sample(chunks, tile))
        .collect::<Result<Vec<_>, _>>()?;
    let levels = match tile_height_profile(&samples, mode, level) {
        Ok(levels) => levels,
        Err(code) => {
            return Ok(Err(RoadPreviewReason {
                code,
                tiles: path.tiles.clone(),
            }));
        }
    };

    let mut directions = Vec::with_capacity(path.tiles.len().saturating_sub(1));
    for pair in path.tiles.windows(2) {
        directions.push(Direction::between(pair[0], pair[1]).ok_or_else(|| {
            WorldError::InvalidEdit("road elevation path is not axis-aligned".into())
        })?);
    }
    let straight = directions
        .first()
        .is_none_or(|first| directions.iter().all(|direction| direction == first));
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
        let bridge =
            delta >= crate::constants::terrain::BRIDGE_LEVEL_STEPS || samples[position].water;
        if bridge {
            bridge_indices.insert(position);
        }
    }
    if !straight && (!bridge_indices.is_empty() || levels.windows(2).any(|pair| pair[0] != pair[1]))
    {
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
