//! Global vertex relief of a finite map with a bounded slope between neighbouring vertices.
//!
//! The analytic relief can be steeper than the normalizer's one-step-per-tile rule, which turns
//! mountain flanks into cliffs. A lower envelope keeps every vertex within the slope limit of all
//! eight neighbours, so rounded corners of adjacent tiles never differ by more than one step.

use world_format::MapBounds;

use crate::constants::map_generator as mg;

#[derive(Debug)]
pub(crate) struct ReliefGrid {
    origin_x: i64,
    origin_z: i64,
    width: usize,
    height: usize,
    steps: Vec<f32>,
}

impl ReliefGrid {
    /// Samples `height_steps` at every vertex of the map. Vertices that chunk generation pins to
    /// sea level start at zero, so the slope limit also holds next to the sea and lakes.
    /// Returns `None` for maps too large to keep a global grid; they use the analytic relief.
    pub(crate) fn build(
        bounds: MapBounds,
        height_steps: impl Fn(f64, f64) -> f64,
        is_water: impl Fn(f64, f64) -> bool,
    ) -> Option<Self> {
        let tiles_x = i64::from(bounds.max_x) - i64::from(bounds.min_x) + 1;
        let tiles_z = i64::from(bounds.max_z) - i64::from(bounds.min_z) + 1;
        let limit = i64::from(mg::RELIEF_MAX_MAP_SIDE_TILES);
        if tiles_x > limit || tiles_z > limit {
            return None;
        }
        let width = tiles_x as usize + 1;
        let height = tiles_z as usize + 1;
        let origin_x = i64::from(bounds.min_x);
        let origin_z = i64::from(bounds.min_z);
        // Chunk generation pins vertex v when any tile in [v - 2, v + 1] is water.
        let margin = 2;
        let water_width = width + 2 * margin;
        let water_height = height + 2 * margin;
        let mut water = vec![false; water_width * water_height];
        for z in 0..water_height {
            for x in 0..water_width {
                let tile_x = origin_x + x as i64 - margin as i64;
                let tile_z = origin_z + z as i64 - margin as i64;
                water[z * water_width + x] = is_water(tile_x as f64 + 0.5, tile_z as f64 + 0.5);
            }
        }
        let mut steps = Vec::with_capacity(width * height);
        for z in 0..height {
            for x in 0..width {
                let pinned = (z..z + 4).any(|wz| (x..x + 4).any(|wx| water[wz * water_width + wx]));
                steps.push(if pinned {
                    0.0
                } else {
                    height_steps((origin_x + x as i64) as f64, (origin_z + z as i64) as f64) as f32
                });
            }
        }
        let mut grid = Self {
            origin_x,
            origin_z,
            width,
            height,
            steps,
        };
        grid.limit_slope();
        Some(grid)
    }

    /// Exact two-pass lower envelope under an octagonal chamfer metric:
    /// `h = min(h, h_neighbour + cost)`, with separate axis and diagonal costs.
    fn limit_slope(&mut self) {
        let axis = mg::RELIEF_MAX_SLOPE_STEPS_PER_TILE as f32;
        let diagonal = mg::RELIEF_MAX_DIAGONAL_SLOPE_STEPS as f32;
        let (width, height) = (self.width as isize, self.height as isize);
        let forward = [
            (-1, 0, axis),
            (-1, -1, diagonal),
            (0, -1, axis),
            (1, -1, diagonal),
        ];
        let backward = [
            (1, 0, axis),
            (1, 1, diagonal),
            (0, 1, axis),
            (-1, 1, diagonal),
        ];
        let mut relax = |x: isize, z: isize, neighbours: &[(isize, isize, f32); 4]| {
            let index = (z * width + x) as usize;
            let mut value = self.steps[index];
            for &(dx, dz, cost) in neighbours {
                let (nx, nz) = (x + dx, z + dz);
                if (0..width).contains(&nx) && (0..height).contains(&nz) {
                    value = value.min(self.steps[(nz * width + nx) as usize] + cost);
                }
            }
            self.steps[index] = value;
        };
        for z in 0..height {
            for x in 0..width {
                relax(x, z, &forward);
            }
        }
        for z in (0..height).rev() {
            for x in (0..width).rev() {
                relax(x, z, &backward);
            }
        }
    }

    /// A copy capped by `cap(x, z)` at every vertex and slope-limited again.
    pub(crate) fn capped(&self, cap: impl Fn(i64, i64) -> Option<f32>) -> Self {
        let mut steps = self.steps.clone();
        for z in 0..self.height {
            for x in 0..self.width {
                if let Some(cap) = cap(self.origin_x + x as i64, self.origin_z + z as i64) {
                    let value = &mut steps[z * self.width + x];
                    *value = value.min(cap);
                }
            }
        }
        let mut grid = Self {
            origin_x: self.origin_x,
            origin_z: self.origin_z,
            width: self.width,
            height: self.height,
            steps,
        };
        grid.limit_slope();
        grid
    }

    /// Height in steps at a vertex; vertices outside the map reuse the nearest edge vertex.
    pub(crate) fn at(&self, x: i64, z: i64) -> f32 {
        let x = (x - self.origin_x).clamp(0, self.width as i64 - 1) as usize;
        let z = (z - self.origin_z).clamp(0, self.height as i64 - 1) as usize;
        self.steps[z * self.width + x]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_limits_every_neighbour_difference() {
        let bounds = MapBounds {
            min_x: -8,
            min_z: -8,
            max_x: 23,
            max_z: 23,
        };
        let grid = ReliefGrid::build(
            bounds,
            |x, z| {
                if x == 4.0 && z == 9.0 {
                    40.0
                } else {
                    ((x * 1.7).sin() * 3.0 + (z * 0.9).cos() * 5.0).abs() * 2.0
                }
            },
            |x, _| x > 20.0,
        )
        .unwrap();
        let axis = mg::RELIEF_MAX_SLOPE_STEPS_PER_TILE as f32 + 1e-4;
        let diagonal = mg::RELIEF_MAX_DIAGONAL_SLOPE_STEPS as f32 + 1e-4;
        assert!(diagonal < 1.0);
        for z in -8..=24 {
            for x in -8..=24 {
                for (dx, dz, slope) in [
                    (1, 0, axis),
                    (0, 1, axis),
                    (1, 1, diagonal),
                    (1, -1, diagonal),
                ] {
                    let difference = (grid.at(x, z) - grid.at(x + dx, z + dz)).abs();
                    assert!(
                        difference <= slope,
                        "({x}, {z}) +({dx}, {dz}): {difference}"
                    );
                }
            }
        }
        assert!(grid.at(4, 9) < 40.0);
    }
}
