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
    pub sidewalk_pixels_per_side: i32,
    pub shoulder_pixels_total: i32,
    pub median_pixels: i32,
    pub speed_kmh: i32,
    pub priority_class: i32,
    pub highway_priority_class: Option<i32>,
    pub non_traffic_lane_types: &'static [NonTrafficLaneType],
}

const PEDESTRIAN_LANES: &[NonTrafficLaneType] =
    &[NonTrafficLaneType::Sidewalk, NonTrafficLaneType::Stop];
const NO_PEDESTRIAN_LANES: &[NonTrafficLaneType] = &[];

macro_rules! profile {
    ($id:literal, $module:ident, $lanes:expr, $highway_priority:expr) => {{
        use profiles::$module as values;
        RoadProfile {
            id: $id,
            width_pixels: values::WIDTH_PIXELS,
            width_tiles: values::WIDTH_TILES,
            forward_lanes: values::FORWARD_LANES,
            backward_lanes: values::BACKWARD_LANES,
            sidewalk_pixels_per_side: values::SIDEWALK_PIXELS_PER_SIDE,
            shoulder_pixels_total: values::SHOULDER_PIXELS_TOTAL,
            median_pixels: values::MEDIAN_PIXELS,
            speed_kmh: values::SPEED_KMH,
            priority_class: values::PRIORITY_CLASS,
            highway_priority_class: $highway_priority,
            non_traffic_lane_types: $lanes,
        }
    }};
}

pub const ROAD_PROFILES: &[RoadProfile] = &[
    profile!("local_2", local2, PEDESTRIAN_LANES, None),
    profile!("local_2_oneway", local2_oneway, PEDESTRIAN_LANES, None),
    profile!("avenue_4", avenue4, PEDESTRIAN_LANES, None),
    profile!("highway_4", highway4, NO_PEDESTRIAN_LANES, None),
    profile!("highway_6", highway6, NO_PEDESTRIAN_LANES, None),
    profile!(
        "ramp_1",
        ramp1,
        NO_PEDESTRIAN_LANES,
        Some(profiles::ramp1::HIGHWAY_PRIORITY_CLASS)
    ),
];

pub fn road_profile(id: &str) -> Option<&'static RoadProfile> {
    ROAD_PROFILES.iter().find(|profile| profile.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{grid, roads};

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
                (profile.forward_lanes + profile.backward_lanes) * roads::LANE_WIDTH_PIXELS
                    + profile.sidewalk_pixels_per_side * 2
                    + profile.shoulder_pixels_total
                    + profile.median_pixels,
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
        let ramp = road_profile("ramp_1").unwrap();
        assert_eq!(ramp.backward_lanes, 0);
        assert_eq!(
            ramp.highway_priority_class,
            Some(road_profile("highway_4").unwrap().priority_class)
        );
        assert_eq!(
            ramp.priority_class,
            road_profile("avenue_4").unwrap().priority_class
        );
        for profile in ROAD_PROFILES {
            assert_eq!(road_profile(profile.id), Some(profile));
        }
    }
}
