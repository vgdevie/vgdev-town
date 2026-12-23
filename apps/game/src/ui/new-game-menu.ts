import { GAME_CONSTANTS } from "@vgdev/shared";
import { UI_STRINGS } from "./strings";
import { createIcon } from "./icons";
import type { SavedCitySlot } from "./autosave";

export const MAP_PRESETS = ["plain", "coast", "river-valley"] as const;

export type MapPreset = (typeof MAP_PRESETS)[number];

export interface NewWorldOptions {
  seed: string;
  preset: MapPreset;
  cityName?: string;
  mapTiles: number;
  trafficBench?: {
    vehicles: number;
  };
  savedChunks?: readonly import("@vgdev/shared").SavedChunk[];
  trafficState?: ArrayBuffer;
  tripMarkers?: readonly import("@vgdev/shared").TripMarker[];
  seaLevelSteps?: number;
  regionalLocked?: boolean;
}

export interface NewGameMenu {
  root: HTMLElement;
  show(): void;
  showNewMap(): void;
  hide(): void;
  setSaveState(canContinue: boolean): void;
  setCities(
    cities: readonly SavedCitySlot[],
    onSelect: (id: string) => void,
    selectedId?: string,
  ): void;
  setLocked(locked: boolean): void;
  dispose(): void;
}

export function validateSeed(value: string): boolean {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return false;
  try {
    return BigInt(value) <= BigInt("18446744073709551615");
  } catch {
    return false;
  }
}

export function generateRandomSeed(): string {
  const values = new Uint32Array(2);
  crypto.getRandomValues(values);
  const seed = (BigInt(values[0]) << 32n) | BigInt(values[1]);
  return seed <= BigInt("18446744073709551615")
    ? seed.toString()
    : (seed & BigInt("18446744073709551615")).toString();
}

function localeStrings() {
  const isRussian = navigator.language.toLowerCase().startsWith("ru");
  document.documentElement.lang = isRussian ? "ru" : "en";
  return isRussian ? UI_STRINGS.ru : UI_STRINGS.en;
}

export function createNewGameMenu(
  container: HTMLElement,
  onCreate: (options: NewWorldOptions) => void,
  onContinue: () => void,
  hasContinue = false,
): NewGameMenu {
  const strings = localeStrings();
  const root = document.createElement("main");
  root.id = "new-game-menu";
  root.className = "new-game-menu";
  root.classList.add("new-game-menu--planet");
  root.setAttribute("aria-label", strings.mainMenu);
  const preventPinch = (event: TouchEvent) => {
    if (event.touches.length > 1) event.preventDefault();
  };
  root.addEventListener("touchstart", preventPinch, { passive: false });
  root.addEventListener("touchmove", preventPinch, { passive: false });

  const panel = document.createElement("section");
  panel.className = "new-game-menu__panel";
  panel.setAttribute("aria-labelledby", "new-game-title");

  const title = document.createElement("h1");
  title.id = "new-game-title";
  title.tabIndex = -1;
  title.textContent = strings.newGameTitle;

  const home = document.createElement("div");
  home.className = "new-game-menu__actions";
  const continueButton = document.createElement("button");
  continueButton.id = "continue-world";
  continueButton.type = "button";
  continueButton.textContent = strings.newGameContinue;
  continueButton.disabled = !hasContinue;
  continueButton.addEventListener("click", onContinue);
  const cityList = document.createElement("section");
  cityList.className = "new-game-menu__cities";
  cityList.setAttribute("aria-label", strings.savedCities);
  const cityListTitle = document.createElement("h2");
  cityListTitle.textContent = strings.savedCities;
  const cityListItems = document.createElement("div");
  cityListItems.className = "new-game-menu__city-list";
  cityList.append(cityListTitle, cityListItems);
  const newMapButton = document.createElement("button");
  newMapButton.id = "new-map";
  newMapButton.type = "button";
  newMapButton.textContent = strings.newMap;
  const settingsButton = document.createElement("button");
  settingsButton.id = "settings";
  settingsButton.type = "button";
  settingsButton.textContent = strings.settings;
  home.append(continueButton, cityList, newMapButton, settingsButton);

  const form = document.createElement("form");
  form.className = "new-game-menu__form";
  form.hidden = true;
  const settings = document.createElement("section");
  settings.id = "settings-menu";
  settings.hidden = true;
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = strings.back;
  const showHome = () => {
    home.hidden = false;
    form.hidden = true;
    settings.hidden = true;
    back.hidden = true;
    title.textContent = strings.mainMenu;
  };
  const showNewMap = () => {
    home.hidden = true;
    form.hidden = false;
    settings.hidden = true;
    back.hidden = false;
    title.textContent = strings.newMap;
  };
  newMapButton.addEventListener("click", showNewMap);
  settingsButton.addEventListener("click", () => {
    home.hidden = true;
    settings.hidden = false;
    back.hidden = false;
    title.textContent = strings.settings;
  });
  back.addEventListener("click", showHome);
  back.hidden = true;

  const presetFieldset = document.createElement("fieldset");
  presetFieldset.className = "new-game-menu__presets";
  const presetLegend = document.createElement("legend");
  presetLegend.textContent = strings.newGamePreset;
  presetFieldset.append(presetLegend);

  const presetLabels: Record<MapPreset, string> = {
    plain: strings.presetPlain,
    coast: strings.presetCoast,
    "river-valley": strings.presetRiverValley,
  };
  for (const preset of MAP_PRESETS) {
    const label = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "preset";
    radio.value = preset;
    radio.checked = preset === "coast";
    label.append(radio, document.createTextNode(presetLabels[preset]));
    presetFieldset.append(label);
  }

  const seedLabel = document.createElement("label");
  seedLabel.textContent = strings.newGameSeed;
  const seedRow = document.createElement("div");
  seedRow.className = "new-game-menu__seed-row";
  const seedInput = document.createElement("input");
  seedInput.id = "seed-input";
  seedInput.name = "seed";
  seedInput.type = "text";
  seedInput.inputMode = "numeric";
  seedInput.autocomplete = "off";
  seedInput.value = "0";
  seedInput.setAttribute("aria-describedby", "seed-error");
  const randomButton = document.createElement("button");
  randomButton.type = "button";
  randomButton.textContent = strings.newGameRandomSeed;
  randomButton.addEventListener("click", () => {
    seedInput.value = generateRandomSeed();
    seedError.hidden = true;
    seedInput.removeAttribute("aria-invalid");
  });
  seedRow.append(seedInput, randomButton);
  seedLabel.append(seedRow);

  const cityNameLabel = document.createElement("label");
  cityNameLabel.textContent = strings.newGameCityName;
  const cityNameInput = document.createElement("input");
  cityNameInput.name = "city-name";
  cityNameInput.type = "text";
  cityNameInput.maxLength = 40;
  cityNameInput.autocomplete = "off";
  cityNameInput.value = strings.newGameDefaultCityName;
  cityNameLabel.append(cityNameInput);

  const seedError = document.createElement("p");
  seedError.id = "seed-error";
  seedError.className = "new-game-menu__error";
  seedError.hidden = true;
  seedError.setAttribute("role", "alert");

  const sizeLabel = document.createElement("label");
  sizeLabel.textContent = strings.newGameMapSize;
  const sizeSelect = document.createElement("select");
  sizeSelect.id = "map-size";
  sizeSelect.name = "map-size";
  for (const size of GAME_CONSTANTS.streaming.mapSizeOptions) {
    const option = document.createElement("option");
    option.value = String(size);
    option.textContent = `${size}×${size}`;
    sizeSelect.append(option);
  }
  sizeLabel.append(sizeSelect);

  const trafficBenchLabel = document.createElement("label");
  trafficBenchLabel.className = "new-game-menu__bench";
  const trafficBenchInput = document.createElement("input");
  trafficBenchInput.id = "traffic-bench";
  trafficBenchInput.name = "traffic-bench";
  trafficBenchInput.type = "checkbox";
  trafficBenchLabel.append(
    trafficBenchInput,
    document.createTextNode(strings.trafficBenchEnable),
  );

  const trafficBenchVehiclesLabel = document.createElement("label");
  trafficBenchVehiclesLabel.className = "new-game-menu__bench-vehicles";
  trafficBenchVehiclesLabel.textContent = strings.trafficBenchVehicles;
  const trafficBenchVehiclesSelect = document.createElement("select");
  trafficBenchVehiclesSelect.id = "traffic-bench-vehicles";
  trafficBenchVehiclesSelect.name = "traffic-bench-vehicles";
  for (const vehicles of GAME_CONSTANTS.traffic.bench.vehicleTargets) {
    const option = document.createElement("option");
    option.value = String(vehicles);
    option.textContent =
      vehicles >= 1000 ? `${vehicles / 1000} тыс.` : String(vehicles);
    trafficBenchVehiclesSelect.append(option);
  }
  trafficBenchVehiclesSelect.disabled = true;
  trafficBenchVehiclesLabel.append(trafficBenchVehiclesSelect);
  trafficBenchInput.addEventListener("change", () => {
    trafficBenchVehiclesSelect.disabled = !trafficBenchInput.checked;
  });

  const regionalLockLabel = document.createElement("label");
  const regionalLockInput = document.createElement("input");
  regionalLockInput.id = "regional-highways-locked";
  regionalLockInput.name = "regional-highways-locked";
  regionalLockInput.type = "checkbox";
  regionalLockLabel.append(
    regionalLockInput,
    document.createTextNode(strings.regionalHighwaysLocked),
  );

  const actions = document.createElement("div");
  actions.className = "new-game-menu__actions";
  const createButton = document.createElement("button");
  createButton.id = "create-world";
  createButton.type = "submit";
  createButton.textContent = strings.newGameCreate;
  actions.append(createButton);
  form.append(
    presetFieldset,
    cityNameLabel,
    seedLabel,
    seedError,
    sizeLabel,
    trafficBenchLabel,
    trafficBenchVehiclesLabel,
    regionalLockLabel,
    actions,
  );
  panel.append(title, home, form, settings, back);
  root.append(panel);
  container.append(root);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!validateSeed(seedInput.value)) {
      seedError.textContent = strings.newGameInvalidSeed;
      seedError.hidden = false;
      seedInput.setAttribute("aria-invalid", "true");
      seedInput.focus();
      return;
    }
    seedError.hidden = true;
    seedInput.removeAttribute("aria-invalid");
    const preset =
      (form.querySelector<HTMLInputElement>('input[name="preset"]:checked')
        ?.value as MapPreset | undefined) ?? "coast";
    const options: NewWorldOptions = {
      seed: seedInput.value,
      preset,
      cityName: cityNameInput.value.trim() || strings.newGameDefaultCityName,
      mapTiles: Number(sizeSelect.value),
      regionalLocked: regionalLockInput.checked,
      ...(trafficBenchInput.checked
        ? {
            trafficBench: {
              vehicles: Number(trafficBenchVehiclesSelect.value),
            },
          }
        : {}),
    };
    onCreate(options);
  });

  return {
    root,
    show() {
      showHome();
      root.hidden = false;
      title.focus({ preventScroll: true });
    },
    showNewMap() {
      showNewMap();
      root.hidden = false;
      title.focus({ preventScroll: true });
    },
    hide() {
      root.hidden = true;
    },
    setSaveState(canContinue) {
      continueButton.disabled = !canContinue;
    },
    setCities(cities, onSelect, selectedId) {
      cityListItems.replaceChildren();
      cityList.hidden = cities.length === 0;
      for (const city of cities) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "new-game-menu__city";
        button.dataset.cityId = city.id;
        button.setAttribute("aria-pressed", String(city.id === selectedId));
        const thumbnail = document.createElement("img");
        thumbnail.alt = "";
        thumbnail.setAttribute("aria-hidden", "true");
        if (city.thumbnail) thumbnail.src = city.thumbnail;
        const label = document.createElement("span");
        label.textContent = city.name;
        button.append(thumbnail, label);
        button.addEventListener("click", () => {
          for (const item of cityListItems.querySelectorAll("button")) {
            item.setAttribute("aria-pressed", "false");
          }
          button.setAttribute("aria-pressed", "true");
          onSelect(city.id);
        });
        cityListItems.append(button);
      }
    },
    setLocked(locked) {
      home.inert = locked;
      form.inert = locked;
      back.disabled = locked;
    },
    dispose() {
      root.removeEventListener("touchstart", preventPinch);
      root.removeEventListener("touchmove", preventPinch);
      root.remove();
    },
  };
}

export function createMainMenuButton(
  container: HTMLElement,
  onReturn: () => void,
): { root: HTMLButtonElement; dispose(): void } {
  const strings = localeStrings();
  const root = document.createElement("button");
  root.id = "main-menu";
  root.className = "main-menu-button";
  root.type = "button";
  root.append(createIcon("menu"));
  root.setAttribute("aria-label", strings.mainMenu);
  root.addEventListener("click", () => {
    if (window.confirm(strings.confirmMainMenu)) onReturn();
  });
  container.append(root);
  return {
    root,
    dispose() {
      root.remove();
    },
  };
}
