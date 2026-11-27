import { GAME_CONSTANTS } from "@vgdev/shared";
import { UI_STRINGS } from "./strings";

export const MAP_PRESETS = [
  "plain",
  "coast",
  "islands",
  "river-valley",
  "mountains",
] as const;

export type MapPreset = (typeof MAP_PRESETS)[number];

export interface NewWorldOptions {
  seed: string;
  preset: MapPreset;
  mapTiles: number;
  savedChunks?: readonly import("@vgdev/shared").SavedChunk[];
  seaLevelSteps?: number;
}

export interface NewGameMenu {
  root: HTMLElement;
  show(): void;
  hide(): void;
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
  root.setAttribute("aria-label", strings.newGameTitle);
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

  const form = document.createElement("form");
  form.className = "new-game-menu__form";

  const presetFieldset = document.createElement("fieldset");
  presetFieldset.className = "new-game-menu__presets";
  const presetLegend = document.createElement("legend");
  presetLegend.textContent = strings.newGamePreset;
  presetFieldset.append(presetLegend);

  const presetLabels: Record<MapPreset, string> = {
    plain: strings.presetPlain,
    coast: strings.presetCoast,
    islands: strings.presetIslands,
    "river-valley": strings.presetRiverValley,
    mountains: strings.presetMountains,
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

  const actions = document.createElement("div");
  actions.className = "new-game-menu__actions";
  const createButton = document.createElement("button");
  createButton.id = "create-world";
  createButton.type = "submit";
  createButton.textContent = strings.newGameCreate;
  actions.append(createButton);
  if (hasContinue) {
    const continueButton = document.createElement("button");
    continueButton.id = "continue-world";
    continueButton.type = "button";
    continueButton.textContent = strings.newGameContinue;
    continueButton.addEventListener("click", onContinue);
    actions.append(continueButton);
  }

  form.append(presetFieldset, seedLabel, seedError, sizeLabel, actions);
  panel.append(title, form);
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
      mapTiles: Number(sizeSelect.value),
    };
    if (hasContinue) {
      if (!window.confirm(strings.confirmReplaceWorld)) return;
    }
    onCreate(options);
  });

  return {
    root,
    show() {
      root.hidden = false;
      title.focus({ preventScroll: true });
    },
    hide() {
      root.hidden = true;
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
  root.textContent = strings.mainMenu;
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
