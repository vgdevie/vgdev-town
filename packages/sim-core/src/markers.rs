//! Trip marker listing, placement and removal in the chunk world.
use world_format::TripMarker;

use crate::constants::world_format as limits;
use crate::world::{
    BuildingErrorCode, ChunkSource, ChunkWorld, EditRejection, MarkerEdit, WorldError,
};

fn valid_size(marker: &TripMarker) -> bool {
    (limits::MIN_TRIP_MARKER_SIZE..=limits::MAX_TRIP_MARKER_SIZE).contains(&i32::from(marker.size))
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn trip_markers(&self) -> Vec<TripMarker> {
        self.markers.clone()
    }
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub fn restore_trip_markers(&mut self, markers: Vec<TripMarker>) -> Result<(), WorldError> {
        if markers.len() > limits::MAX_TRIP_MARKERS as usize {
            return Err(WorldError::EditRejected(EditRejection::TooManyMarkers));
        }
        if self.can_undo() || self.can_redo() || !self.markers.is_empty() {
            return Err(WorldError::EditRejected(EditRejection::InvalidMarker));
        }
        let bounds = self.bounds();
        for marker in &markers {
            self.require_editable_tile(marker.x, marker.z)?;
        }
        if markers
            .iter()
            .any(|marker| !bounds.contains_tile(marker.x, marker.z) || !valid_size(marker))
        {
            return Err(WorldError::EditRejected(EditRejection::InvalidMarker));
        }
        self.markers = markers;
        Ok(())
    }

    pub fn place_trip_marker(&mut self, marker: TripMarker) -> Result<Vec<(i32, i32)>, WorldError> {
        let tile = (marker.x, marker.z);
        if !self.bounds().contains_tile(tile.0, tile.1) {
            return Err(WorldError::Building(BuildingErrorCode::OutsideWorld));
        }
        self.require_editable_tile(tile.0, tile.1)?;
        if !valid_size(&marker) {
            return Err(WorldError::EditRejected(EditRejection::InvalidMarker));
        }
        if self.markers.len() >= limits::MAX_TRIP_MARKERS as usize {
            return Err(WorldError::EditRejected(EditRejection::TooManyMarkers));
        }
        if self
            .building_at(tile.0, tile.1)?
            .is_some_and(|placed| !self.is_filler(&placed))
            || !self.road_pieces_at(tile.0, tile.1)?.is_empty()
        {
            return Err(WorldError::EditRejected(EditRejection::InvalidMarker));
        }
        let index = self.markers.len();
        self.markers.push(marker.clone());
        self.push_combined_history(
            vec![],
            vec![MarkerEdit {
                index,
                marker,
                added: true,
            }],
        );
        Ok(vec![(
            tile.0
                .div_euclid(crate::constants::grid::TILES_PER_CHUNK_EDGE),
            tile.1
                .div_euclid(crate::constants::grid::TILES_PER_CHUNK_EDGE),
        )])
    }

    pub fn remove_trip_marker(&mut self, x: i32, z: i32) -> Result<Vec<(i32, i32)>, WorldError> {
        if !self.bounds().contains_tile(x, z) {
            return Err(WorldError::Building(BuildingErrorCode::OutsideWorld));
        }
        self.require_editable_tile(x, z)?;
        let Some(index) = self
            .markers
            .iter()
            .position(|marker| marker.x == x && marker.z == z)
        else {
            return Ok(Vec::new());
        };
        let marker = self.markers.remove(index);
        self.push_combined_history(
            vec![],
            vec![MarkerEdit {
                index,
                marker,
                added: false,
            }],
        );
        Ok(vec![(
            x.div_euclid(crate::constants::grid::TILES_PER_CHUNK_EDGE),
            z.div_euclid(crate::constants::grid::TILES_PER_CHUNK_EDGE),
        )])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{FlatSource, WorldBounds};
    use world_format::TripMarkerKind;

    fn marker(x: i32, z: i32) -> TripMarker {
        TripMarker {
            x,
            z,
            kind: TripMarkerKind::Home,
            size: 2,
        }
    }
    fn world() -> ChunkWorld<FlatSource> {
        ChunkWorld::new(
            WorldBounds {
                min_x: -32,
                min_z: -32,
                max_x: 31,
                max_z: 31,
            },
            FlatSource::new().unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn marker_edits_share_history_with_chunks_and_survive_release() {
        let mut world = self::world();
        world.get(-1, 0).unwrap();
        world.place_trip_marker(marker(-1, 0)).unwrap();
        world.paint_water(&[(0, 0)], true).unwrap();
        world.place_trip_marker(marker(-1, 0)).unwrap();
        assert_eq!(world.remove_trip_marker(-1, 0).unwrap(), vec![(-1, 0)]);
        world.release(-1, 0);

        assert_eq!(world.trip_markers(), vec![marker(-1, 0)]);
        let delta = world.undo_detailed().unwrap();
        assert!(delta.markers.contains(&(-1, 0)));
        assert_eq!(world.trip_markers(), vec![marker(-1, 0), marker(-1, 0)]);
        world.undo().unwrap();
        assert_eq!(world.trip_markers(), vec![marker(-1, 0)]);
        world.undo().unwrap();
        world.undo().unwrap();
        assert!(world.trip_markers().is_empty());
        for _ in 0..4 {
            world.redo().unwrap();
        }
        assert_eq!(world.trip_markers(), vec![marker(-1, 0)]);
        assert!(world.remove_trip_marker(1, 1).unwrap().is_empty());
        assert!(!world.can_redo());
    }

    #[test]
    fn invalid_or_occupied_tiles_do_not_change_history() {
        let mut world = world();
        world.get(0, 0).unwrap();
        world.build_roads(&[(0, 0, 0)]).unwrap();
        assert!(world.place_trip_marker(marker(0, 0)).is_err());
        world
            .place_building("core:building/test", (1, 1), (1, 0), 0)
            .unwrap();
        assert!(world.place_trip_marker(marker(1, 0)).is_err());
        assert!(world.place_trip_marker(marker(32, 0)).is_err());
        let mut invalid = marker(2, 0);
        invalid.size = 0;
        assert!(world.place_trip_marker(invalid).is_err());
        assert!(world.trip_markers().is_empty());
        world.undo().unwrap();
        assert!(world.building_at(1, 0).unwrap().is_none());
    }

    #[test]
    fn restore_preserves_valid_manifest_order_and_rejects_invalid_data_atomically() {
        let mut world = world();
        let original = vec![marker(0, 0), marker(0, 0), marker(-1, 1)];
        world.restore_trip_markers(original.clone()).unwrap();
        assert_eq!(world.trip_markers(), original);
        assert!(world.restore_trip_markers(vec![]).is_err());

        let mut world = self::world();
        let mut invalid = marker(0, 0);
        invalid.size = 0;
        assert!(world
            .restore_trip_markers(vec![marker(1, 0), invalid])
            .is_err());
        assert!(world.trip_markers().is_empty());
        assert!(world
            .restore_trip_markers(vec![marker(0, 0); limits::MAX_TRIP_MARKERS as usize + 1])
            .is_err());
        assert!(world.trip_markers().is_empty());
    }

    #[test]
    fn placement_obeys_marker_limit_without_creating_a_history_step() {
        let mut world = world();
        let markers = vec![marker(0, 0); limits::MAX_TRIP_MARKERS as usize];
        world.restore_trip_markers(markers.clone()).unwrap();
        assert_eq!(
            world.place_trip_marker(marker(1, 0)),
            Err(WorldError::EditRejected(EditRejection::TooManyMarkers))
        );
        assert_eq!(world.trip_markers(), markers);
        assert!(!world.can_undo());
    }
}
