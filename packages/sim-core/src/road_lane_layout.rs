//! Равномерная раскладка полос склеенных попутных проезжих частей.
//!
//! Группа из N склеенных кусков считается одной проезжей частью: внешние
//! обочины сохраняют ширину одиночного куска, а все полосы делят оставшуюся
//! ширину поровну. Точки полос на краях тайлов («слоты») сдвигаются вдоль
//! своего края, поэтому соседние по ходу тайлы делят один и тот же сдвиг.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use super::*;
use crate::road_catalog::{RoadCurveSegment, RoadLaneType, RoadPiece};

type PointKey = (i64, i64, i32);

const KEY_SCALE: f64 = 1024.0;

#[derive(Clone, Copy, Debug, PartialEq)]
struct SlotLayout {
    offset: (f64, f64),
    /// Ось края тайла, вдоль которой сдвигается слот (мировые пиксели).
    axis: (f64, f64),
    /// Ширина полосы, измеренная вдоль края тайла.
    edge_width: f64,
    native_edge_width: f64,
}

#[derive(Clone, Debug)]
struct LayoutLane {
    road: PlacedRoad,
    start: (f64, f64),
    end: (f64, f64),
    start_key: PointKey,
    end_key: PointKey,
}

#[derive(Clone, Debug)]
struct LayoutGroup {
    members: BTreeSet<PlacedRoad>,
    /// Основные полосы группы по порядку поперёк направления движения.
    main_lanes: Vec<LayoutLane>,
}

/// Сдвиги слотов склеенных кусков после согласования с соседями по ходу.
#[derive(Clone, Debug, Default)]
pub struct LaneLayouts {
    slots: BTreeMap<(PlacedRoad, PointKey), SlotLayout>,
    groups: Vec<LayoutGroup>,
    /// Одиночные куски между склейками (внешний угол поворота): берут сдвиги соседей.
    pub(crate) flexible: BTreeSet<PlacedRoad>,
}

/// Полоса в локальных пикселях куска. Концы лежат на краях тайлов; ширина
/// концов измеряется вдоль края (`*_axis`), поэтому соседние полосы стыкуются без щелей.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderLayoutLane {
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub start_axis: [f64; 2],
    pub end_axis: [f64; 2],
    pub start_half_width: f64,
    pub end_half_width: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderLayoutDivider {
    pub start: [f64; 2],
    pub end: [f64; 2],
}

/// Раскладка одного куска в его локальных пикселях (x вправо, z вниз).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderLaneLayout {
    pub road: PlacedRoad,
    pub lanes: Vec<RenderLayoutLane>,
    pub dividers: Vec<RenderLayoutDivider>,
}

fn tile_pixels() -> f64 {
    f64::from(crate::constants::grid::TEXTURE_PIXELS_PER_TILE)
}

fn world_pixels(road: &PlacedRoad, point: crate::road_catalog::RoadPoint) -> (f64, f64) {
    (
        f64::from(road.x) * tile_pixels() + point.x,
        (f64::from(road.z) + 1.0) * tile_pixels() - point.z,
    )
}

fn local_pixels(road: &PlacedRoad, point: (f64, f64)) -> [f64; 2] {
    [
        point.0 - f64::from(road.x) * tile_pixels(),
        (f64::from(road.z) + 1.0) * tile_pixels() - point.1,
    ]
}

fn point_key(point: (f64, f64), height: i32) -> PointKey {
    (
        (point.0 * KEY_SCALE).round() as i64,
        (point.1 * KEY_SCALE).round() as i64,
        height,
    )
}

fn connector_height(piece: &RoadPiece, connector_id: &str) -> i32 {
    piece
        .connectors
        .iter()
        .find(|connector| connector.id == connector_id)
        .map_or(0, |connector| connector.height_steps)
}

fn drive_lanes(road: &PlacedRoad, piece: &RoadPiece) -> Vec<LayoutLane> {
    piece
        .lanes
        .iter()
        .filter(|lane| lane.lane_type == RoadLaneType::Drive)
        .filter_map(|lane| {
            let RoadCurveSegment::Line { start, .. } = *lane.segments.first()?;
            let RoadCurveSegment::Line { end, .. } = *lane.segments.last()?;
            let start = world_pixels(road, start);
            let end = world_pixels(road, end);
            let base = i32::from(road.base_height);
            Some(LayoutLane {
                road: road.clone(),
                start,
                end,
                start_key: point_key(start, base + connector_height(piece, &lane.from)),
                end_key: point_key(end, base + connector_height(piece, &lane.to)),
            })
        })
        .collect()
}

/// Основная полоса идёт строго по оси или под 45°; остальные — переходы между слотами.
fn is_main(lane: &LayoutLane) -> bool {
    let dx = lane.end.0 - lane.start.0;
    let dz = lane.end.1 - lane.start.1;
    let tolerance = 1.0 / KEY_SCALE;
    (dx.abs() > tolerance || dz.abs() > tolerance)
        && (dx.abs() <= tolerance
            || dz.abs() <= tolerance
            || (dx.abs() - dz.abs()).abs() <= tolerance)
}

fn unit(vector: (f64, f64)) -> Option<(f64, f64)> {
    let length = vector.0.hypot(vector.1);
    (length > f64::EPSILON).then(|| (vector.0 / length, vector.1 / length))
}

fn dot(first: (f64, f64), second: (f64, f64)) -> f64 {
    first.0 * second.0 + first.1 * second.1
}

/// Ось края тайла, на котором лежит слот.
fn edge_axis(point: (f64, f64)) -> (f64, f64) {
    let on_vertical =
        (point.0 / tile_pixels() - (point.0 / tile_pixels()).round()).abs() <= 1.0 / KEY_SCALE;
    if on_vertical {
        (0.0, 1.0)
    } else {
        (1.0, 0.0)
    }
}

struct SlotInput {
    road: PlacedRoad,
    point: (f64, f64),
    key: PointKey,
}

fn layout_side(
    slots: &[SlotInput],
    direction: (f64, f64),
    profile: &crate::road_profiles::RoadProfile,
    result: &mut BTreeMap<(PlacedRoad, PointKey), SlotLayout>,
) -> bool {
    let right = (direction.1, -direction.0);
    let diagonal = direction.0.abs() > f64::EPSILON && direction.1.abs() > f64::EPSILON;
    let strip_width = tile_pixels() / (direction.0.abs() + direction.1.abs());
    let lane_width = f64::from(if diagonal {
        profile.diagonal_lane_width_pixels
    } else {
        profile.lane_width_pixels
    });
    let mut by_member = BTreeMap::<&PlacedRoad, Vec<f64>>::new();
    for slot in slots {
        by_member
            .entry(&slot.road)
            .or_default()
            .push(dot(slot.point, right));
    }
    let counts = by_member.values().map(Vec::len).collect::<BTreeSet<_>>();
    if by_member.len() < 2 || counts.len() != 1 {
        return false;
    }
    let per_member = counts.into_iter().next().unwrap_or_default() as f64;
    let centers = by_member
        .values()
        .map(|values| values.iter().sum::<f64>() / values.len() as f64)
        .collect::<Vec<_>>();
    let left = centers.iter().copied().fold(f64::INFINITY, f64::min) - strip_width / 2.0;
    let right_edge = centers.iter().copied().fold(f64::NEG_INFINITY, f64::max) + strip_width / 2.0;
    let margin = (strip_width - per_member * lane_width) / 2.0;
    let pitch = (right_edge - left - margin * 2.0) / slots.len() as f64;
    let mut ordered = slots.iter().collect::<Vec<_>>();
    ordered.sort_by(|first, second| {
        dot(first.point, right)
            .total_cmp(&dot(second.point, right))
            .then_with(|| first.key.cmp(&second.key))
    });
    for (rank, slot) in ordered.into_iter().enumerate() {
        let target = left + margin + pitch * (rank as f64 + 0.5);
        let axis = edge_axis(slot.point);
        let projection = dot(axis, right);
        if projection.abs() <= f64::EPSILON {
            return false;
        }
        let along = (target - dot(slot.point, right)) / projection;
        result.insert(
            (slot.road.clone(), slot.key),
            SlotLayout {
                offset: (axis.0 * along, axis.1 * along),
                axis,
                edge_width: pitch / projection.abs(),
                native_edge_width: lane_width / projection.abs(),
            },
        );
    }
    true
}

fn layout_group(
    index: &CatalogIndex,
    members: &[PlacedRoad],
    raw: &mut BTreeMap<(PlacedRoad, PointKey), SlotLayout>,
) -> Result<Option<LayoutGroup>, WorldError> {
    let mut lanes = Vec::new();
    let mut profile_id = None;
    for member in members {
        let piece = definition(index, member)?;
        if !matches!(
            piece.shape.as_str(),
            "straight" | "slope" | "diag" | "diag_in"
        ) || profile_id.is_some_and(|id: &str| id != piece.profile)
        {
            return Ok(None);
        }
        profile_id = Some(piece.profile.as_str());
        lanes.extend(drive_lanes(member, piece));
    }
    let Some(profile) = profile_id.and_then(road_profile) else {
        return Ok(None);
    };
    let main_lanes = lanes
        .iter()
        .filter(|lane| is_main(lane))
        .collect::<Vec<_>>();
    let Some(direction) = main_lanes
        .first()
        .and_then(|lane| unit((lane.end.0 - lane.start.0, lane.end.1 - lane.start.1)))
    else {
        return Ok(None);
    };
    let tolerance = 1.0 / KEY_SCALE;
    if main_lanes.iter().any(|lane| {
        unit((lane.end.0 - lane.start.0, lane.end.1 - lane.start.1))
            .is_none_or(|other| (dot(other, direction).abs() - 1.0).abs() > tolerance)
    }) {
        return Ok(None);
    }
    let mut sides = [BTreeMap::new(), BTreeMap::new()];
    for lane in &main_lanes {
        let ends = [(lane.start, lane.start_key), (lane.end, lane.end_key)];
        let (back, front) = if dot(ends[0].0, direction) <= dot(ends[1].0, direction) {
            (ends[0], ends[1])
        } else {
            (ends[1], ends[0])
        };
        for (side, (point, key)) in sides.iter_mut().zip([back, front]) {
            side.entry((lane.road.clone(), key)).or_insert(SlotInput {
                road: lane.road.clone(),
                point,
                key,
            });
        }
    }
    let mut layout = BTreeMap::new();
    for side in sides {
        let slots = side.into_values().collect::<Vec<_>>();
        if !layout_side(&slots, direction, profile, &mut layout) {
            return Ok(None);
        }
    }
    raw.extend(layout);
    Ok(Some(LayoutGroup {
        members: members.iter().cloned().collect(),
        main_lanes: ordered_main_lanes(main_lanes.into_iter().cloned()),
    }))
}

/// Считает раскладку для всех параллельных групп. Слот на стыке двух склеенных
/// кусков получает среднее их сдвигов, на стыке с обычным куском — без сдвига,
/// так что полосы непрерывны по ходу движения.
pub fn compute_lane_layouts(
    roads: &[PlacedRoad],
    merges: &RoadMergeMap,
) -> Result<LaneLayouts, WorldError> {
    let index = catalog()?;
    let mut raw = BTreeMap::new();
    let mut groups = Vec::new();
    for group in &merges.parallel_groups {
        if let Some(layout) = layout_group(index, &group.members, &mut raw)? {
            groups.push(layout);
        }
    }
    if raw.is_empty() {
        return Ok(LaneLayouts::default());
    }
    let laid_out = raw
        .keys()
        .map(|(road, _)| road.clone())
        .collect::<BTreeSet<_>>();
    let mut road_keys = BTreeMap::<PlacedRoad, BTreeSet<PointKey>>::new();
    let mut owners = BTreeMap::<PointKey, BTreeSet<PlacedRoad>>::new();
    for road in roads {
        let piece = definition(index, road)?;
        let keys = road_keys.entry(road.clone()).or_default();
        for lane in drive_lanes(road, piece) {
            for key in [lane.start_key, lane.end_key] {
                keys.insert(key);
                owners.entry(key).or_default().insert(road.clone());
            }
        }
    }
    let laid_out_at = |key: &PointKey, road: &PlacedRoad| {
        owners.get(key).into_iter().flatten().any(|other| {
            other != road && laid_out.contains(other) && raw.contains_key(&(other.clone(), *key))
        })
    };
    let mut flexible = BTreeSet::new();
    for road in roads {
        if laid_out.contains(road)
            || !matches!(
                definition(index, road)?.shape.as_str(),
                "straight" | "slope" | "diag" | "diag_in"
            )
        {
            continue;
        }
        let keys = &road_keys[road];
        if !keys.is_empty() && keys.iter().all(|key| laid_out_at(key, road)) {
            flexible.insert(road.clone());
        }
    }
    let mut slots = BTreeMap::new();
    for ((road, key), own) in &raw {
        let others = owners
            .get(key)
            .into_iter()
            .flatten()
            .filter(|other| *other != road && !flexible.contains(*other))
            .collect::<Vec<_>>();
        let layout = if others.iter().any(|other| !laid_out.contains(*other)) {
            SlotLayout {
                offset: (0.0, 0.0),
                edge_width: own.native_edge_width,
                ..*own
            }
        } else {
            let shared = others
                .iter()
                .filter_map(|other| raw.get(&((*other).clone(), *key)))
                .chain(std::iter::once(own))
                .collect::<Vec<_>>();
            average(&shared, own)
        };
        slots.insert((road.clone(), *key), layout);
    }
    for road in &flexible {
        for key in &road_keys[road] {
            let shared = owners[key]
                .iter()
                .filter_map(|other| slots.get(&(other.clone(), *key)))
                .collect::<Vec<_>>();
            if let Some(first) = shared.first() {
                let layout = average(&shared, first);
                slots.insert((road.clone(), *key), layout);
            }
        }
    }
    Ok(LaneLayouts {
        slots,
        groups,
        flexible,
    })
}

fn average(shared: &[&SlotLayout], own: &SlotLayout) -> SlotLayout {
    let count = shared.len() as f64;
    SlotLayout {
        offset: (
            shared.iter().map(|slot| slot.offset.0).sum::<f64>() / count,
            shared.iter().map(|slot| slot.offset.1).sum::<f64>() / count,
        ),
        edge_width: shared.iter().map(|slot| slot.edge_width).sum::<f64>() / count,
        ..*own
    }
}

impl LaneLayouts {
    pub fn is_empty(&self) -> bool {
        self.slots.is_empty()
    }

    fn slot(&self, road: &PlacedRoad, key: PointKey) -> Option<SlotLayout> {
        self.slots.get(&(road.clone(), key)).copied()
    }

    /// Сдвиг точки полосы куска в пикселях мира (ось z на север) или `None`, если точка не слот.
    pub fn offset_at(
        &self,
        road: &PlacedRoad,
        point: (f64, f64),
        height: i32,
    ) -> Option<(f64, f64)> {
        self.slot(road, point_key(point, height))
            .map(|slot| slot.offset)
    }

    fn shifted(&self, lane: &LayoutLane) -> ((f64, f64), (f64, f64), f64, f64) {
        let start = self.slot(&lane.road, lane.start_key);
        let end = self.slot(&lane.road, lane.end_key);
        let apply = |point: (f64, f64), slot: Option<SlotLayout>| {
            slot.map_or(point, |slot| {
                (point.0 + slot.offset.0, point.1 + slot.offset.1)
            })
        };
        (
            apply(lane.start, start),
            apply(lane.end, end),
            start.map_or(0.0, |slot| slot.edge_width),
            end.map_or(0.0, |slot| slot.edge_width),
        )
    }

    fn render_lane(&self, road: &PlacedRoad, lane: &LayoutLane) -> RenderLayoutLane {
        let (start, end, start_width, end_width) = self.shifted(lane);
        let axis = |key: PointKey, point: (f64, f64)| {
            let (x, z) = self
                .slot(&lane.road, key)
                .map_or_else(|| edge_axis(point), |slot| slot.axis);
            // Локальная ось z направлена на юг.
            [x, -z]
        };
        RenderLayoutLane {
            start: local_pixels(road, start),
            end: local_pixels(road, end),
            start_axis: axis(lane.start_key, lane.start),
            end_axis: axis(lane.end_key, lane.end),
            start_half_width: start_width / 2.0,
            end_half_width: end_width / 2.0,
        }
    }

    fn divider(
        &self,
        road: &PlacedRoad,
        left: &LayoutLane,
        right: &LayoutLane,
    ) -> RenderLayoutDivider {
        let (left_start, left_end, _, _) = self.shifted(left);
        let (mut right_start, mut right_end, _, _) = self.shifted(right);
        let distance =
            |first: (f64, f64), second: (f64, f64)| (first.0 - second.0).hypot(first.1 - second.1);
        if distance(left_start, right_end) < distance(left_start, right_start) {
            std::mem::swap(&mut right_start, &mut right_end);
        }
        let middle = |first: (f64, f64), second: (f64, f64)| {
            ((first.0 + second.0) / 2.0, (first.1 + second.1) / 2.0)
        };
        RenderLayoutDivider {
            start: local_pixels(road, middle(left_start, right_start)),
            end: local_pixels(road, middle(left_end, right_end)),
        }
    }

    /// Данные для отрисовки: полосы своего куска, соседние полосы через шов и разметка.
    pub fn render_layouts(
        &self,
        roads: &[PlacedRoad],
    ) -> Result<Vec<RenderLaneLayout>, WorldError> {
        let index = catalog()?;
        let mut result = Vec::new();
        for road in roads {
            let group = self
                .groups
                .iter()
                .find(|group| group.members.contains(road));
            if group.is_none() && !self.flexible.contains(road) {
                continue;
            }
            let own = drive_lanes(road, definition(index, road)?);
            let mut lanes = own
                .iter()
                .map(|lane| self.render_lane(road, lane))
                .collect::<Vec<_>>();
            let main_lanes = match group {
                Some(group) => group.main_lanes.clone(),
                None => ordered_main_lanes(own.iter().filter(|lane| is_main(lane)).cloned()),
            };
            let ranks = main_lanes
                .iter()
                .enumerate()
                .filter(|(_, lane)| lane.road == *road)
                .map(|(rank, _)| rank)
                .collect::<Vec<_>>();
            let (Some(&first), Some(&last)) = (ranks.first(), ranks.last()) else {
                continue;
            };
            for rank in [first.checked_sub(1), Some(last + 1)].into_iter().flatten() {
                if let Some(lane) = main_lanes.get(rank) {
                    lanes.push(self.render_lane(road, lane));
                }
            }
            let dividers = (first.saturating_sub(1)..=last)
                .filter_map(|rank| Some((main_lanes.get(rank)?, main_lanes.get(rank + 1)?)))
                .map(|(left, right)| self.divider(road, left, right))
                .collect();
            result.push(RenderLaneLayout {
                road: road.clone(),
                lanes,
                dividers,
            });
        }
        Ok(result)
    }
}

/// Основные полосы по порядку поперёк направления движения первой из них.
fn ordered_main_lanes(lanes: impl Iterator<Item = LayoutLane>) -> Vec<LayoutLane> {
    let mut ordered = lanes.collect::<Vec<_>>();
    let Some(direction) = ordered
        .first()
        .and_then(|lane| unit((lane.end.0 - lane.start.0, lane.end.1 - lane.start.1)))
    else {
        return ordered;
    };
    let right = (direction.1, -direction.0);
    let middle = |lane: &LayoutLane| {
        (
            (lane.start.0 + lane.end.0) / 2.0,
            (lane.start.1 + lane.end.1) / 2.0,
        )
    };
    ordered.sort_by(|first, second| {
        dot(middle(first), right)
            .total_cmp(&dot(middle(second), right))
            .then_with(|| first.road.cmp(&second.road))
    });
    ordered
}
#[cfg(test)]
mod tests {
    use super::*;

    fn placed(id: &str, x: i32, z: i32, rotation: u8) -> PlacedRoad {
        PlacedRoad {
            id: id.into(),
            x,
            z,
            rot_mirror: rotation,
            base_height: 0,
            flags: 0,
            regional_id: 0,
            overrides_index: crate::constants::world_format::NO_ROAD_OVERRIDES_INDEX as u16,
        }
    }

    fn across_positions(roads: &[PlacedRoad], layouts: &LaneLayouts, axis: usize) -> Vec<f64> {
        let index = catalog().unwrap();
        let mut positions = roads
            .iter()
            .flat_map(|road| drive_lanes(road, definition(index, road).unwrap()))
            .filter(is_main)
            .map(|lane| {
                let (start, _, _, _) = layouts.shifted(&lane);
                if axis == 0 {
                    start.0
                } else {
                    start.1
                }
            })
            .collect::<Vec<_>>();
        positions.sort_by(f64::total_cmp);
        positions.dedup_by(|first, second| (*first - *second).abs() < 1e-6);
        positions
    }

    fn assert_even(positions: &[f64], pitch: f64) {
        for pair in positions.windows(2) {
            assert!(
                (pair[1] - pair[0] - pitch).abs() < 1e-6,
                "uneven lanes {positions:?}, expected pitch {pitch}"
            );
        }
    }

    #[test]
    fn glued_straight_highways_space_all_lanes_evenly() {
        let tile = tile_pixels();
        let profile = road_profile("highway").unwrap();
        let margin = f64::from(profile.width_pixels - 2 * profile.lane_width_pixels) / 2.0;
        for count in 2..=3 {
            let roads = (0..count)
                .map(|x| placed("core:highway/straight", x, 0, 0))
                .collect::<Vec<_>>();
            let merges = compute_road_merges(&roads).unwrap();
            let layouts = compute_lane_layouts(&roads, &merges).unwrap();
            let positions = across_positions(&roads, &layouts, 0);
            let pitch = (tile * f64::from(count) - margin * 2.0) / f64::from(count * 2);
            assert_eq!(positions.len(), count as usize * 2);
            assert_even(&positions, pitch);
            assert!((positions[0] - margin - pitch / 2.0).abs() < 1e-6);
        }
    }

    #[test]
    fn glued_slopes_use_the_same_even_lane_layout_as_straights() {
        let roads = (0..2)
            .map(|x| placed("core:highway/slope", x, 0, 0))
            .collect::<Vec<_>>();
        let merges = compute_road_merges(&roads).unwrap();
        let layouts = compute_lane_layouts(&roads, &merges).unwrap();
        let positions = across_positions(&roads, &layouts, 0);
        let profile = road_profile("highway").unwrap();
        let margin = f64::from(profile.width_pixels - 2 * profile.lane_width_pixels) / 2.0;
        let pitch = (tile_pixels() * 2.0 - margin * 2.0) / 4.0;
        assert_eq!(positions.len(), 4);
        assert_even(&positions, pitch);
        assert_eq!(layouts.render_layouts(&roads).unwrap().len(), 2);
    }

    #[test]
    fn glued_diagonal_highways_space_all_lanes_evenly() {
        let mut reversed = placed("core:highway/diag", 0, 0, 2);
        reversed.flags = ONEWAY_REVERSE;
        let roads = vec![placed("core:highway/diag", 0, 0, 0), reversed];
        let merges = compute_road_merges(&roads).unwrap();
        assert_eq!(merges.parallel_groups.len(), 1);
        let layouts = compute_lane_layouts(&roads, &merges).unwrap();
        let index = catalog().unwrap();
        let right = (1.0 / 2f64.sqrt(), -1.0 / 2f64.sqrt());
        let mut across = roads
            .iter()
            .flat_map(|road| drive_lanes(road, definition(index, road).unwrap()))
            .filter(is_main)
            .flat_map(|lane| {
                let (start, end, _, _) = layouts.shifted(&lane);
                [dot(start, right), dot(end, right)]
            })
            .collect::<Vec<_>>();
        across.sort_by(f64::total_cmp);
        across.dedup_by(|first, second| (*first - *second).abs() < 1e-6);
        assert_eq!(across.len(), 4);
        let pitch = across[1] - across[0];
        assert!(pitch > f64::from(road_profile("highway").unwrap().diagonal_lane_width_pixels));
        assert_even(&across, pitch);
    }

    #[test]
    fn glued_lanes_stay_continuous_and_return_to_normal_at_a_single_piece() {
        let mut roads = (0..2)
            .flat_map(|x| (0..2).map(move |z| placed("core:highway/straight", x, z, 0)))
            .collect::<Vec<_>>();
        roads.push(placed("core:highway/straight", 0, 2, 0));
        let merges = compute_road_merges(&roads).unwrap();
        let layouts = compute_lane_layouts(&roads, &merges).unwrap();
        let index = catalog().unwrap();
        let shifted = |road: &PlacedRoad| {
            drive_lanes(road, definition(index, road).unwrap())
                .into_iter()
                .filter(is_main)
                .map(|lane| layouts.shifted(&lane))
                .collect::<Vec<_>>()
        };
        let tile = tile_pixels();
        // Внутри склейки по ходу сдвиг не меняется, на выходе к одиночному куску — исчезает.
        for (start, end, _, _) in shifted(&roads[0]) {
            assert!((start.0 - end.0).abs() < 1e-6);
            assert!(start.0 > 0.0 && start.0 < tile);
        }
        let last = shifted(&roads[1]);
        assert!(last
            .iter()
            .any(|(start, end, _, _)| (start.0 - end.0).abs() > 1e-6));
        for (start, end, _, _) in &last {
            let native = if start.1 > end.1 { *start } else { *end };
            assert!(
                [11.0, 21.0].iter().any(|x| (native.0 - x).abs() < 1e-6),
                "lane must meet the single piece at its normal slot, got {native:?}"
            );
        }
        assert!(layouts.render_layouts(&roads[4..]).unwrap().is_empty());
        let render = layouts.render_layouts(&roads[..1]).unwrap();
        assert_eq!(render.len(), 1);
        assert!(!render[0].dividers.is_empty());
        assert!(render[0].lanes.len() > 4);
    }
}
