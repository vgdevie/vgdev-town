/** createNewGameMenu: main menu with city switching, new city form, settings and music. */
import { GAME_CONSTANTS, MENU_PLANET } from "@vgdev/shared";
import musicUrl from "./menu-planet/menu-theme.mp3?url";
import { UI_STRINGS } from "./strings";
import { createIcon } from "./icons";
import type { CitySelection } from "./menu-planet/city-selection";
import { generateCityName } from "./city-names";
import { enhanceSelect } from "./custom-select";
import { uiSfx } from "./ui-sfx";
import { getAudioSettings, subscribeAudioSettings } from "./audio-settings";
import { createKitIcon, createPanelHeader } from "./town-panel";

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

/** State of the central sign for the selected planet point. */
export type CityAction =
  | { kind: "load" | "enter" | "create" | "unavailable" }
  | { kind: "loading"; percent: number };

export interface NewGameMenu {
  root: HTMLElement;
  show(): void;
  showNewMap(): void;
  /** Closes the new-city form if it is open; other panels stay as they are. */
  closeNewMap(): void;
  hide(): void;
  setSaveState(canContinue: boolean): void;
  setCityAction(action: CityAction): void;
  setCities(selection: CitySelection, onSelect: (id: string) => void): void;
  setDeveloperTools(enabled: boolean): void;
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
  onCityAction: () => void,
  hasContinue = false,
): NewGameMenu {
  const strings = localeStrings();
  const nameLanguage = strings === UI_STRINGS.ru ? "ru" : "en";
  const root = document.createElement("main");
  root.id = "new-game-menu";
  root.className = "new-game-menu";
  root.classList.add("new-game-menu--planet");
  root.setAttribute("aria-label", strings.mainMenu);
  const brand = document.createElement("h1");
  brand.className = "new-game-menu__brand";
  brand.tabIndex = -1;
  brand.textContent = "VGDev Town";
  const menuOptions = document.createElement("button");
  menuOptions.id = "menu-options";
  menuOptions.className = "new-game-menu__icon-button";
  menuOptions.type = "button";
  menuOptions.setAttribute("aria-label", strings.settings);
  menuOptions.setAttribute("aria-expanded", "false");
  menuOptions.setAttribute("aria-controls", "menu-options-panel");
  menuOptions.append(createIcon("settings"));
  const menuMusic = document.createElement("button");
  menuMusic.id = "menu-music";
  menuMusic.className = "new-game-menu__icon-button new-game-menu__music";
  menuMusic.type = "button";
  menuMusic.setAttribute("aria-label", strings.menuMusic);
  menuMusic.setAttribute("aria-pressed", "false");
  menuMusic.append(createIcon("volume-off"));
  const status = document.createElement("p");
  status.className = "new-game-menu__status";
  status.setAttribute("role", "alert");
  const preventPinch = (event: TouchEvent) => {
    if (event.touches.length > 1) event.preventDefault();
  };
  root.addEventListener("touchstart", preventPinch, { passive: false });
  root.addEventListener("touchmove", preventPinch, { passive: false });
  const life = new AbortController();
  const { signal } = life;
  for (const type of ["pointerup", "keydown"] as const) {
    window.addEventListener(type, () => uiSfx.unlock(), {
      capture: true,
      once: true,
      signal,
    });
  }

  const panel = document.createElement("section");
  panel.id = "menu-options-panel";
  panel.className = "new-game-menu__panel";
  panel.hidden = true;
  panel.setAttribute("aria-labelledby", "new-game-title");

  const title = document.createElement("h2");
  title.id = "new-game-title";
  title.tabIndex = -1;
  title.textContent = strings.settings;
  const header = createPanelHeader(title, "gear", strings.panelClose);
  panel.classList.add("town-panel");

  const form = document.createElement("form");
  form.className = "new-game-menu__form";
  form.hidden = true;
  const settings = document.createElement("section");
  settings.id = "settings-menu";
  settings.hidden = true;
  const showSettings = () => {
    panel.hidden = false;
    menuOptions.setAttribute("aria-expanded", "true");
    form.hidden = true;
    settings.hidden = false;
    title.textContent = strings.settings;
    header.setIcon("gear");
    panel.scrollTop = 0;
    title.focus({ preventScroll: true });
  };
  const showNewMap = () => {
    panel.hidden = false;
    menuOptions.setAttribute("aria-expanded", "true");
    form.hidden = false;
    settings.hidden = true;
    title.textContent = strings.newMap;
    header.setIcon("map");
    cityNameInput.value = randomCityName();
    seedInput.value = generateRandomSeed();
    seedError.hidden = true;
    seedInput.removeAttribute("aria-invalid");
    panel.scrollTop = 0;
    title.focus({ preventScroll: true });
  };

  const cityControls = document.createElement("nav");
  cityControls.className = "new-game-menu__city-controls";
  cityControls.setAttribute("aria-label", strings.savedCities);
  const previousCity = document.createElement("button");
  previousCity.id = "previous-city";
  previousCity.className =
    "new-game-menu__city-arrow new-game-menu__city-arrow--previous";
  previousCity.type = "button";
  previousCity.setAttribute("aria-label", strings.previousCity);
  previousCity.append(createIcon("arrow-left"));
  const selectedCity = document.createElement("button");
  selectedCity.id = "selected-city";
  selectedCity.className = "new-game-menu__city-sign";
  selectedCity.type = "button";
  const cityActionLabel = document.createElement("span");
  cityActionLabel.className = "new-game-menu__city-action";
  selectedCity.append(cityActionLabel);
  const nextCity = document.createElement("button");
  nextCity.id = "next-city";
  nextCity.className =
    "new-game-menu__city-arrow new-game-menu__city-arrow--next";
  nextCity.type = "button";
  nextCity.setAttribute("aria-label", strings.nextCity);
  nextCity.append(createIcon("arrow-right"));
  cityControls.append(previousCity, selectedCity, nextCity);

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
  seedLabel.className = "new-game-menu__field";
  seedLabel.textContent = strings.newGameSeed;
  const seedRow = document.createElement("div");
  seedRow.className = "new-game-menu__seed-row";
  const seedInput = document.createElement("input");
  seedInput.id = "seed-input";
  seedInput.name = "seed";
  seedInput.type = "text";
  seedInput.inputMode = "numeric";
  seedInput.autocomplete = "off";
  seedInput.value = generateRandomSeed();
  seedInput.setAttribute("aria-describedby", "seed-error");
  const randomButton = document.createElement("button");
  randomButton.type = "button";
  randomButton.className = "town-button town-button--square";
  randomButton.setAttribute("aria-label", strings.newGameRandomSeed);
  randomButton.title = strings.newGameRandomSeed;
  randomButton.append(createKitIcon("dice"));
  randomButton.addEventListener("click", () => {
    seedInput.value = generateRandomSeed();
    seedError.hidden = true;
    seedInput.removeAttribute("aria-invalid");
  });
  seedRow.append(seedInput, randomButton);
  seedLabel.append(seedRow);

  const cityNameLabel = document.createElement("label");
  cityNameLabel.className = "new-game-menu__field";
  cityNameLabel.textContent = strings.newGameCityName;
  const cityNameRow = document.createElement("span");
  cityNameRow.className = "new-game-menu__name-row";
  const cityNameInput = document.createElement("input");
  cityNameInput.id = "city-name-input";
  cityNameInput.name = "city-name";
  cityNameInput.type = "text";
  cityNameInput.maxLength = MENU_PLANET.cityNameMaxLength;
  cityNameInput.autocomplete = "off";
  const regenerateName = document.createElement("button");
  regenerateName.id = "regenerate-city-name";
  regenerateName.className = "town-button town-button--square";
  regenerateName.type = "button";
  regenerateName.setAttribute("aria-label", strings.regenerateCityName);
  regenerateName.title = strings.regenerateCityName;
  regenerateName.append(createKitIcon("dice"));
  const randomCityName = () =>
    generateCityName(
      nameLanguage,
      selection.cities.map((city) => city.name),
    );
  regenerateName.addEventListener("click", () => {
    cityNameInput.value = randomCityName();
  });
  cityNameRow.append(cityNameInput, regenerateName);
  cityNameLabel.append(cityNameRow);

  const seedError = document.createElement("p");
  seedError.id = "seed-error";
  seedError.className = "new-game-menu__error";
  seedError.hidden = true;
  seedError.setAttribute("role", "alert");

  const sizeLabel = document.createElement("label");
  sizeLabel.className = "new-game-menu__field";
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
  enhanceSelect(sizeSelect, { label: strings.newGameMapSize });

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
  enhanceSelect(trafficBenchVehiclesSelect, {
    label: strings.trafficBenchVehicles,
  });
  trafficBenchInput.addEventListener("change", () => {
    trafficBenchVehiclesSelect.disabled = !trafficBenchInput.checked;
    trafficBenchVehiclesSelect.dispatchEvent(
      new Event("disabledchange", { bubbles: true }),
    );
  });
  const developerTools = document.createElement("details");
  developerTools.className = "new-game-menu__developer-tools";
  const developerToolsSummary = document.createElement("summary");
  developerToolsSummary.textContent = strings.newGameDeveloperTools;
  developerTools.append(
    developerToolsSummary,
    trafficBenchLabel,
    trafficBenchVehiclesLabel,
  );

  const regionalLockLabel = document.createElement("label");
  regionalLockLabel.className = "new-game-menu__bench";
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
  createButton.dataset.sfx = "confirm";
  createButton.append(
    document.createTextNode(strings.newGameCreate),
    createKitIcon("arrow"),
  );
  actions.append(createButton);
  const worldRow = document.createElement("div");
  worldRow.className = "new-game-menu__world-row";
  worldRow.append(sizeLabel, seedLabel);
  form.append(
    cityNameLabel,
    presetFieldset,
    worldRow,
    seedError,
    developerTools,
    regionalLockLabel,
    actions,
  );
  const body = document.createElement("div");
  body.className = "town-panel__body";
  body.append(form, settings);
  panel.append(header.root, body);
  root.append(brand, menuOptions, menuMusic, status, cityControls, panel);
  container.append(root);

  const audio = new Audio();
  audio.preload = "none";
  audio.loop = true;
  const applyMusicVolume = ({ musicPercent }: { musicPercent: number }) => {
    audio.volume = (MENU_PLANET.musicVolume * musicPercent) / 100;
  };
  applyMusicVolume(getAudioSettings());
  signal.addEventListener("abort", subscribeAudioSettings(applyMusicVolume));
  let audioSourceAssigned = false;
  let musicWanted = true;
  let autoplayBlocked = false;
  const updateMusicButton = () => {
    const playing = !audio.paused;
    menuMusic.setAttribute("aria-pressed", String(playing));
    menuMusic.replaceChildren(createIcon(playing ? "volume-on" : "volume-off"));
    menuMusic.dataset.playing = String(playing);
  };
  const showAudioError = () => {
    status.textContent = strings.menuMusicError;
  };
  audio.addEventListener("playing", updateMusicButton, { signal });
  audio.addEventListener("pause", updateMusicButton, { signal });
  audio.addEventListener("error", showAudioError, { signal });
  window.addEventListener("pagehide", () => audio.pause(), { signal });
  const playMusic = async () => {
    autoplayBlocked = false;
    if (!audioSourceAssigned) {
      audio.src = musicUrl;
      audioSourceAssigned = true;
    }
    try {
      await audio.play();
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      if (name === "AbortError" && audio.paused) return;
      if (name === "NotAllowedError") {
        autoplayBlocked = true;
        return;
      }
      console.error("Menu music:", error);
      showAudioError();
    }
  };
  const autoplayMusic = () => {
    if (musicWanted && audio.paused && !root.hidden && !document.hidden)
      void playMusic();
  };
  // Browsers may refuse sound until the first gesture; retry on that gesture.
  const retryBlockedAutoplay = (event: Event) => {
    if (!autoplayBlocked) return;
    if (event.target instanceof Node && menuMusic.contains(event.target))
      return;
    autoplayMusic();
  };
  for (const type of ["pointerup", "keydown"])
    window.addEventListener(type, retryBlockedAutoplay, {
      capture: true,
      signal,
    });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) audio.pause();
      else autoplayMusic();
    },
    { signal },
  );
  menuMusic.addEventListener(
    "click",
    () => {
      status.textContent = "";
      musicWanted = audio.paused;
      if (musicWanted) void playMusic();
      else audio.pause();
    },
    { signal },
  );

  let selection: CitySelection = { cities: [], siteSelected: false };
  let onSelectCity: ((id: string) => void) | undefined;
  let menuLocked = false;
  let canContinueSelected = hasContinue;
  let cityAction: CityAction = { kind: hasContinue ? "load" : "create" };

  function cityActionText(action: CityAction) {
    switch (action.kind) {
      case "load":
        return strings.loadCity;
      case "loading":
        return strings.loadingCity(action.percent);
      case "enter":
        return strings.enterCity;
      case "create":
        return strings.createCity;
      case "unavailable":
        return strings.cityUnavailable;
    }
  }

  function updateCityControls() {
    const { selected, previousId, nextId, cities, siteSelected } = selection;
    const hasChoices = cities.length >= 1;
    previousCity.setAttribute("aria-hidden", String(!hasChoices));
    nextCity.setAttribute("aria-hidden", String(!hasChoices));
    previousCity.disabled =
      menuLocked || !hasChoices || previousId === undefined;
    nextCity.disabled = menuLocked || !hasChoices || nextId === undefined;
    const action: CityAction =
      !selected && !siteSelected
        ? { kind: "create" }
        : selected && !canContinueSelected
          ? { kind: "unavailable" }
          : cityAction;
    const text = cityActionText(action);
    cityActionLabel.textContent = text;
    selectedCity.dataset.state = action.kind;
    selectedCity.dataset.selectedCityId = selection.selectedId ?? "";
    selectedCity.dataset.sfx = selection.selectedId ? "select" : "open";
    selectedCity.style.setProperty(
      "--progress",
      action.kind === "loading" ? `${action.percent}%` : "0%",
    );
    selectedCity.setAttribute(
      "aria-label",
      selected && !siteSelected
        ? strings.cityAction(text, selected.name)
        : text,
    );
    selectedCity.title = selected && !siteSelected ? selected.name : text;
    selectedCity.disabled =
      menuLocked || action.kind === "unavailable" || action.kind === "loading";
  }
  function selectAdjacentCity(direction: -1 | 1) {
    const id = direction < 0 ? selection.previousId : selection.nextId;
    const control = direction < 0 ? previousCity : nextCity;
    if (id && !control.disabled) onSelectCity?.(id);
  }

  previousCity.addEventListener("click", () => selectAdjacentCity(-1), {
    signal,
  });
  nextCity.addEventListener("click", () => selectAdjacentCity(1), { signal });
  selectedCity.addEventListener(
    "click",
    () => {
      if (!selection.selectedId) showNewMap();
      else onCityAction();
    },
    { signal },
  );
  function closePanel() {
    panel.hidden = true;
    form.hidden = true;
    settings.hidden = true;
    menuOptions.setAttribute("aria-expanded", "false");
    menuOptions.focus({ preventScroll: true });
  }
  header.close.addEventListener("click", closePanel, { signal });
  menuOptions.addEventListener(
    "click",
    () => {
      if (panel.hidden || settings.hidden) showSettings();
      else closePanel();
    },
    { signal },
  );
  root.addEventListener(
    "keydown",
    (event) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      )
        return;
      if (event.key === "Escape" && !panel.hidden && !event.defaultPrevented) {
        event.preventDefault();
        void uiSfx.play("close");
        closePanel();

        return;
      }
      if (event.key === "ArrowLeft" && selection.cities.length > 0) {
        event.preventDefault();
        selectAdjacentCity(-1);
      } else if (event.key === "ArrowRight" && selection.cities.length > 0) {
        event.preventDefault();
        selectAdjacentCity(1);
      }
    },
    { signal },
  );
  updateCityControls();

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
      cityName: cityNameInput.value.trim() || randomCityName(),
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
      container.dataset.screen = "menu";
      panel.hidden = true;
      form.hidden = true;
      settings.hidden = true;
      menuOptions.setAttribute("aria-expanded", "false");
      root.hidden = false;
      brand.focus({ preventScroll: true });
      autoplayMusic();
    },
    showNewMap() {
      container.dataset.screen = "menu";
      showNewMap();
      root.hidden = false;
      title.focus({ preventScroll: true });
    },
    closeNewMap() {
      if (!panel.hidden && !form.hidden) closePanel();
    },
    hide() {
      root.hidden = true;
      audio.pause();
      updateMusicButton();
    },
    setSaveState(canContinue) {
      canContinueSelected = canContinue;
      updateCityControls();
    },
    setCityAction(action) {
      cityAction = action;
      updateCityControls();
    },
    setCities(next, onSelect) {
      selection = next;
      onSelectCity = onSelect;
      updateCityControls();
    },
    setDeveloperTools(enabled) {
      developerTools.hidden = !enabled;
      if (!enabled) {
        trafficBenchInput.checked = false;
        trafficBenchVehiclesSelect.disabled = true;
      }
    },
    setLocked(locked) {
      menuLocked = locked;
      form.inert = locked;
      header.close.disabled = locked;
      menuOptions.disabled = locked;
      menuMusic.disabled = locked;
      updateCityControls();
    },
    dispose() {
      life.abort();

      audio.pause();
      updateMusicButton();
      root.removeEventListener("touchstart", preventPinch);
      root.removeEventListener("touchmove", preventPinch);
      root.remove();
    },
  };
}
