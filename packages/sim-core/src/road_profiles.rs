//! Road profile table (widths, lanes, speeds) built from shared constants.
use crate::constants::roads::profiles;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NonTrafficLaneType {
    Sidewalk,
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RoadProfile {
    pub id: &'static str,
    pub width_pixels: i32,
    pub width_tiles: i32,
    pub forward_lanes: i32,
    pub backward_lanes: i32,
    pub lane_width_pixels: i32,
    pub diagonal_lane_width_pixels: i32,
    pub sidewalk_pixels_per_side: i32,
    pub shoulder_pixels_total: i32,
    pub barrier_pixels_total: i32,
    pub speed_kmh: i32,
    pub priority_class: i32,
    pub mergeable: bool,
    pub merge_target_highway: bool,
    pub non_traffic_lane_types: &'static [NonTrafficLaneType],
}

const PEDESTRIAN_LANES: &[NonTrafficLaneType] =
    &[NonTrafficLaneType::Sidewalk, NonTrafficLaneType::Stop];
const NO_PEDESTRIAN_LANES: &[NonTrafficLaneType] = &[];

macro_rules! profile {
    ($id:literal, $module:ident, $lanes:expr) => {{
        use profiles::$module as values;
        RoadProfile {
            id: $id,
            width_pixels: values::WIDTH_PIXELS,
            width_tiles: values::WIDTH_TILES,
            forward_lanes: values::FORWARD_LANES,
            backward_lanes: values::BACKWARD_LANES,
            lane_width_pixels: values::LANE_WIDTH_PIXELS,
            diagonal_lane_width_pixels: values::DIAGONAL_LANE_WIDTH_PIXELS,
            sidewalk_pixels_per_side: values::SIDEWALK_PIXELS_PER_SIDE,
            shoulder_pixels_total: values::SHOULDER_PIXELS_TOTAL,
            barrier_pixels_total: values::BARRIER_PIXELS_TOTAL,
            speed_kmh: values::SPEED_KMH,
            priority_class: values::PRIORITY_CLASS,
            mergeable: values::MERGEABLE,
            merge_target_highway: values::MERGE_TARGET_HIGHWAY,
            non_traffic_lane_types: $lanes,
        }
    }};
}

pub const ROAD_PROFILES: &[RoadProfile] = &[
    profile!("dirt", dirt, NO_PEDESTRIAN_LANES),
    profile!("street", street, PEDESTRIAN_LANES),
    profile!("street_oneway", street_oneway, PEDESTRIAN_LANES),
    profile!("regional", regional, NO_PEDESTRIAN_LANES),
    profile!("transit", transit, PEDESTRIAN_LANES),
    profile!("transit_oneway", transit_oneway, PEDESTRIAN_LANES),
    profile!("highway", highway, NO_PEDESTRIAN_LANES),
    profile!("ramp", ramp, NO_PEDESTRIAN_LANES),
];

pub fn road_profile(id: &str) -> Option<&'static RoadProfile> {
    ROAD_PROFILES.iter().find(|profile| profile.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::grid;

    #[test]
    fn profile_widths_match_lanes_and_footprints() {
        for profile in ROAD_PROFILES {
            assert_eq!(
                profile.width_pixels,
                profile.width_tiles * grid::TEXTURE_PIXELS_PER_TILE,
                "{} footprint",
                profile.id
            );
            assert_eq!(
                profile.width_pixels,
                (profile.forward_lanes + profile.backward_lanes) * profile.lane_width_pixels
                    + profile.sidewalk_pixels_per_side * 2
                    + profile.shoulder_pixels_total
                    + profile.barrier_pixels_total,
                "{} cross section",
                profile.id
            );
            assert_eq!(
                profile.non_traffic_lane_types,
                if profile.sidewalk_pixels_per_side > 0 {
                    PEDESTRIAN_LANES
                } else {
                    NO_PEDESTRIAN_LANES
                },
                "{} pedestrian lane types",
                profile.id
            );
        }
    }

    #[test]
    fn profile_lookup_rejects_unknown_ids_and_keeps_ramp_priorities() {
        assert!(road_profile("unknown").is_none());
        let ramp = road_profile("ramp").unwrap();
        assert_eq!(ramp.backward_lanes, 0);
        assert!(ramp.merge_target_highway);
        assert!(ramp.priority_class < road_profile("highway").unwrap().priority_class);
        for profile in ROAD_PROFILES {
            assert_eq!(road_profile(profile.id), Some(profile));
        }
    }
}
