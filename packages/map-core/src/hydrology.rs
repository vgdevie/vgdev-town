use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::mem::size_of;

use crate::constants::map_generator;

const SINK: u8 = 8;
const NO_LIMIT: i16 = i16::MAX;
const DIRECTIONS: [(i32, i32); 8] = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
];

#[derive(Clone, Debug)]
pub(crate) struct Hydrology {
    origin_x: i32,
    origin_z: i32,
    width: usize,
    height: usize,
    /// Reuse the flood's tile-centre sea/lake samples when generating chunk halos.
    base_water: Vec<u8>,
    river_mask: Vec<u8>,
    /// Water level of river tiles and the highest allowed ground of bank tiles, in height steps.
    height_limits: Vec<i16>,
    #[cfg(test)]
    peak_working_bytes: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum HydrologyError {
    InvalidDimensions,
    MapTooLarge,
    Allocation,
    AccumulationOverflow,
}

impl std::fmt::Display for HydrologyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidDimensions => write!(f, "invalid hydrology map dimensions"),
            Self::MapTooLarge => write!(f, "hydrology map exceeds its configured memory limit"),
            Self::Allocation => write!(f, "unable to allocate hydrology working buffers"),
            Self::AccumulationOverflow => write!(f, "flow accumulation overflow"),
        }
    }
}

impl std::error::Error for HydrologyError {}

struct FlowFields {
    base_water: Vec<u8>,
    directions: Vec<u8>,
    accumulation: Vec<u32>,
    /// Channel water level in height steps; meaningful only on river tiles.
    levels: Vec<i32>,
    mouths: Vec<(usize, u8)>,
    /// Tiles that drain into one of the selected river mouths; `None` keeps every river.
    selected_basins: Option<Vec<u8>>,
    #[cfg(test)]
    peak_working_bytes: usize,
}

#[derive(Clone, Copy)]
pub(crate) struct Grid {
    pub(crate) origin_x: i32,
    pub(crate) origin_z: i32,
    pub(crate) width: usize,
    pub(crate) height: usize,
}

#[derive(Clone, Copy)]
pub(crate) struct Parameters {
    pub(crate) threshold_fraction: f64,
    pub(crate) width_scale: f64,
    /// Depth of the channel below the ground.
    pub(crate) incision_steps: f64,
    /// Number of river systems kept by mouth flow; zero keeps all of them.
    pub(crate) river_count: u32,
    pub(crate) mouth_width_multiplier: f64,
    pub(crate) mouth_fork_chance: f64,
    pub(crate) seed: u64,
    pub(crate) minimum_land_component_tiles: u32,
}

impl Hydrology {
    pub(crate) fn build<Height, Bias, IsWater>(
        grid: Grid,
        parameters: Parameters,
        ground_substeps: Height,
        routing_bias_substeps: Bias,
        is_base_water: IsWater,
    ) -> Result<Self, HydrologyError>
    where
        Height: Fn(i32, i32) -> i32,
        Bias: Fn(i32, i32) -> i32,
        IsWater: Fn(i32, i32) -> bool,
    {
        if grid.width == 0 || grid.height == 0 {
            return Err(HydrologyError::InvalidDimensions);
        }
        if grid.width > map_generator::HYDROLOGY_MAX_MAP_SIDE_TILES as usize
            || grid.height > map_generator::HYDROLOGY_MAX_MAP_SIDE_TILES as usize
        {
            return Err(HydrologyError::MapTooLarge);
        }
        let tile_count = grid
            .width
            .checked_mul(grid.height)
            .ok_or(HydrologyError::InvalidDimensions)?;
        let bitset_len = tile_count.div_ceil(u8::BITS as usize);
        let estimated_peak = tile_count
            .checked_mul(
                size_of::<i32>()
                    + size_of::<u8>() * 2
                    + size_of::<u32>() * 2
                    + size_of::<Reverse<(i32, u32)>>(),
            )
            .and_then(|bytes| bytes.checked_add(bitset_len * 2))
            .ok_or(HydrologyError::MapTooLarge)?;
        if estimated_peak > map_generator::HYDROLOGY_MAX_WORKING_BYTES as usize {
            return Err(HydrologyError::MapTooLarge);
        }

        let threshold = (parameters.threshold_fraction
            * f64::from(map_generator::REFERENCE_MAP_SIDE_TILES)
            * f64::from(map_generator::HYDROLOGY_ACCUMULATION_THRESHOLD_SCALE))
        .ceil()
        .max(f64::from(
            map_generator::HYDROLOGY_MINIMUM_ACCUMULATION_TILES,
        )) as u32;
        let incision = parameters.incision_steps.floor().clamp(
            0.0,
            f64::from(map_generator::HYDROLOGY_MAX_EROSION_STRENGTH_STEPS),
        ) as i32;
        let flow = build_flow_fields(
            grid,
            ground_substeps,
            routing_bias_substeps,
            is_base_water,
            threshold,
            parameters.river_count,
            incision,
        )?;
        let FlowFields {
            base_water,
            directions,
            accumulation,
            levels,
            mouths,
            selected_basins,
            #[cfg(test)]
                peak_working_bytes: flow_peak_working_bytes,
        } = flow;
        let mut river_mask = allocate(bitset_len, 0u8)?;
        let mut height_limits = allocate(tile_count, NO_LIMIT)?;
        for index in 0..tile_count {
            if parameters.width_scale <= 0.0
                || bit_is_set(&base_water, index)
                || accumulation[index] < threshold
                || selected_basins
                    .as_ref()
                    .is_some_and(|selected| !bit_is_set(selected, index))
            {
                continue;
            }
            let radius = channel_radius(accumulation[index], threshold, parameters.width_scale);
            let level = levels[index].clamp(0, i32::from(NO_LIMIT) - 1) as i16;
            let x = index % grid.width;
            let z = index / grid.width;
            stamp_channel(
                x,
                z,
                radius,
                level,
                grid.width,
                grid.height,
                &base_water,
                &mut river_mask,
                &mut height_limits,
            );
            let direction = directions[index];
            if direction < SINK {
                let (dx, dz) = DIRECTIONS[direction as usize];
                if dx != 0 && dz != 0 {
                    let bridge_x = (x as i32 + dx) as usize;
                    if !bit_is_set(&base_water, z * grid.width + bridge_x) {
                        stamp_river_cell(bridge_x, z, grid.width, grid.height, &mut river_mask);
                        lower_limit(&mut height_limits, z * grid.width + bridge_x, level);
                    }
                }
            }
        }
        for &(index, direction) in &mouths {
            let x = index % grid.width;
            let z = index / grid.width;
            let level = levels[index].clamp(0, i32::from(NO_LIMIT) - 1) as i16;
            let radius = (channel_radius(accumulation[index], threshold, parameters.width_scale)
                * parameters.mouth_width_multiplier)
                .min(f64::from(
                    map_generator::HYDROLOGY_MAXIMUM_MOUTH_RADIUS_TILES,
                ));
            stamp_channel(
                x,
                z,
                radius,
                level,
                grid.width,
                grid.height,
                &base_water,
                &mut river_mask,
                &mut height_limits,
            );
            if mouth_fork_roll(parameters.seed, grid, index) < parameters.mouth_fork_chance {
                stamp_estuary_fork(
                    x,
                    z,
                    direction,
                    level,
                    grid,
                    &base_water,
                    &directions,
                    &accumulation,
                    &mut river_mask,
                    &mut height_limits,
                );
            }
        }
        #[cfg(test)]
        let peak_working_bytes = flow_peak_working_bytes.max(
            buffer_bytes(&base_water)
                + buffer_bytes(&directions)
                + buffer_bytes(&accumulation)
                + buffer_bytes(&levels)
                + buffer_bytes(&mouths)
                + selected_basins.as_ref().map_or(0, buffer_bytes)
                + buffer_bytes(&river_mask)
                + buffer_bytes(&height_limits),
        );
        drop(directions);
        drop(accumulation);
        drop(levels);
        drop(mouths);
        drop(selected_basins);
        let _component_scratch_bytes = remove_small_land_components(
            grid.width,
            grid.height,
            parameters.minimum_land_component_tiles as usize,
            &base_water,
            &mut river_mask,
            &mut height_limits,
        )?;
        #[cfg(test)]
        let peak_working_bytes = peak_working_bytes.max(
            buffer_bytes(&base_water)
                + buffer_bytes(&river_mask)
                + buffer_bytes(&height_limits)
                + _component_scratch_bytes,
        );
        Ok(Self {
            origin_x: grid.origin_x,
            origin_z: grid.origin_z,
            width: grid.width,
            height: grid.height,
            base_water,
            river_mask,
            height_limits,
            #[cfg(test)]
            peak_working_bytes,
        })
    }

    pub(crate) fn base_water_at(&self, x: f64, z: f64) -> Option<bool> {
        self.index_at(x, z)
            .map(|index| bit_is_set(&self.base_water, index))
    }

    #[cfg(test)]
    pub(crate) fn river_at(&self, x: f64, z: f64) -> bool {
        self.index_at(x, z)
            .is_some_and(|index| bit_is_set(&self.river_mask, index))
    }

    /// Water level of a river tile in height steps above the sea.
    pub(crate) fn river_level_at(&self, x: f64, z: f64) -> Option<i16> {
        self.index_at(x, z)
            .filter(|index| bit_is_set(&self.river_mask, *index))
            .map(|index| match self.height_limits[index] {
                NO_LIMIT => 0,
                level => level,
            })
    }

    /// Highest ground allowed by a nearby channel, in height steps above the sea.
    pub(crate) fn height_limit_at(&self, x: f64, z: f64) -> Option<i16> {
        self.index_at(x, z)
            .map(|index| self.height_limits[index])
            .filter(|limit| *limit != NO_LIMIT)
    }

    fn index_at(&self, x: f64, z: f64) -> Option<usize> {
        let tx = x.floor() as i64 - i64::from(self.origin_x);
        let tz = z.floor() as i64 - i64::from(self.origin_z);
        if tx < 0 || tz < 0 || tx >= self.width as i64 || tz >= self.height as i64 {
            return None;
        }
        Some(tz as usize * self.width + tx as usize)
    }
}

fn channel_radius(accumulation: u32, threshold: u32, width_scale: f64) -> f64 {
    let min_radius = f64::from(map_generator::HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES);
    let max_radius = f64::from(map_generator::HYDROLOGY_MAXIMUM_CHANNEL_WIDTH_TILES) / 2.0;
    let ratio = f64::from(accumulation) / f64::from(threshold);
    (min_radius + ratio.ln() * width_scale).clamp(min_radius, max_radius)
}

fn mouth_fork_roll(seed: u64, grid: Grid, index: usize) -> f64 {
    let x = i64::from(grid.origin_x) + (index % grid.width) as i64;
    let z = i64::from(grid.origin_z) + (index / grid.width) as i64;
    (crate::generator::lattice(seed ^ 0x6a09e667f3bcc909, x, z) + 1.0) * 0.5
}

#[allow(clippy::too_many_arguments)]
fn stamp_estuary_fork(
    mouth_x: usize,
    mouth_z: usize,
    direction: u8,
    level: i16,
    grid: Grid,
    base_water: &[u8],
    directions: &[u8],
    accumulation: &[u32],
    river_mask: &mut [u8],
    height_limits: &mut [i16],
) {
    if direction >= SINK {
        return;
    }
    let (dx, dz) = DIRECTIONS[direction as usize];
    let (perpendicular_x, perpendicular_z) = (-dz, dx);
    let mut junction = (mouth_x as i32, mouth_z as i32);
    for _ in 0..map_generator::HYDROLOGY_ESTUARY_FORK_UPSTREAM_TILES {
        let mut upstream = None;
        for (incoming_direction, (incoming_dx, incoming_dz)) in
            DIRECTIONS.iter().copied().enumerate()
        {
            let candidate_x = junction.0 - incoming_dx;
            let candidate_z = junction.1 - incoming_dz;
            if candidate_x < 0
                || candidate_z < 0
                || candidate_x >= grid.width as i32
                || candidate_z >= grid.height as i32
            {
                continue;
            }
            let candidate = candidate_z as usize * grid.width + candidate_x as usize;
            if directions[candidate] == incoming_direction as u8
                && upstream.is_none_or(|(_, best_flow)| accumulation[candidate] > best_flow)
            {
                upstream = Some((candidate, accumulation[candidate]));
            }
        }
        let Some((upstream_index, _)) = upstream else {
            break;
        };
        junction = (
            (upstream_index % grid.width) as i32,
            (upstream_index / grid.width) as i32,
        );
    }

    let spread = map_generator::HYDROLOGY_ESTUARY_FORK_SPREAD_TILES;
    let fork_radius = f64::from(map_generator::HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES);
    for side in [-1, 1] {
        let start_x = mouth_x as i32 + perpendicular_x * spread * side;
        let start_z = mouth_z as i32 + perpendicular_z * spread * side;
        let mut outlet = None;
        for downstream_steps in 0..=map_generator::HYDROLOGY_ESTUARY_FORK_UPSTREAM_TILES {
            let candidate_x = start_x + dx * downstream_steps;
            let candidate_z = start_z + dz * downstream_steps;
            if candidate_x < 0
                || candidate_z < 0
                || candidate_x >= grid.width as i32
                || candidate_z >= grid.height as i32
            {
                break;
            }
            let candidate = candidate_z as usize * grid.width + candidate_x as usize;
            if bit_is_set(base_water, candidate) {
                if downstream_steps > 0 {
                    outlet = Some((candidate_x - dx, candidate_z - dz));
                }
                break;
            }
        }
        let Some((outlet_x, outlet_z)) = outlet else {
            continue;
        };
        stamp_channel_line(
            junction,
            (outlet_x, outlet_z),
            fork_radius,
            level,
            grid,
            base_water,
            river_mask,
            height_limits,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn stamp_channel_line(
    start: (i32, i32),
    end: (i32, i32),
    radius: f64,
    level: i16,
    grid: Grid,
    base_water: &[u8],
    river_mask: &mut [u8],
    height_limits: &mut [i16],
) {
    let span_x = (end.0 - start.0).abs();
    let span_z = (end.1 - start.1).abs();
    let steps = span_x.max(span_z);
    if steps == 0 {
        return;
    }
    for step in 0..=steps {
        let progress = f64::from(step) / f64::from(steps);
        let x = (f64::from(start.0) + f64::from(end.0 - start.0) * progress).round() as usize;
        let z = (f64::from(start.1) + f64::from(end.1 - start.1) * progress).round() as usize;
        stamp_channel(
            x,
            z,
            radius,
            level,
            grid.width,
            grid.height,
            base_water,
            river_mask,
            height_limits,
        );
    }
}

fn build_flow_fields<Height, Bias, IsWater>(
    grid: Grid,
    ground_substeps: Height,
    routing_bias_substeps: Bias,
    is_base_water: IsWater,
    river_threshold: u32,
    river_count: u32,
    incision_steps: i32,
) -> Result<FlowFields, HydrologyError>
where
    Height: Fn(i32, i32) -> i32,
    Bias: Fn(i32, i32) -> i32,
    IsWater: Fn(i32, i32) -> bool,
{
    let routing_height = |x: i32, z: i32| ground_substeps(x, z) + routing_bias_substeps(x, z);
    let width = grid.width;
    let height = grid.height;
    let tile_count = width
        .checked_mul(height)
        .ok_or(HydrologyError::InvalidDimensions)?;
    let bitset_len = tile_count.div_ceil(u8::BITS as usize);
    let mut filled = allocate(tile_count, i32::MAX)?;
    let mut visited = allocate(bitset_len, 0u8)?;
    let mut base_water = allocate(bitset_len, 0u8)?;
    let mut parent = allocate(tile_count, SINK)?;
    let mut order = Vec::new();
    order
        .try_reserve_exact(tile_count)
        .map_err(|_| HydrologyError::Allocation)?;
    let mut queue = BinaryHeap::new();
    queue
        .try_reserve_exact(tile_count)
        .map_err(|_| HydrologyError::Allocation)?;

    for z in 0..height {
        for x in 0..width {
            let index = z * width + x;
            let (tx, tz) = world_coordinate(grid.origin_x, grid.origin_z, x, z);
            if is_base_water(tx, tz) {
                set_bit(&mut base_water, index);
                set_bit(&mut visited, index);
                filled[index] = 0;
                queue.push(Reverse((0, index as u32)));
            }
        }
    }
    if queue.is_empty() {
        let mut lowest = (i32::MAX, 0usize);
        for z in 0..height {
            for x in 0..width {
                let (tx, tz) = world_coordinate(grid.origin_x, grid.origin_z, x, z);
                let value = routing_height(tx, tz);
                if value < lowest.0 {
                    lowest = (value, z * width + x);
                }
            }
        }
        filled[lowest.1] = lowest.0;
        set_bit(&mut visited, lowest.1);
        queue.push(Reverse((lowest.0, lowest.1 as u32)));
    }

    while let Some(Reverse((_, raw_index))) = queue.pop() {
        let index = raw_index as usize;
        order.push(raw_index);
        let x = index % width;
        let z = index / width;
        for (direction, (dx, dz)) in DIRECTIONS.iter().copied().enumerate() {
            let nx = x as i32 + dx;
            let nz = z as i32 + dz;
            if nx < 0 || nz < 0 || nx >= width as i32 || nz >= height as i32 {
                continue;
            }
            let neighbor = nz as usize * width + nx as usize;
            if bit_is_set(&visited, neighbor) {
                continue;
            }
            set_bit(&mut visited, neighbor);
            let (tx, tz) = world_coordinate(grid.origin_x, grid.origin_z, nx as usize, nz as usize);
            let ground = if bit_is_set(&base_water, neighbor) {
                0
            } else {
                routing_height(tx, tz)
            };
            // Carving Priority-Flood: the queue is ordered by the ground itself, so a pit drains
            // along its floor through the lowest saddle instead of being filled flat.
            filled[neighbor] = ground;
            parent[neighbor] = ((direction + DIRECTIONS.len() / 2) % DIRECTIONS.len()) as u8;
            queue.push(Reverse((filled[neighbor], neighbor as u32)));
        }
    }

    // Each tile drains into the neighbour that flooded it; that neighbour was popped earlier.
    let directions = parent;
    #[cfg(test)]
    let peak_working_bytes = buffer_bytes(&filled)
        + buffer_bytes(&visited)
        + buffer_bytes(&base_water)
        + buffer_bytes(&directions)
        + buffer_bytes(&order)
        + queue.capacity() * size_of::<Reverse<(i32, u32)>>();
    drop(visited);
    drop(queue);

    let mut accumulation = allocate(tile_count, 0u32)?;
    for (index, value) in accumulation.iter_mut().enumerate() {
        if !bit_is_set(&base_water, index) {
            *value = 1;
        }
    }
    #[cfg(test)]
    let peak_working_bytes = peak_working_bytes.max(
        buffer_bytes(&base_water)
            + buffer_bytes(&filled)
            + buffer_bytes(&order)
            + buffer_bytes(&directions)
            + buffer_bytes(&accumulation),
    );
    for &raw_index in order.iter().rev() {
        let index = raw_index as usize;
        let direction = directions[index];
        if direction == SINK {
            continue;
        }
        let x = index % width;
        let z = index / width;
        let (dx, dz) = DIRECTIONS[direction as usize];
        let nx = (x as i32 + dx) as usize;
        let nz = (z as i32 + dz) as usize;
        let downstream = nz * width + nx;
        accumulation[downstream] = accumulation[downstream]
            .checked_add(accumulation[index])
            .ok_or(HydrologyError::AccumulationOverflow)?;
    }
    let mut selected_mouths = Vec::new();
    let selected_basins = if river_count == 0 {
        None
    } else {
        let downstream_of = |index: usize| {
            let (dx, dz) = DIRECTIONS[directions[index] as usize];
            let x = (index % width) as i32 + dx;
            let z = (index / width) as i32 + dz;
            z as usize * width + x as usize
        };
        let is_mouth = |index: usize| {
            directions[index] == SINK || bit_is_set(&base_water, downstream_of(index))
        };
        let mut candidates = Vec::new();
        for (index, &flow) in accumulation.iter().enumerate() {
            if !bit_is_set(&base_water, index) && flow >= river_threshold && is_mouth(index) {
                candidates.push((Reverse(flow), index));
            }
        }
        candidates.sort_unstable();
        candidates.truncate(river_count as usize);
        selected_mouths.extend(
            candidates
                .iter()
                .map(|&(_, index)| (index, directions[index])),
        );
        let mut selected = allocate(bitset_len, 0u8)?;
        for &(_, index) in &candidates {
            set_bit(&mut selected, index);
        }
        // Priority-Flood order visits every downstream tile before the tiles draining into it.
        for &raw_index in &order {
            let index = raw_index as usize;
            if bit_is_set(&base_water, index) || is_mouth(index) {
                continue;
            }
            if bit_is_set(&selected, downstream_of(index)) {
                set_bit(&mut selected, index);
            }
        }
        Some(selected)
    };
    // Reuse the filled buffer for channel water levels in whole height steps. The
    // level follows the real ground (without routing bias) and never rises downstream.
    let mut levels = filled;
    let substeps = map_generator::HYDROLOGY_HEIGHT_SUBSTEPS;
    for &raw_index in &order {
        let index = raw_index as usize;
        if bit_is_set(&base_water, index)
            || accumulation[index] < river_threshold
            || selected_basins
                .as_ref()
                .is_some_and(|selected| !bit_is_set(selected, index))
        {
            continue;
        }
        let x = index % width;
        let z = index / width;
        let direction = directions[index];
        let downstream_level = if direction == SINK {
            0
        } else {
            let (dx, dz) = DIRECTIONS[direction as usize];
            let downstream = (z as i32 + dz) as usize * width + (x as i32 + dx) as usize;
            if bit_is_set(&base_water, downstream) {
                0
            } else {
                levels[downstream]
            }
        };
        let (tx, tz) = world_coordinate(grid.origin_x, grid.origin_z, x, z);
        let ground = (ground_substeps(tx, tz) + substeps / 2).div_euclid(substeps);
        levels[index] = downstream_level.max(ground - incision_steps).max(0);
    }
    drop(order);

    Ok(FlowFields {
        base_water,
        directions,
        accumulation,
        levels,
        mouths: selected_mouths,
        selected_basins,
        #[cfg(test)]
        peak_working_bytes,
    })
}

#[allow(clippy::too_many_arguments)]
fn stamp_channel(
    x: usize,
    z: usize,
    radius: f64,
    level: i16,
    width: usize,
    height: usize,
    base_water: &[u8],
    river_mask: &mut [u8],
    height_limits: &mut [i16],
) {
    let bank_width = f64::from(map_generator::HYDROLOGY_EROSION_BANK_WIDTH_TILES);
    let rise = f64::from(map_generator::HYDROLOGY_BANK_RISE_STEPS_PER_TILE);
    let erosion_radius = radius + bank_width;
    let reach = erosion_radius.ceil() as i32;
    for dz in -reach..=reach {
        for dx in -reach..=reach {
            let distance = f64::from(dx * dx + dz * dz).sqrt();
            if distance > erosion_radius {
                continue;
            }
            let nx = x as i32 + dx;
            let nz = z as i32 + dz;
            if nx < 0 || nz < 0 || nx >= width as i32 || nz >= height as i32 {
                continue;
            }
            let index = nz as usize * width + nx as usize;
            if bit_is_set(base_water, index) {
                continue;
            }
            if distance <= radius {
                stamp_river_cell(nx as usize, nz as usize, width, height, river_mask);
                lower_limit(height_limits, index, level);
            } else {
                // Banks rise by at most one height step per tile toward the surrounding terrain.
                let bank = (f64::from(level) + ((distance - radius) * rise).floor())
                    .min(f64::from(NO_LIMIT - 1)) as i16;
                lower_limit(height_limits, index, bank);
            }
        }
    }
}

fn lower_limit(height_limits: &mut [i16], index: usize, limit: i16) {
    height_limits[index] = height_limits[index].min(limit);
}

fn stamp_river_cell(x: usize, z: usize, width: usize, height: usize, river_mask: &mut [u8]) {
    if x >= width || z >= height {
        return;
    }
    let index = z * width + x;
    set_bit(river_mask, index);
}

fn remove_small_land_components(
    width: usize,
    height: usize,
    minimum_size: usize,
    base_water: &[u8],
    river_mask: &mut [u8],
    height_limits: &mut [i16],
) -> Result<usize, HydrologyError> {
    let tile_count = width * height;
    let bitset_len = tile_count.div_ceil(u8::BITS as usize);
    let mut visited = allocate(bitset_len, 0u8)?;
    let mut component = Vec::new();
    component
        .try_reserve_exact(tile_count)
        .map_err(|_| HydrologyError::Allocation)?;
    for start in 0..tile_count {
        if bit_is_set(base_water, start)
            || bit_is_set(river_mask, start)
            || bit_is_set(&visited, start)
        {
            continue;
        }
        component.clear();
        component.push(start);
        set_bit(&mut visited, start);
        let mut cursor = 0;
        let mut water_level = NO_LIMIT;
        while cursor < component.len() {
            let index = component[cursor];
            cursor += 1;
            let x = index % width;
            let z = index / width;
            for neighbor in [
                x.checked_sub(1).map(|nx| z * width + nx),
                (x + 1 < width).then_some(index + 1),
                z.checked_sub(1).map(|nz| nz * width + x),
                (z + 1 < height).then_some(index + width),
            ]
            .into_iter()
            .flatten()
            {
                if bit_is_set(base_water, neighbor) {
                    water_level = 0;
                    continue;
                }
                if bit_is_set(river_mask, neighbor) {
                    water_level = water_level.min(height_limits[neighbor]);
                    continue;
                }
                if bit_is_set(&visited, neighbor) {
                    continue;
                }
                set_bit(&mut visited, neighbor);
                component.push(neighbor);
            }
        }
        if component.len() < minimum_size {
            let water_level = if water_level == NO_LIMIT {
                0
            } else {
                water_level
            };
            for &index in &component {
                set_bit(river_mask, index);
                lower_limit(height_limits, index, water_level);
            }
        }
    }
    Ok(buffer_bytes(&visited) + buffer_bytes(&component))
}

fn world_coordinate(origin_x: i32, origin_z: i32, x: usize, z: usize) -> (i32, i32) {
    (
        (i64::from(origin_x) + x as i64) as i32,
        (i64::from(origin_z) + z as i64) as i32,
    )
}

fn allocate<T: Clone>(length: usize, value: T) -> Result<Vec<T>, HydrologyError> {
    let mut buffer = Vec::new();
    buffer
        .try_reserve_exact(length)
        .map_err(|_| HydrologyError::Allocation)?;
    buffer.resize(length, value);
    Ok(buffer)
}

fn buffer_bytes<T>(buffer: &Vec<T>) -> usize {
    buffer.capacity() * size_of::<T>()
}

fn bit_is_set(bits: &[u8], index: usize) -> bool {
    bits[index / u8::BITS as usize] & (1 << (index % u8::BITS as usize)) != 0
}

fn set_bit(bits: &mut [u8], index: usize) {
    bits[index / u8::BITS as usize] |= 1 << (index % u8::BITS as usize);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_flow(width: usize, height: usize, heights: &[i32], water: &[bool]) -> FlowFields {
        build_flow_fields(
            Grid {
                origin_x: 0,
                origin_z: 0,
                width,
                height,
            },
            |x, z| heights[z as usize * width + x as usize],
            |_, _| 0,
            |x, z| water[z as usize * width + x as usize],
            u32::MAX,
            0,
            0,
        )
        .unwrap()
    }

    #[test]
    fn priority_flood_drains_pits_through_the_lowest_saddle_without_cycles() {
        let heights = [
            9, 8, 7, 6, 5, //
            8, 1, 1, 1, 4, //
            7, 1, 1, 1, 3, //
            6, 5, 4, 3, 2, //
            5, 4, 3, 2, 0,
        ];
        let mut water = vec![false; heights.len()];
        water[24] = true;
        let flow = make_flow(5, 5, &heights, &water);

        for index in 0..heights.len() {
            if bit_is_set(&flow.base_water, index) {
                continue;
            }
            let mut cursor = index;
            let mut steps = 0;
            let mut pit_exit = None;
            while flow.directions[cursor] != SINK {
                let direction = flow.directions[cursor] as usize;
                let x = cursor % 5;
                let z = cursor / 5;
                let (dx, dz) = DIRECTIONS[direction];
                let next_x = (x as i32 + dx) as usize;
                let next_z = (z as i32 + dz) as usize;
                let next = next_z * 5 + next_x;
                assert!(flow.accumulation[next] >= flow.accumulation[cursor]);
                if heights[cursor] == 1 && heights[next] != 1 {
                    pit_exit = Some(next);
                }
                cursor = next;
                steps += 1;
                assert!(steps <= heights.len(), "flow direction contains a cycle");
            }
            assert!(bit_is_set(&flow.base_water, cursor));
            if heights[index] == 1 {
                let exit = pit_exit.expect("pit must drain out");
                assert_eq!(heights[exit], 2, "pit must spill over its lowest saddle");
            }
        }
    }

    #[test]
    fn closed_map_uses_lowest_tile_as_a_finite_sink() {
        let heights = [4, 4, 4, 4, 0, 4, 4, 4, 4];
        let water = [false; 9];
        let flow = make_flow(3, 3, &heights, &water);
        assert_eq!(flow.directions[4], SINK);
        for (index, direction) in flow.directions.iter().enumerate() {
            if *direction != SINK {
                assert!(flow.accumulation[index] > 0);
            }
        }
        assert_eq!(flow.accumulation[4], 9);
    }

    #[test]
    fn channels_start_at_two_tiles_and_widen_with_accumulation() {
        let threshold = map_generator::HYDROLOGY_MINIMUM_ACCUMULATION_TILES as u32;
        let width_scale = f64::from(map_generator::HYDROLOGY_MAXIMUM_CHANNEL_WIDTH_TILES);
        let narrow_radius = channel_radius(threshold, threshold, width_scale);
        let wide_radius = channel_radius(
            threshold * map_generator::HYDROLOGY_ACCUMULATION_THRESHOLD_SCALE as u32,
            threshold,
            width_scale,
        );
        assert!(
            wide_radius > narrow_radius,
            "higher flow must produce a wider channel"
        );

        let side = crate::normalizer::CHUNK_SIDE * 2;
        let center = side / 2;
        let width_at = |radius| {
            let mut mask = vec![0; (side * side).div_ceil(u8::BITS as usize)];
            stamp_channel(
                center,
                center,
                radius,
                0,
                side,
                side,
                &vec![0; mask.len()],
                &mut mask,
                &mut vec![NO_LIMIT; side * side],
            );
            (0..side)
                .filter(|x| bit_is_set(&mask, center * side + x))
                .count()
        };
        let narrow_width = width_at(narrow_radius);
        let wide_width = width_at(wide_radius);
        assert!(narrow_width >= 2);
        assert!(wide_width > narrow_width);
    }

    #[test]
    fn river_banks_rise_from_the_water_level_without_multi_step_jumps() {
        let side = crate::normalizer::CHUNK_SIDE * 2;
        let center = side / 2;
        let level = 6;
        let mut river_mask = vec![0; (side * side).div_ceil(u8::BITS as usize)];
        let mut height_limits = vec![NO_LIMIT; side * side];
        stamp_channel(
            center,
            center,
            f64::from(map_generator::HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES),
            level,
            side,
            side,
            &vec![0; river_mask.len()],
            &mut river_mask,
            &mut height_limits,
        );

        assert_eq!(height_limits[center * side + center], level);
        let reach = map_generator::HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES as usize
            + map_generator::HYDROLOGY_EROSION_BANK_WIDTH_TILES as usize;
        let profile: Vec<_> = (0..=reach)
            .map(|offset| height_limits[center * side + center + offset])
            .collect();
        assert!(profile.iter().all(|limit| *limit >= level));
        assert!(
            profile
                .windows(2)
                .all(|pair| (0..=1).contains(&(pair[1] - pair[0]))),
            "banks must rise gradually: {profile:?}"
        );
        assert!(profile[reach] > level);
    }

    #[test]
    fn river_levels_follow_terrain_and_keep_the_largest_systems() {
        // Two V-shaped valleys drain west into a sea column; the northern one is larger.
        let (width, height) = (48usize, 40usize);
        let valley_height = |x: i32, z: i32| x / 2 + (z - 8).abs().min((z - 26).abs());
        let parameters = Parameters {
            threshold_fraction: 0.0,
            width_scale: 0.1,
            incision_steps: 1.0,
            river_count: 1,
            mouth_width_multiplier: 1.0,
            mouth_fork_chance: 0.0,
            seed: 0,
            minimum_land_component_tiles: 1,
        };
        let build = |parameters| {
            Hydrology::build(
                Grid {
                    origin_x: 0,
                    origin_z: 0,
                    width,
                    height,
                },
                parameters,
                |x, z| valley_height(x, z) * map_generator::HYDROLOGY_HEIGHT_SUBSTEPS,
                |_, _| 0,
                |x, _| x == 0,
            )
            .unwrap()
        };
        let river = |hydrology: &Hydrology, x: i32, z: i32| {
            hydrology.river_level_at(f64::from(x) + 0.5, f64::from(z) + 0.5)
        };

        let selected = build(parameters);
        for x in 4..width as i32 {
            assert_eq!(river(&selected, x, 8), None, "x={x}");
        }
        let mut previous = 0;
        for x in 2..width as i32 - 2 {
            let level = river(&selected, x, 26).expect("main valley must hold the river");
            assert!(level >= previous, "levels must not drop upstream at x={x}");
            assert!(
                i32::from(level) >= valley_height(x, 26) - 3,
                "x={x}: {level}"
            );
            previous = level;
        }
        assert!(previous > 0, "upstream river must stay above the sea level");

        let all = build(Parameters {
            river_count: 0,
            ..parameters
        });
        assert!(river(&all, width as i32 / 2, 8).is_some());

        let delta = build(Parameters {
            mouth_width_multiplier: 2.0,
            mouth_fork_chance: 1.0,
            ..parameters
        });
        let channel_width = |hydrology: &Hydrology, x: i32, center_z: i32| {
            (-10..=10)
                .filter(|offset| {
                    hydrology.river_at(f64::from(x) + 0.5, f64::from(center_z + offset) + 0.5)
                })
                .count()
        };
        assert!(
            channel_width(&delta, 1, 26) > channel_width(&delta, 8, 26),
            "estuary must be wider than its upstream channel"
        );
        assert!(delta.river_at(1.5, 16.5), "southern distributary");
        assert!(delta.river_at(1.5, 25.5), "northern distributary");
    }

    #[test]
    fn maximum_map_working_buffers_stay_within_the_shared_budget() {
        let side = map_generator::HYDROLOGY_MAX_MAP_SIDE_TILES as usize;
        let hydrology = Hydrology::build(
            Grid {
                origin_x: 0,
                origin_z: 0,
                width: side,
                height: side,
            },
            Parameters {
                threshold_fraction: 1.0,
                width_scale: 0.0,
                incision_steps: 0.0,
                river_count: 0,
                mouth_width_multiplier: 1.0,
                mouth_fork_chance: 0.0,
                seed: 0,
                minimum_land_component_tiles: 16,
            },
            |_, _| 0,
            |_, _| 0,
            |x, z| x == side as i32 - 1 && z == side as i32 - 1,
        )
        .unwrap();
        assert!(
            hydrology.peak_working_bytes <= map_generator::HYDROLOGY_MAX_WORKING_BYTES as usize
        );
        assert_eq!(hydrology.river_mask.len(), (side * side).div_ceil(8));
    }

    #[test]
    fn maps_larger_than_the_configured_limit_fail_explicitly() {
        let side = map_generator::HYDROLOGY_MAX_MAP_SIDE_TILES as usize + 1;
        assert_eq!(
            Hydrology::build(
                Grid {
                    origin_x: 0,
                    origin_z: 0,
                    width: side,
                    height: 1,
                },
                Parameters {
                    threshold_fraction: 0.2,
                    width_scale: 0.2,
                    incision_steps: 1.0,
                    river_count: 0,
                    mouth_width_multiplier: 1.0,
                    mouth_fork_chance: 0.0,
                    seed: 0,
                    minimum_land_component_tiles: 16,
                },
                |_, _| 0,
                |_, _| 0,
                |_, _| false
            )
            .unwrap_err(),
            HydrologyError::MapTooLarge
        );
    }
}
