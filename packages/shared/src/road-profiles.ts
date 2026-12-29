/** Road profiles (widths, lanes, speeds) built from shared constants. */
import { GAME_CONSTANTS } from "../constants.js";

const profiles = GAME_CONSTANTS.roads.profiles;
const pedestrianLaneTypes = ["sidewalk", "stop"] as const;
const noPedestrianLanes = [] as const;

export const ROAD_PROFILES = {
  dirt: { ...profiles.dirt, nonTrafficLaneTypes: noPedestrianLanes },
  street: { ...profiles.street, nonTrafficLaneTypes: pedestrianLaneTypes },
  street_oneway: {
    ...profiles.streetOneway,
    nonTrafficLaneTypes: pedestrianLaneTypes,
  },
  regional: { ...profiles.regional, nonTrafficLaneTypes: noPedestrianLanes },
  transit: { ...profiles.transit, nonTrafficLaneTypes: pedestrianLaneTypes },
  transit_oneway: {
    ...profiles.transitOneway,
    nonTrafficLaneTypes: pedestrianLaneTypes,
  },
  highway: { ...profiles.highway, nonTrafficLaneTypes: noPedestrianLanes },
  ramp: { ...profiles.ramp, nonTrafficLaneTypes: noPedestrianLanes },
} as const;

export type RoadProfileId = keyof typeof ROAD_PROFILES;
