import { MENU_PLANET } from "@vgdev/shared";

export function planetFraming(width: number, height: number, zoom: number) {
  const landscape = width >= height;
  const horizon = landscape
    ? MENU_PLANET.landscapeHorizon
    : MENU_PLANET.portraitHorizon;
  const radius = landscape
    ? MENU_PLANET.landscapeRadius
    : MENU_PLANET.portraitRadius;
  return { horizon, viewHeight: 1 / (radius * zoom) };
}
