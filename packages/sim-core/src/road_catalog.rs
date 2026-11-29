use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadCatalog {
    pub schema_version: u32,
    pub pieces: Vec<RoadPiece>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadPiece {
    pub schema_version: u32,
    pub id: String,
    pub profile: String,
    pub shape: String,
    pub footprint: RoadFootprint,
    pub heights: RoadHeights,
    pub connectors: Vec<RoadConnector>,
    pub lanes: Vec<RoadLane>,
    #[serde(rename = "mesh_hints")]
    pub mesh_hints: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadFootprint {
    pub width_tiles: u32,
    pub height_tiles: u32,
    pub mask: Vec<[u32; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadHeights {
    pub base_steps: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadConnector {
    pub id: String,
    pub side: RoadSide,
    pub offset_px: f64,
    pub signature: RoadSignature,
    pub height_steps: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadSignature {
    pub profile: String,
    pub lanes: Vec<RoadLaneSignature>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoadSide {
    North,
    East,
    South,
    West,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadLaneSignature {
    #[serde(rename = "type")]
    pub lane_type: RoadLaneType,
    pub direction: RoadConnectorDirection,
    pub lateral_offset_px: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoadConnectorDirection {
    In,
    Out,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoadLaneType {
    Drive,
    Aux,
    Sidewalk,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadLane {
    pub id: String,
    #[serde(rename = "type")]
    pub lane_type: RoadLaneType,
    pub direction: RoadLaneDirection,
    pub speed_kmh: f64,
    pub from_lane_type: Option<RoadLaneType>,
    pub to_lane_type: Option<RoadLaneType>,
    pub from: String,
    pub to: String,
    pub segments: Vec<RoadCurveSegment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoadLaneDirection {
    Forward,
    Reverse,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum RoadCurveSegment {
    Line {
        start: RoadPoint,
        end: RoadPoint,
    },
    Cubic {
        start: RoadPoint,
        control1: RoadPoint,
        control2: RoadPoint,
        end: RoadPoint,
    },
    Arc {
        start: RoadPoint,
        end: RoadPoint,
        center: RoadPoint,
        radius: f64,
        #[serde(rename = "startAngleRadians")]
        start_angle_radians: f64,
        #[serde(rename = "sweepRadians")]
        sweep_radians: f64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadPoint {
    pub x: f64,
    pub z: f64,
}

impl RoadPoint {
    fn transformed(self, width_px: f64, height_px: f64, turns: u8, mirror: bool) -> Self {
        let mut point = self;
        if mirror {
            point.x = width_px - point.x;
        }
        let (mut width, mut height) = (width_px, height_px);
        for _ in 0..turns {
            point = Self {
                x: height - point.z,
                z: point.x,
            };
            (width, height) = (height, width);
        }
        point
    }
}

impl RoadCurveSegment {
    fn transformed(self, width_px: f64, height_px: f64, turns: u8, mirror: bool) -> Self {
        let map = |point: RoadPoint| point.transformed(width_px, height_px, turns, mirror);
        match self {
            Self::Line { start, end } => Self::Line {
                start: map(start),
                end: map(end),
            },
            Self::Cubic {
                start,
                control1,
                control2,
                end,
            } => Self::Cubic {
                start: map(start),
                control1: map(control1),
                control2: map(control2),
                end: map(end),
            },
            Self::Arc {
                start,
                end,
                center,
                radius,
                start_angle_radians: _,
                sweep_radians,
            } => {
                let start = map(start);
                let end = map(end);
                let center = map(center);
                let angle = (start.z - center.z).atan2(start.x - center.x);
                Self::Arc {
                    start,
                    end,
                    center,
                    radius,
                    start_angle_radians: angle,
                    sweep_radians: if mirror {
                        -sweep_radians
                    } else {
                        sweep_radians
                    },
                }
            }
        }
    }
}

impl RoadSide {
    fn index(self) -> usize {
        match self {
            Self::North => 0,
            Self::East => 1,
            Self::South => 2,
            Self::West => 3,
        }
    }

    fn from_index(index: usize) -> Self {
        match index % 4 {
            0 => Self::North,
            1 => Self::East,
            2 => Self::South,
            _ => Self::West,
        }
    }
}

impl RoadPiece {
    pub fn rotated(&self, quarter_turns: i32) -> Self {
        self.transformed(quarter_turns.rem_euclid(4) as u8, false)
    }

    pub fn mirrored(&self) -> Self {
        self.transformed(0, true)
    }

    fn transformed(&self, turns: u8, mirror: bool) -> Self {
        let tile_px = crate::constants::grid::TEXTURE_PIXELS_PER_TILE as f64;
        let source_width = f64::from(self.footprint.width_tiles) * tile_px;
        let source_height = f64::from(self.footprint.height_tiles) * tile_px;
        let (mut width_tiles, mut height_tiles) =
            (self.footprint.width_tiles, self.footprint.height_tiles);
        for _ in 0..turns {
            (width_tiles, height_tiles) = (height_tiles, width_tiles);
        }
        let footprint = RoadFootprint {
            width_tiles,
            height_tiles,
            mask: self
                .footprint
                .mask
                .iter()
                .map(|[source_x, source_z]| {
                    let mut x = *source_x;
                    let mut z = *source_z;
                    let (mut width, mut height) =
                        (self.footprint.width_tiles, self.footprint.height_tiles);
                    if mirror {
                        x = width - 1 - x;
                    }
                    for _ in 0..turns {
                        (x, z) = (height - 1 - z, x);
                        (width, height) = (height, width);
                    }
                    [x, z]
                })
                .collect(),
        };
        let connectors =
            self.connectors
                .iter()
                .map(|connector| {
                    let center = connector_point(connector, source_width, source_height)
                        .transformed(source_width, source_height, turns, mirror);
                    let mut side = connector.side;
                    if mirror {
                        side = match side {
                            RoadSide::East => RoadSide::West,
                            RoadSide::West => RoadSide::East,
                            side => side,
                        };
                    }
                    side = RoadSide::from_index((side.index() + usize::from(turns)) % 4);
                    let mut lanes = connector
                        .signature
                        .lanes
                        .iter()
                        .map(|lane| {
                            let point = connector_lane_point(
                                connector,
                                source_width,
                                source_height,
                                lane.lateral_offset_px,
                            )
                            .transformed(
                                source_width,
                                source_height,
                                turns,
                                mirror,
                            );
                            RoadLaneSignature {
                                lane_type: lane.lane_type,
                                direction: lane.direction,
                                lateral_offset_px: if matches!(
                                    side,
                                    RoadSide::North | RoadSide::South
                                ) {
                                    point.x - center.x
                                } else {
                                    point.z - center.z
                                },
                            }
                        })
                        .collect::<Vec<_>>();
                    lanes.sort_by(compare_lane_signatures);
                    RoadConnector {
                        id: connector.id.clone(),
                        side,
                        offset_px: if matches!(side, RoadSide::North | RoadSide::South) {
                            center.x
                        } else {
                            center.z
                        },
                        signature: RoadSignature {
                            profile: connector.signature.profile.clone(),
                            lanes,
                        },
                        height_steps: connector.height_steps,
                    }
                })
                .collect();
        let lanes = self
            .lanes
            .iter()
            .map(|lane| RoadLane {
                id: lane.id.clone(),
                lane_type: lane.lane_type,
                direction: lane.direction,
                speed_kmh: lane.speed_kmh,
                from_lane_type: lane.from_lane_type,
                to_lane_type: lane.to_lane_type,
                from: lane.from.clone(),
                to: lane.to.clone(),
                segments: lane
                    .segments
                    .iter()
                    .map(|segment| segment.transformed(source_width, source_height, turns, mirror))
                    .collect(),
            })
            .collect();
        Self {
            schema_version: self.schema_version,
            id: self.id.clone(),
            profile: self.profile.clone(),
            shape: self.shape.clone(),
            footprint,
            heights: self.heights.clone(),
            connectors,
            lanes,
            mesh_hints: self.mesh_hints.clone(),
        }
    }
}

fn connector_lane_point(
    connector: &RoadConnector,
    width_px: f64,
    height_px: f64,
    lateral_offset_px: f64,
) -> RoadPoint {
    match connector.side {
        RoadSide::North => RoadPoint {
            x: connector.offset_px + lateral_offset_px,
            z: 0.0,
        },
        RoadSide::East => RoadPoint {
            x: width_px,
            z: connector.offset_px + lateral_offset_px,
        },
        RoadSide::South => RoadPoint {
            x: connector.offset_px + lateral_offset_px,
            z: height_px,
        },
        RoadSide::West => RoadPoint {
            x: 0.0,
            z: connector.offset_px + lateral_offset_px,
        },
    }
}

fn compare_lane_signatures(
    left: &RoadLaneSignature,
    right: &RoadLaneSignature,
) -> std::cmp::Ordering {
    left.lateral_offset_px
        .total_cmp(&right.lateral_offset_px)
        .then_with(|| {
            let left_order = match left.direction {
                RoadConnectorDirection::In => 0,
                RoadConnectorDirection::Out => 1,
            };
            let right_order = match right.direction {
                RoadConnectorDirection::In => 0,
                RoadConnectorDirection::Out => 1,
            };
            left_order.cmp(&right_order)
        })
        .then_with(|| {
            let left_order = match left.lane_type {
                RoadLaneType::Aux => 0,
                RoadLaneType::Drive => 1,
                RoadLaneType::Sidewalk => 2,
                RoadLaneType::Stop => 3,
            };
            let right_order = match right.lane_type {
                RoadLaneType::Aux => 0,
                RoadLaneType::Drive => 1,
                RoadLaneType::Sidewalk => 2,
                RoadLaneType::Stop => 3,
            };
            left_order.cmp(&right_order)
        })
}

fn connector_point(connector: &RoadConnector, width_px: f64, height_px: f64) -> RoadPoint {
    match connector.side {
        RoadSide::North => RoadPoint {
            x: connector.offset_px,
            z: 0.0,
        },
        RoadSide::East => RoadPoint {
            x: width_px,
            z: connector.offset_px,
        },
        RoadSide::South => RoadPoint {
            x: connector.offset_px,
            z: height_px,
        },
        RoadSide::West => RoadPoint {
            x: 0.0,
            z: connector.offset_px,
        },
    }
}

pub fn load_road_catalog(json: &str) -> Result<RoadCatalog, serde_json::Error> {
    serde_json::from_str(json)
}

pub fn load_builtin_road_catalog() -> Result<RoadCatalog, serde_json::Error> {
    load_road_catalog(include_str!("../../../assets/roads/catalog.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_lane_endpoints_match_signatures(piece: &RoadPiece) {
        let tolerance_px = crate::constants::debug::ROAD_CURVE_CONTINUITY_TOLERANCE_METERS
            / crate::constants::grid::METERS_PER_PIXEL;
        for lane in &piece.lanes {
            let from = piece
                .connectors
                .iter()
                .find(|connector| connector.id == lane.from)
                .expect("lane start connector exists");
            let start = match lane.segments.first().expect("lane has segments") {
                RoadCurveSegment::Line { start, .. }
                | RoadCurveSegment::Cubic { start, .. }
                | RoadCurveSegment::Arc { start, .. } => *start,
            };
            let start_type = lane.from_lane_type.unwrap_or(lane.lane_type);
            assert!(from.signature.lanes.iter().any(|signature| {
                if signature.direction != RoadConnectorDirection::In
                    || signature.lane_type != start_type
                {
                    return false;
                }
                let expected = connector_lane_point(
                    from,
                    f64::from(piece.footprint.width_tiles)
                        * f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE),
                    f64::from(piece.footprint.height_tiles)
                        * f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE),
                    signature.lateral_offset_px,
                );
                (expected.x - start.x).hypot(expected.z - start.z) <= tolerance_px
            }));

            let to = piece
                .connectors
                .iter()
                .find(|connector| connector.id == lane.to)
                .expect("lane end connector exists");
            let end = match lane.segments.last().expect("lane has segments") {
                RoadCurveSegment::Line { end, .. }
                | RoadCurveSegment::Cubic { end, .. }
                | RoadCurveSegment::Arc { end, .. } => *end,
            };
            let end_type = lane.to_lane_type.unwrap_or(lane.lane_type);
            assert!(to.signature.lanes.iter().any(|signature| {
                if signature.direction != RoadConnectorDirection::Out
                    || signature.lane_type != end_type
                {
                    return false;
                }
                let expected = connector_lane_point(
                    to,
                    f64::from(piece.footprint.width_tiles)
                        * f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE),
                    f64::from(piece.footprint.height_tiles)
                        * f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE),
                    signature.lateral_offset_px,
                );
                (expected.x - end.x).hypot(expected.z - end.z) <= tolerance_px
            }));
        }
    }

    #[test]
    fn loads_and_transforms_the_full_generated_catalog() {
        let catalog = load_builtin_road_catalog().expect("generated catalog parses");
        assert_eq!(catalog.schema_version, 1);
        assert_eq!(catalog.pieces.len(), 44);
        for piece in &catalog.pieces {
            for turns in 0..4 {
                assert_eq!(
                    piece.rotated(turns).rotated(4 - turns),
                    *piece,
                    "rotation round trip for {}",
                    piece.id
                );
            }
            assert_eq!(
                piece.mirrored().mirrored(),
                *piece,
                "mirror for {}",
                piece.id
            );
            for turns in 0..4 {
                assert_lane_endpoints_match_signatures(&piece.rotated(turns));
            }
            assert_lane_endpoints_match_signatures(&piece.mirrored());
        }
    }

    #[test]
    fn rejects_invalid_catalog_json() {
        assert!(load_road_catalog("{").is_err());
    }
}
