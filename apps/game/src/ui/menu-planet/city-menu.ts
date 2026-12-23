import { Engine } from "@babylonjs/core/Engines/engine.js";
import { MENU_PLANET } from "@vgdev/shared";
import type { SavedCitySlot } from "../autosave";
import { createMenuPlanetScene } from "./scene";
import { planetDirection } from "./city-location";
import { planetFraming } from "./framing";
import { angleDelta, planetFocusPose } from "./gestures";
import "./city-menu.css";

export interface CityMenu {
  setCities(cities: readonly SavedCitySlot[], selectedId?: string): void;
  focusCity(id: string): void;
  flight(id: string, returning: boolean): (amount: number) => void;
  ready: Promise<void>;
  dispose(): void;
}

export function createCityMenu(
  container: HTMLElement,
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
  let cities: readonly SavedCitySlot[] = [];
  let displayedSelectionId: string | undefined;
  let focusedCityId: string | undefined;
  let flight: { pose: typeof planet.motion.pose; amount: number } | undefined;
  const resize = new ResizeObserver(() => {
    engine.setSize(
      Math.max(1, Math.round(canvas.clientWidth * MENU_PLANET.renderScale)),
      Math.max(1, Math.round(canvas.clientHeight * MENU_PLANET.renderScale)),
    );
    if (focusedCityId) focusCity(focusedCityId);
  });
  resize.observe(canvas);

  function rebuildMarkers(nextCities: readonly SavedCitySlot[]) {
    markers.replaceChildren();
    markerButtons.clear();
    for (const city of nextCities) {
      if (!city.metadata.worldJson?.planet) continue;
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "city-planet-menu__marker";
      marker.hidden = true;
      marker.dataset.cityId = city.id;
      marker.setAttribute("aria-label", city.name);
      marker.title = city.name;
      const label = document.createElement("span");
      label.textContent = city.name;
      marker.append(label);
      marker.addEventListener("click", (event) => {
        if (event.detail === 0) onSelect(city.id);
      });
      markers.append(marker);
      markerButtons.set(city.id, marker);
    }
  }

  function focusCity(id: string, immediate = false) {
    const city = cities.find((candidate) => candidate.id === id);
    const location = city?.metadata.worldJson?.planet;
    if (!location) return;
    focusedCityId = id;
    const { horizon, viewHeight } = planetFraming(
      canvas.clientWidth,
      canvas.clientHeight,
      planet.motion.pose.zoom,
    );
    const targetHeight = MENU_PLANET.cityMarkerTargetHeight;
    planet.motion.focus(
      planetDirection(location),
      1 - (targetHeight - horizon) * viewHeight,
      immediate,
    );
  }

  function updateMarkers() {
    const { yaw, pitch, zoom } = planet.motion.pose;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const { horizon, viewHeight } = planetFraming(width, height, zoom);
    const scale = height / viewHeight;
    for (const city of cities) {
      const marker = markerButtons.get(city.id);
      const location = city.metadata.worldJson?.planet;
      if (!marker || !location) continue;
      const [x, y, z] = planetDirection(location);
      // The shader maps view to planet space; its transpose projects markers back.
      const viewX = cy * x - sy * z;
      const yawDepth = sy * x + cy * z;
      const viewY = cp * y + sp * yawDepth;
      const viewZ = cp * yawDepth - sp * y;
      const screenX = width / 2 + viewX * scale;
      const screenY = height * horizon + (1 - viewY) * scale;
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
      marker.style.zIndex = String(Math.round(-viewZ * scale));
    }
  }

  let elapsed = 0;
  let previous = performance.now();
  let firstRender: (() => void) | undefined;
  const ready = planet.ready().then(
    () =>
      new Promise<void>((resolve) => {
        firstRender = resolve;
      }),
  );
  engine.runRenderLoop(() => {
    const now = performance.now();
    const seconds = Math.min((now - previous) / 1000, 0.1);
    elapsed += seconds;
    previous = now;
    if (flight) {
      planet.render(elapsed, flight.pose, flight.amount);
    } else {
      planet.motion.advance(now, seconds);
      planet.render(elapsed);
      updateMarkers();
    }
    firstRender?.();
    firstRender = undefined;
  });
  const life = new AbortController();
  planet.motion.listen(root, life.signal, {
    onGrab() {
      focusedCityId = undefined;
    },
    tapAction(event) {
      if (!(event.target instanceof HTMLElement)) return undefined;
      const marker = event.target.closest<HTMLElement>(
        ".city-planet-menu__marker",
      );
      const id = marker?.dataset.cityId;
      return id ? () => onSelect(id) : undefined;
    },
  });
  void ready.catch((error: unknown) => {
    console.error("Unable to compile the city planet menu.", error);
  });
  return {
    setCities(nextCities, selectedId) {
      if (cities !== nextCities) rebuildMarkers(nextCities);
      cities = nextCities;
      for (const [id, marker] of markerButtons) {
        marker.setAttribute("aria-pressed", String(id === selectedId));
      }
      if (selectedId !== displayedSelectionId) {
        focusedCityId = undefined;
        if (selectedId) focusCity(selectedId);
        if (!focusedCityId) planet.motion.clearFocus();
        displayedSelectionId = selectedId;
      }
    },
    focusCity,
    flight(id, returning) {
      if (returning) focusCity(id, true);
      const start = planet.motion.pose;
      const location = cities.find(({ id: cityId }) => cityId === id)?.metadata
        .worldJson?.planet;
      const target = location
        ? planetFocusPose(planetDirection(location), 0)
        : start;
      const yawDelta = angleDelta(target.yaw, start.yaw);
      markers.hidden = true;
      return (amount) => {
        if (amount === 0) {
          flight = undefined;
          markers.hidden = false;
        } else {
          flight = {
            amount,
            pose: {
              yaw: start.yaw + yawDelta * amount,
              pitch: start.pitch + (target.pitch - start.pitch) * amount,
              zoom:
                start.zoom +
                (MENU_PLANET.flight.planetZoom - start.zoom) * amount,
            },
          };
        }
      };
    },
    ready,
    dispose() {
      life.abort();
      resize.disconnect();
      engine.stopRenderLoop();
      planet.dispose();
      engine.dispose();
      root.remove();
    },
  };
}
