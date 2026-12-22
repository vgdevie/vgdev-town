import { Engine } from "@babylonjs/core/Engines/engine.js";
import { MENU_PLANET } from "@vgdev/shared";
import type { SavedCitySlot } from "../autosave";
import { createMenuPlanetScene } from "./scene";
import { planetDirection } from "./city-location";
import "./city-menu.css";

export interface CityMenu {
  setCities(cities: readonly SavedCitySlot[], selectedId?: string): void;
  focusCity(id: string): void;
  dispose(): void;
}

export function createCityMenu(
  container: HTMLElement,
  cities: readonly SavedCitySlot[],
  onSelect: (id: string) => void,
): CityMenu {
  const root = document.createElement("section");
  root.className = "city-planet-menu";
  root.setAttribute("aria-label", "Saved cities on the planet");
  const canvas = document.createElement("canvas");
  canvas.className = "city-planet-menu__canvas";
  canvas.setAttribute("aria-hidden", "true");
  const markers = document.createElement("div");
  markers.className = "city-planet-menu__markers";
  root.append(canvas, markers);
  container.prepend(root);

  const engine = new Engine(canvas, false, { alpha: false });
  if (engine.webGLVersion !== 2) {
    engine.dispose();
    root.remove();
    throw new Error("The city planet menu requires WebGL2.");
  }
  engine.maxFPS = MENU_PLANET.maxFps;
  engine.renderEvenInBackground = false;
  const planet = createMenuPlanetScene(engine, canvas, MENU_PLANET.initialYaw);
  const markerButtons = new Map<string, HTMLButtonElement>();
  const resize = new ResizeObserver(() => {
    engine.setSize(
      Math.max(1, canvas.clientWidth),
      Math.max(1, canvas.clientHeight),
    );
  });
  resize.observe(canvas);

  function setCities(
    nextCities: readonly SavedCitySlot[],
    selectedId?: string,
  ) {
    markers.replaceChildren();
    markerButtons.clear();
    for (const city of nextCities) {
      if (!city.metadata.worldJson.planet) continue;
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "city-planet-menu__marker";
      marker.dataset.cityId = city.id;
      marker.setAttribute("aria-label", city.name);
      marker.setAttribute("aria-pressed", String(city.id === selectedId));
      marker.title = city.name;
      const label = document.createElement("span");
      label.textContent = city.name;
      marker.append(label);
      marker.addEventListener("click", () => onSelect(city.id));
      markers.append(marker);
      markerButtons.set(city.id, marker);
    }
    if (selectedId) focusCity(selectedId);
  }

  function focusCity(id: string) {
    const city = cities.find((candidate) => candidate.id === id);
    if (!city?.metadata.worldJson.planet) return;
    planet.motion.focus(planetDirection(city.metadata.worldJson.planet));
  }

  function updateMarkers() {
    const { yaw, pitch, zoom } = planet.motion.pose;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const radius =
      width >= height
        ? MENU_PLANET.landscapeRadius
        : MENU_PLANET.portraitRadius;
    const scale = height * radius * zoom;
    for (const city of cities) {
      const marker = markerButtons.get(city.id);
      const location = city.metadata.worldJson.planet;
      if (!marker || !location) continue;
      const [x, y, z] = planetDirection(location);
      const viewX = cy * x + sy * sp * y + sy * cp * z;
      const viewY = cp * y - sp * z;
      const viewZ = -sy * x + cy * sp * y + cy * cp * z;
      const screenX = width / 2 + viewX * scale;
      const screenY = height / 2 - viewY * scale;
      const visible =
        viewZ < -0.02 &&
        screenX >= 0 &&
        screenX <= width &&
        screenY >= 0 &&
        screenY <= height;
      marker.hidden = !visible;
      if (!visible) continue;
      marker.style.left = `${screenX}px`;
      marker.style.top = `${screenY}px`;
      marker.style.zIndex = String(
        1000 -
          Math.round(Math.hypot(screenX - width / 2, screenY - height / 2)),
      );
    }
  }

  let elapsed = 0;
  let previous = performance.now();
  engine.runRenderLoop(() => {
    const now = performance.now();
    const seconds = Math.min((now - previous) / 1000, 0.1);
    elapsed += seconds;
    previous = now;
    planet.motion.advance(now, seconds);
    planet.render(elapsed);
    updateMarkers();
  });
  planet.motion.listen(canvas, new AbortController().signal);
  void planet.ready().catch((error: unknown) => {
    console.error("Unable to compile the city planet menu.", error);
  });
  setCities(cities);

  return {
    setCities(nextCities, selectedId) {
      cities = nextCities;
      setCities(nextCities, selectedId);
    },
    focusCity,
    dispose() {
      resize.disconnect();
      engine.stopRenderLoop();
      planet.dispose();
      engine.dispose();
      root.remove();
    },
  };
}
