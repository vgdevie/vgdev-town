use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::mem::size_of;

use crate::constants::map_generator;

const SINK: u8 = 8;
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
    river_mask: Vec<u8>,
    erosion_steps: Vec<u8>,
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
    #[cfg(test)]
    peak_working_bytes: usize,
    #[cfg(test)]
    filled: Vec<i32>,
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
    pub(crate) erosion_strength_steps: f64,
    pub(crate) erosion_iterations: u32,
    pub(crate) minimum_land_component_tiles: u32,
}

impl Hydrology {
    pub(crate) fn build<Height, IsWater>(
        grid: Grid,
        parameters: Parameters,
        height_steps: Height,
        is_base_water: IsWater,
    ) -> Result<Self, HydrologyError>
    where
        Height: Fn(i32, i32) -> i32,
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

        let flow = build_flow_fields(grid, height_steps, is_base_water)?;
        let FlowFields {
            base_water,
            directions,
            accumulation,
            #[cfg(test)]
                peak_working_bytes: flow_peak_working_bytes,
            ..
        } = flow;
        let mut river_mask = allocate(bitset_len, 0u8)?;
        let mut erosion_steps = allocate(tile_count, 0u8)?;
        let threshold = (parameters.threshold_fraction
            * f64::from(map_generator::REFERENCE_MAP_SIDE_TILES)
            * f64::from(map_generator::HYDROLOGY_ACCUMULATION_THRESHOLD_SCALE))
        .ceil()
        .max(f64::from(
            map_generator::HYDROLOGY_MINIMUM_ACCUMULATION_TILES,
        )) as u32;
        for index in 0..tile_count {
            if parameters.width_scale <= 0.0
                || bit_is_set(&base_water, index)
                || accumulation[index] < threshold
            {
                continue;
            }
            let radius = channel_radius(accumulation[index], threshold, parameters.width_scale);
            let x = index % grid.width;
            let z = index / grid.width;
            stamp_channel(
                x,
                z,
                radius,
                grid.width,
                grid.height,
                parameters.erosion_strength_steps,
                parameters.erosion_iterations,
                &base_water,
                &mut river_mask,
                &mut erosion_steps,
            );
            let direction = directions[index];
            if direction < SINK {
                let (dx, dz) = DIRECTIONS[direction as usize];
                if dx != 0 && dz != 0 {
                    let bridge_x = (x as i32 + dx) as usize;
                    stamp_river_cell(bridge_x, z, grid.width, grid.height, &mut river_mask);
                }
            }
        }
        #[cfg(test)]
        let peak_working_bytes = flow_peak_working_bytes.max(
            buffer_bytes(&base_water)
                + buffer_bytes(&directions)
                + buffer_bytes(&accumulation)
                + buffer_bytes(&river_mask)
                + buffer_bytes(&erosion_steps),
        );
        drop(directions);
        drop(accumulation);
        let _component_scratch_bytes = remove_small_land_components(
            grid.width,
            grid.height,
            parameters.minimum_land_component_tiles as usize,
            &base_water,
            &mut river_mask,
        )?;
        #[cfg(test)]
        let peak_working_bytes = peak_working_bytes.max(
            buffer_bytes(&base_water)
                + buffer_bytes(&river_mask)
                + buffer_bytes(&erosion_steps)
                + _component_scratch_bytes,
        );
        Ok(Self {
            origin_x: grid.origin_x,
            origin_z: grid.origin_z,
            width: grid.width,
            height: grid.height,
            river_mask,
            erosion_steps,
            #[cfg(test)]
            peak_working_bytes,
        })
    }

    pub(crate) fn river_at(&self, x: f64, z: f64) -> bool {
        self.index_at(x, z)
            .is_some_and(|index| bit_is_set(&self.river_mask, index))
    }

    pub(crate) fn erosion_steps_at(&self, x: f64, z: f64) -> u8 {
        self.index_at(x, z)
            .map_or(0, |index| self.erosion_steps[index])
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

fn build_flow_fields<Height, IsWater>(
    grid: Grid,
    height_steps: Height,
    is_base_water: IsWater,
) -> Result<FlowFields, HydrologyError>
where
    Height: Fn(i32, i32) -> i32,
    IsWater: Fn(i32, i32) -> bool,
{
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
                let value = height_steps(tx, tz);
                if value < lowest.0 {
                    lowest = (value, z * width + x);
                }
            }
        }
        filled[lowest.1] = lowest.0;
        set_bit(&mut visited, lowest.1);
        queue.push(Reverse((lowest.0, lowest.1 as u32)));
    }

    while let Some(Reverse((level, raw_index))) = queue.pop() {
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
                height_steps(tx, tz)
            };
            filled[neighbor] = level.max(ground);
            parent[neighbor] = ((direction + DIRECTIONS.len() / 2) % DIRECTIONS.len()) as u8;
            queue.push(Reverse((filled[neighbor], neighbor as u32)));
        }
    }

    let mut directions = allocate(tile_count, SINK)?;
    for index in 0..tile_count {
        if bit_is_set(&base_water, index) {
            continue;
        }
        let x = index % width;
        let z = index / width;
        let mut best: Option<(u64, u8)> = None;
        for (direction, (dx, dz)) in DIRECTIONS.iter().copied().enumerate() {
            let nx = x as i32 + dx;
            let nz = z as i32 + dz;
            if nx < 0 || nz < 0 || nx >= width as i32 || nz >= height as i32 {
                continue;
            }
            let neighbor = nz as usize * width + nx as usize;
            let drop = filled[index] - filled[neighbor];
            if drop <= 0 {
                continue;
            }
            let distance_squared = if dx != 0 && dz != 0 { 2u64 } else { 1u64 };
            let slope_squared = (drop as u64).pow(2) * (3 - distance_squared);
            if best.is_none_or(|(best_slope, _)| slope_squared > best_slope) {
                best = Some((slope_squared, direction as u8));
            }
        }
        directions[index] = best.map_or(parent[index], |(_, direction)| direction);
    }
    #[cfg(test)]
    let peak_working_bytes = buffer_bytes(&filled)
        + buffer_bytes(&visited)
        + buffer_bytes(&base_water)
        + buffer_bytes(&parent)
        + buffer_bytes(&order)
        + queue.capacity() * size_of::<Reverse<(i32, u32)>>()
        + buffer_bytes(&directions);
    drop(parent);
    drop(visited);
    drop(queue);
    #[cfg(not(test))]
    drop(filled);

    let mut accumulation = allocate(tile_count, 0u32)?;
    for (index, value) in accumulation.iter_mut().enumerate() {
        if !bit_is_set(&base_water, index) {
            *value = 1;
        }
    }
    #[cfg(test)]
    let peak_working_bytes = peak_working_bytes.max(
        buffer_bytes(&base_water)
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
    drop(order);

    Ok(FlowFields {
        base_water,
        directions,
        accumulation,
        #[cfg(test)]
        peak_working_bytes,
        #[cfg(test)]
        filled,
    })
}

#[allow(clippy::too_many_arguments)]
fn stamp_channel(
    x: usize,
    z: usize,
    radius: f64,
    width: usize,
    height: usize,
    erosion_strength_steps: f64,
    erosion_iterations: u32,
    base_water: &[u8],
    river_mask: &mut [u8],
    erosion_steps: &mut [u8],
) {
    let bank_width = f64::from(map_generator::HYDROLOGY_EROSION_BANK_WIDTH_TILES);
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
            let bank_progress = ((distance - radius) / bank_width).clamp(0.0, 1.0);
            let smoothed_progress = bank_progress * bank_progress * (3.0 - 2.0 * bank_progress);
            let remaining = 1.0 - smoothed_progress;
            let depth = (erosion_strength_steps
                * remaining.powf(1.0 / f64::from(erosion_iterations.max(1))))
            .floor()
            .clamp(
                0.0,
                f64::from(map_generator::HYDROLOGY_MAX_EROSION_STRENGTH_STEPS),
            ) as u8;
            if distance <= radius {
                stamp_river_cell(nx as usize, nz as usize, width, height, river_mask);
            } else if depth > 0 && !bit_is_set(base_water, nz as usize * width + nx as usize) {
                let index = nz as usize * width + nx as usize;
                erosion_steps[index] = erosion_steps[index].max(depth);
            }
        }
    }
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
                if bit_is_set(base_water, neighbor)
                    || bit_is_set(river_mask, neighbor)
                    || bit_is_set(&visited, neighbor)
                {
                    continue;
                }
                set_bit(&mut visited, neighbor);
                component.push(neighbor);
            }
        }
        if component.len() < minimum_size {
            for &index in &component {
                set_bit(river_mask, index);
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
            |x, z| water[z as usize * width + x as usize],
        )
        .unwrap()
    }

    #[test]
    fn priority_flood_fills_depressions_and_routes_flats_without_cycles() {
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

        let mut saw_filled_depression = false;
        for index in 0..heights.len() {
            if bit_is_set(&flow.base_water, index) {
                continue;
            }
            let mut cursor = index;
            let mut steps = 0;
            while flow.directions[cursor] != SINK {
                let direction = flow.directions[cursor] as usize;
                let x = cursor % 5;
                let z = cursor / 5;
                let (dx, dz) = DIRECTIONS[direction];
                let next_x = (x as i32 + dx) as usize;
                let next_z = (z as i32 + dz) as usize;
                let next = next_z * 5 + next_x;
                assert!(flow.accumulation[next] >= flow.accumulation[cursor]);
                assert!(flow.filled[next] <= flow.filled[cursor]);
                cursor = next;
                steps += 1;
                assert!(steps <= heights.len(), "flow direction contains a cycle");
            }
            assert!(bit_is_set(&flow.base_water, cursor));
            if heights[index] == 1
                && flow.filled[index] > heights[index]
                && flow.accumulation[index] > 1
            {
                saw_filled_depression = true;
            }
        }
        assert!(saw_filled_depression);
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
                side,
                side,
                0.0,
                map_generator::HYDROLOGY_MAX_EROSION_ITERATIONS as u32,
                &vec![0; mask.len()],
                &mut mask,
                &mut vec![0; side * side],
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
    fn river_bank_erosion_fades_without_multi_step_jumps() {
        let side = crate::normalizer::CHUNK_SIDE * 2;
        let center = side / 2;
        let mut river_mask = vec![0; (side * side).div_ceil(u8::BITS as usize)];
        let mut erosion_steps = vec![0; side * side];
        let preset: serde_json::Value =
            serde_json::from_str(crate::generator::preset_json("river-valley").unwrap()).unwrap();
        let first_bank_offset =
            f64::from(map_generator::HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES).ceil() as usize + 1;
        stamp_channel(
            center,
            center,
            f64::from(map_generator::HYDROLOGY_MINIMUM_CHANNEL_RADIUS_TILES),
            side,
            side,
            preset["erosion_strength_steps"].as_f64().unwrap(),
            preset["erosion_iterations"].as_u64().unwrap() as u32,
            &vec![0; river_mask.len()],
            &mut river_mask,
            &mut erosion_steps,
        );

        let profile: Vec<_> = (0..=map_generator::HYDROLOGY_EROSION_BANK_WIDTH_TILES as usize)
            .map(|offset| erosion_steps[center * side + center + first_bank_offset + offset])
            .collect();
        assert!(profile.windows(2).all(|pair| pair[0] >= pair[1]));
        assert!(
            profile.windows(2).all(|pair| pair[0] - pair[1] <= 1),
            "bank erosion must not create a multi-step jump: {profile:?}"
        );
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
                erosion_strength_steps: 0.0,
                erosion_iterations: 1,
                minimum_land_component_tiles: 16,
            },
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
                    erosion_strength_steps: 1.0,
                    erosion_iterations: 1,
                    minimum_land_component_tiles: 16,
                },
                |_, _| 0,
                |_, _| false
            )
            .unwrap_err(),
            HydrologyError::MapTooLarge
        );
    }
}
