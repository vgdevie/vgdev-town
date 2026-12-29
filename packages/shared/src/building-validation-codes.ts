/** Building validation code list and type derived from the shared JSON catalog. */
import buildingValidationCodes from "../building-validation-codes.json";

export const BUILDING_VALIDATION_CODES = Object.freeze(
  Object.keys(
    buildingValidationCodes,
  ) as (keyof typeof buildingValidationCodes)[],
);
export type BuildingValidationCode = keyof typeof buildingValidationCodes;
