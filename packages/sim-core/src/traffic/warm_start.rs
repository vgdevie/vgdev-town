//! Warm start: seeds vehicle positions along routes so traffic exists immediately.
use super::*;

impl TrafficSimulation {
    pub(super) fn warm_route_positions(
        &mut self,
        path: &[u32],
        start: f64,
        finish: f64,
        rate: f64,
        regions: &BTreeSet<[i32; 2]>,
    ) -> Vec<(usize, f64)> {
        if rate <= 0.0 || self.free_slots.is_empty() {
            return Vec::new();
        }
        let headway = rate.recip();
        let mut next = self.random_unit() * headway;
        let mut elapsed = 0.0;
        let mut positions = Vec::new();
        for (step, &lane) in path.iter().enumerate() {
            let lane_index = lane as usize;
            let lane = &self.lanes[lane_index];
            let begin = if step == 0 { start } else { 0.0 };
            let end = if step + 1 == path.len() {
                finish
            } else {
                lane.length_meters
            };
            let speed = self.warm_lane_speed(lane_index);
            let duration = (end - begin).max(0.0) / speed;
            if regions.contains(&lane.region)
                && lane.drivable
                && !lane.closed
                && self.lane_maneuvers[lane_index].is_empty()
                && self.merge_ends[lane_index].is_none()
            {
                if next < elapsed {
                    next += ((elapsed - next) / headway).ceil() * headway;
                }
                while next < elapsed + duration {
                    positions.push((step, begin + (next - elapsed) * speed));
                    if positions.len() >= self.free_slots.len() {
                        return positions;
                    }
                    next += headway;
                }
            }
            elapsed += duration;
        }
        positions
    }

    fn warm_lane_speed(&self, lane: usize) -> f64 {
        let lane = &self.lanes[lane];
        let speed = lane
            .speed_limit_meters_per_second
            .min(VehicleType::Truck.max_speed_meters_per_second());
        if lane.profile == "dirt" || lane.profile.starts_with("street") {
            speed * traffic_constants::TRUCK_SLOW_ROAD_SPEED_MULTIPLIER
        } else {
            speed
        }
    }

    pub(super) fn spawn_warm_agent(
        &mut self,
        vehicle: VehicleType,
        path: &[u32],
        step: usize,
        position: f64,
    ) -> Option<usize> {
        let lane = path[step] as usize;
        if self.free_slots.is_empty()
            || !self.lane_available(lane as u32)
            || !self.has_spawn_gap(lane, position)
        {
            return None;
        }
        let destination = *path.last().expect("warm route contains a destination");
        let slot = self.initialize_agent(vehicle, lane, position, destination, true);
        self.routes[slot].extend_from_slice(&path[step + 1..]);
        self.speed[slot] = self.desired_speed(slot);
        self.register_agent_on_lane(slot, lane);
        Some(slot)
    }
}
