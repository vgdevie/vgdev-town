import { GAME_CONSTANTS } from "../constants.js";

const profiles = GAME_CONSTANTS.roads.profiles;
const pedestrianLaneTypes = ["sidewalk", "stop"] as const;
const noPedestrianLanes = [] as const;

export const ROAD_PROFILES = {
  local_2: { ...profiles.local2, nonTrafficLaneTypes: pedestrianLaneTypes },
  local_2_oneway: {
    ...profiles.local2Oneway,
    nonTrafficLaneTypes: pedestrianLaneTypes,
  },
  avenue_4: { ...profiles.avenue4, nonTrafficLaneTypes: pedestrianLaneTypes },
  highway_4: { ...profiles.highway4, nonTrafficLaneTypes: noPedestrianLanes },
  highway_6: { ...profiles.highway6, nonTrafficLaneTypes: noPedestrianLanes },
  ramp_1: { ...profiles.ramp1, nonTrafficLaneTypes: noPedestrianLanes },
} as const;

export type RoadProfileId = keyof typeof ROAD_PROFILES;
