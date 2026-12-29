//! Driving times from home cells to job cells, taken from installed route trees.
// spec: 18#заселение-и-отъезд

use std::collections::{BTreeMap, BTreeSet};

use crate::constants::population as config;

/// A 16×16 tile cell of building origins.
pub(crate) type Cell = (i32, i32);

pub(crate) fn cell_of((x, z): (i32, i32)) -> Cell {
    const SIDE: i32 = world_format::CHUNK_SIDE as i32;
    (x.div_euclid(SIDE), z.div_euclid(SIDE))
}

/// Tenths of a second in a stored time.
const UNITS_PER_SECOND: f64 = 10.0;
const ENTRY_BYTES: usize = std::mem::size_of::<(Cell, u16)>();
/// Map and order entries of one column.
const COLUMN_BYTES: usize = 96;

struct Column {
    /// Sorted by cell; cells without a path are absent.
    times: Vec<(Cell, u16)>,
    installed: u64,
}

#[derive(Default)]
pub(super) struct CellTimes {
    /// One representative access lane per home cell, sorted by cell.
    origins: Vec<(Cell, usize)>,
    /// Keyed by the goal edge of the route tree.
    columns: BTreeMap<usize, Column>,
    order: BTreeSet<(u64, usize)>,
    serial: u64,
    bytes: usize,
}

fn column_bytes(column: &Column) -> usize {
    column.times.capacity() * ENTRY_BYTES + COLUMN_BYTES
}

impl CellTimes {
    pub(super) fn origins(&self) -> &[(Cell, usize)] {
        &self.origins
    }

    /// Returns `true` when a cell without any stored time appeared.
    pub(super) fn set_origins(&mut self, origins: Vec<(Cell, usize)>) -> bool {
        let added = origins.iter().any(|&(cell, _)| {
            self.origins
                .binary_search_by_key(&cell, |&(known, _)| known)
                .is_err()
        });
        self.origins = origins;
        added
    }

    pub(super) fn bytes(&self) -> usize {
        self.bytes + self.origins.capacity() * std::mem::size_of::<(Cell, usize)>()
    }

    /// Stores the times to one goal; `seconds` is `None` where there is no path.
    pub(super) fn record(&mut self, goal: usize, mut seconds: impl FnMut(usize) -> Option<f64>) {
        self.remove(goal);
        let mut times = Vec::with_capacity(self.origins.len());
        times.extend(self.origins.iter().filter_map(|&(cell, lane)| {
            let units = (seconds(lane)? * UNITS_PER_SECOND).round();
            Some((cell, units.min(f64::from(u16::MAX)) as u16))
        }));
        self.serial += 1;
        self.insert(
            goal,
            Column {
                times,
                installed: self.serial,
            },
        );
    }

    fn insert(&mut self, goal: usize, column: Column) {
        self.bytes += column_bytes(&column);
        self.order.insert((column.installed, goal));
        self.columns.insert(goal, column);
        while self.bytes() > config::CELL_TIMES_BUDGET_BYTES as usize {
            let Some(&(_, oldest)) = self.order.first() else {
                break;
            };
            self.remove(oldest);
        }
    }

    fn remove(&mut self, goal: usize) {
        if let Some(column) = self.columns.remove(&goal) {
            self.order.remove(&(column.installed, goal));
            self.bytes -= column_bytes(&column);
        }
    }

    pub(super) fn seconds(&self, goal: usize, cell: Cell) -> Option<f64> {
        let times = &self.columns.get(&goal)?.times;
        let index = times.binary_search_by_key(&cell, |&(cell, _)| cell).ok()?;
        Some(f64::from(times[index].1) / UNITS_PER_SECOND)
    }

    /// Takes the columns of a previous graph whose goals still exist.
    pub(super) fn inherit(&mut self, previous: &Self, goal: impl Fn(usize) -> Option<usize>) {
        *self = Self {
            origins: previous.origins.clone(),
            serial: previous.serial,
            ..Self::default()
        };
        for (&old, column) in &previous.columns {
            if let Some(new) = goal(old) {
                self.insert(
                    new,
                    Column {
                        times: column.times.clone(),
                        installed: column.installed,
                    },
                );
            }
        }
    }

    #[cfg(test)]
    pub(super) fn has_column(&self, goal: usize) -> bool {
        self.columns.contains_key(&goal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_within_the_byte_budget_and_drops_the_oldest_goals() {
        let mut times = CellTimes::default();
        times.set_origins((0..1024).map(|x| ((x, 0), x as usize)).collect());
        for goal in 0..3000 {
            times.record(goal, |lane| Some(lane as f64));
            assert!(times.bytes() <= config::CELL_TIMES_BUDGET_BYTES as usize);
        }
        assert!(!times.has_column(0));
        assert_eq!(times.seconds(2999, (7, 0)), Some(7.0));
        assert_eq!(times.seconds(2999, (7, 1)), None);
    }
}
