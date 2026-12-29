/** planetFraming: menu camera horizon, view height and top for screen size, zoom and centering. */
import { MENU_PLANET } from "@vgdev/shared";

/** `center` 0 keeps the menu horizon, 1 puts the sphere in the middle. */
export function planetFraming(
  width: number,
  height: number,
  zoom: number,
  center = 0,
) {
  const landscape = width >= height;
  const horizon = landscape
    ? MENU_PLANET.landscapeHorizon
    : MENU_PLANET.portraitHorizon;
  const radius = landscape
    ? MENU_PLANET.landscapeRadius
    : MENU_PLANET.portraitRadius;
  const viewHeight = 1 / (radius * zoom);
  const orbitTop = 1 + horizon * viewHeight;
  const top = orbitTop + (viewHeight / 2 - orbitTop) * center;
  return { horizon, viewHeight, top };
}
