/** createCityMenu: menu planet with city markers, selection, focusing and load progress. */
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { MENU_PLANET } from "@vgdev/shared";
import type { SavedCitySlot } from "../autosave";
import { createMenuPlanetScene } from "./scene";
import { planetDirection, type PlanetLocation } from "./city-location";
import { NEW_CITY_SITE_ID } from "./city-selection";
import { planetFraming } from "./framing";
import { angleDelta, planetFocusPose } from "./gestures";
import "./city-menu.css";

export type CityMenuLoad =
  | {
      id: string;
      percent: number;
      ready: boolean;
      /** Label shown while the point prepares a city, e.g. a new city's name. */
      name?: string;
    }
  | undefined;

export interface CityMenuOptions {
  /** Tap or keyboard activation of a planet point: load, enter, or create. */
  onActivate(id: string): void;
  /** Point left nearest the focus spot when a dragged planet comes to rest. */
  onSelect(id: string): void;
  labels: { newCity: string };
}

export interface CityMenu {
  setCities(
    cities: readonly SavedCitySlot[],
    selectedId: string | undefined,
    site: PlanetLocation | undefined,
  ): void;
  setLoad(load: CityMenuLoad): void;
  focusCity(id: string): void;
  flight(id: string, returning: boolean): (amount: number) => void;
  ready: Promise<void>;
  dispose(): void;
}

interface Marker {
  pin: HTMLDivElement;
  dot: HTMLButtonElement;
  label: HTMLSpanElement;
  name: string;
  location: PlanetLocation;
  /** Screen position from the last frame; undefined while hidden. */
  screen?: { x: number; y: number };
}

/** Outline around the city dot, filled according to `--load-percent`. */
function createProgressRing(): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const ring = document.createElementNS(namespace, "svg");
  ring.setAttribute("class", "city-planet-menu__ring");
  ring.setAttribute("viewBox", "0 0 36 36");
  ring.setAttribute("aria-hidden", "true");
  for (const part of ["track", "fill"]) {
    const circle = document.createElementNS(namespace, "circle");
    circle.setAttribute("class", `city-planet-menu__ring-${part}`);
    circle.setAttribute("cx", "18");
    circle.setAttribute("cy", "18");
    circle.setAttribute("r", "15");
    circle.setAttribute("pathLength", "100");
    ring.append(circle);
  }
  return ring;
}

export function createCityMenu(
  container: HTMLElement,
  { onActivate, onSelect, labels }: CityMenuOptions,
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
  const markerElements = new Map<string, Marker>();
  let cities: readonly SavedCitySlot[] = [];
  let site: PlanetLocation | undefined;
  let load: CityMenuLoad;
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

  function createMarker(id: string, name: string, location: PlanetLocation) {
    const pin = document.createElement("div");
    pin.className = "city-planet-menu__pin";
    pin.hidden = true;
    pin.dataset.cityId = id;
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "city-planet-menu__marker";
    if (id === NEW_CITY_SITE_ID)
      dot.classList.add("city-planet-menu__marker--new");
    dot.dataset.cityId = id;
    dot.setAttribute("aria-label", name);
    dot.title = name;
    const label = document.createElement("span");
    label.className = "city-planet-menu__name";
    label.textContent = name;
    dot.append(createProgressRing(), label);
    dot.addEventListener("click", (event) => {
      if (event.detail === 0) onActivate(id);
    });
    pin.append(dot);
    markers.append(pin);
    markerElements.set(id, { pin, dot, label, name, location });
  }

  function rebuildMarkers() {
    markers.replaceChildren();
    markerElements.clear();
    for (const city of cities) {
      const location = city.metadata.worldJson?.planet;
      if (location) createMarker(city.id, city.name, location);
    }
    if (site) createMarker(NEW_CITY_SITE_ID, labels.newCity, site);
    renderLoad();
  }

  function renderLoad() {
    for (const [id, marker] of markerElements) {
      const state = load?.id !== id ? "idle" : load.ready ? "ready" : "loading";
      marker.pin.dataset.state = state;
      const percent =
        state === "ready"
          ? 100
          : state === "loading"
            ? (load?.percent ?? 0)
            : 0;
      marker.pin.style.setProperty("--load-percent", String(percent));
      const name = state === "idle" ? marker.name : (load?.name ?? marker.name);
      marker.label.textContent = name;
      marker.dot.setAttribute("aria-label", name);
      marker.dot.title = name;
    }
  }

  function focusCity(id: string, immediate = false) {
    const location = markerElements.get(id)?.location;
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

  function updateMarkers(pose = planet.motion.pose, center = 0) {
    const { yaw, pitch, zoom } = pose;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const { viewHeight, top } = planetFraming(width, height, zoom, center);
    const scale = height / viewHeight;
    for (const marker of markerElements.values()) {
      const { pin, location } = marker;
      const [x, y, z] = planetDirection(location);
      // The shader maps view to planet space; its transpose projects markers back.
      const viewX = cy * x - sy * z;
      const yawDepth = sy * x + cy * z;
      const viewY = cp * y + sp * yawDepth;
      const viewZ = cp * yawDepth - sp * y;
      const screenX = width / 2 + viewX * scale;
      const screenY = (top - viewY) * scale;
      const visible =
        viewZ < -0.02 &&
        screenX >= 0 &&
        screenX <= width &&
        screenY >= 0 &&
        screenY <= height;
      pin.hidden = !visible;
      marker.screen = visible ? { x: screenX, y: screenY } : undefined;
      if (!visible) continue;
      pin.style.left = `${screenX}px`;
      pin.style.top = `${screenY}px`;
      pin.style.zIndex = String(Math.round(-viewZ * scale));
    }
  }

  let elapsed = 0;
  let previous = performance.now();
  let selectOnRest = false;

  function selectRestingPoint() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const targetX = width / 2;
    const targetY = height * MENU_PLANET.cityMarkerTargetHeight;
    let best: string | undefined;
    let bestDistance = MENU_PLANET.restSelectRadius * Math.min(width, height);
    for (const [id, { screen }] of markerElements) {
      if (!screen) continue;
      const distance = Math.hypot(screen.x - targetX, screen.y - targetY);
      if (distance <= bestDistance) {
        best = id;
        bestDistance = distance;
      }
    }
    if (best) onSelect(best);
  }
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
      updateMarkers(flight.pose, flight.amount);
    } else {
      planet.motion.advance(now, seconds);
      planet.render(elapsed);
      updateMarkers();
      if (selectOnRest && !planet.motion.moving) {
        selectOnRest = false;
        selectRestingPoint();
      }
    }
    firstRender?.();
    firstRender = undefined;
  });
  const life = new AbortController();
  planet.motion.listen(root, life.signal, {
    onGrab() {
      focusedCityId = undefined;
      selectOnRest = false;
    },
    onDragEnd() {
      selectOnRest = true;
    },
    tapAction(event) {
      if (!(event.target instanceof HTMLElement)) return undefined;
      const id = event.target.closest<HTMLElement>(".city-planet-menu__marker")
        ?.dataset.cityId;
      return id ? () => onActivate(id) : undefined;
    },
  });
  void ready.catch((error: unknown) => {
    console.error("Unable to compile the city planet menu.", error);
  });
  return {
    setCities(nextCities, selectedId, nextSite) {
      if (cities !== nextCities || site !== nextSite) {
        cities = nextCities;
        site = nextSite;
        rebuildMarkers();
      }
      for (const [id, marker] of markerElements) {
        marker.dot.setAttribute("aria-pressed", String(id === selectedId));
      }
      if (selectedId !== displayedSelectionId) {
        focusedCityId = undefined;
        if (selectedId) focusCity(selectedId);
        if (!focusedCityId) planet.motion.clearFocus();
        displayedSelectionId = selectedId;
      }
    },
    setLoad(next) {
      if (
        next &&
        load &&
        next.id === load.id &&
        next.ready === load.ready &&
        next.name === load.name
      ) {
        // Only the active ring changes while interpolating progress.
        markerElements
          .get(next.id)
          ?.pin.style.setProperty("--load-percent", String(next.percent));
        load = next;
        return;
      }
      load = next;
      renderLoad();
    },
    focusCity,
    flight(id, returning) {
      if (returning) focusCity(id, true);
      const start = planet.motion.pose;
      const location = markerElements.get(id)?.location;
      const target = location
        ? planetFocusPose(planetDirection(location), 0)
        : start;
      const yawDelta = angleDelta(target.yaw, start.yaw);
      return (amount) => {
        if (amount === 0) {
          flight = undefined;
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
