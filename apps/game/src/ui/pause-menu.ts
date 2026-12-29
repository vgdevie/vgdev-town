/** createPauseMenu: in-game pause dialog with settings and return to the main menu. */
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";
import { createKitIcon, createPanelHeader, type KitIcon } from "./town-panel";
import { uiSfx } from "./ui-sfx";

export interface PauseMenuOptions {
  /** Settings section owned by the main menu; borrowed while shown here. */
  settings?: HTMLElement | undefined;
  /** Stops the simulation; the returned function resumes it. */
  onPause?: (() => (() => void) | undefined) | undefined;
  onMainMenu: () => void;
}

export interface PauseMenu {
  root: HTMLButtonElement;
  close(): void;
  dispose(): void;
}

export function createPauseMenu(
  container: HTMLElement,
  { settings, onPause, onMainMenu }: PauseMenuOptions,
): PauseMenu {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("button");
  root.id = "main-menu";
  root.className = "main-menu-button";
  root.type = "button";
  root.dataset.sfx = "open";
  root.append(createIcon("menu"));
  root.setAttribute("aria-label", strings.gameMenu);
  root.setAttribute("aria-haspopup", "dialog");

  const dialog = document.createElement("dialog");
  dialog.className = "pause-menu";
  dialog.setAttribute("aria-labelledby", "pause-menu-title");
  const panel = document.createElement("div");
  panel.className = "town-panel pause-menu__panel";
  const title = document.createElement("h2");
  title.id = "pause-menu-title";
  title.tabIndex = -1;
  const header = createPanelHeader(title, "gear", strings.panelClose);
  const body = document.createElement("div");
  body.className = "town-panel__body";
  const choices = document.createElement("div");
  choices.className = "pause-menu__choices";

  const choice = (label: string, icon: KitIcon, className: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `town-button ${className}`;
    button.append(createKitIcon(icon), document.createTextNode(label));
    return button;
  };
  const openSettings = choice(strings.settings, "gear", "pause-menu__settings");
  openSettings.dataset.sfx = "open";
  openSettings.hidden = !settings;
  const toPlanet = choice(strings.pauseMainMenu, "map", "town-button--accent");
  toPlanet.classList.add("pause-menu__main-menu");
  toPlanet.dataset.sfx = "confirm";
  choices.append(openSettings, toPlanet);
  body.append(choices);
  panel.append(header.root, body);
  dialog.append(panel);

  let resume: (() => void) | undefined;
  let restoreSettings: (() => void) | undefined;

  const showChoices = () => {
    restoreSettings?.();
    restoreSettings = undefined;
    choices.hidden = false;
    title.textContent = strings.pauseTitle;
    header.setIcon("gear");
    panel.classList.remove("pause-menu__panel--settings");
  };
  const showSettings = () => {
    if (!settings) return;
    const parent = settings.parentElement;
    const next = settings.nextSibling;
    const hidden = settings.hidden;
    restoreSettings = () => {
      settings.hidden = hidden;
      if (parent) parent.insertBefore(settings, next);
      else settings.remove();
    };
    choices.hidden = true;
    body.append(settings);
    settings.hidden = false;
    title.textContent = strings.settings;
    panel.classList.add("pause-menu__panel--settings");
    body.scrollTop = 0;
    title.focus({ preventScroll: true });
  };

  const close = () => {
    if (!dialog.open) return;
    showChoices();
    dialog.close();
    resume?.();
    resume = undefined;
  };
  const back = () => {
    if (restoreSettings) {
      showChoices();
      openSettings.focus({ preventScroll: true });
    } else {
      close();
      root.focus({ preventScroll: true });
    }
  };

  root.addEventListener("click", () => {
    if (dialog.open) return;
    showChoices();
    resume = onPause?.();
    dialog.showModal();
    title.focus({ preventScroll: true });
  });
  header.close.addEventListener("click", back);
  openSettings.addEventListener("click", showSettings);
  toPlanet.addEventListener("click", () => {
    close();
    onMainMenu();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
  });
  dialog.addEventListener("keydown", (event) => {
    // Game shortcuts must not act on the city behind the pause window.
    event.stopPropagation();
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    void uiSfx.play("close");
    back();
  });
  // Escape is handled above; Android's back gesture only raises `close`.
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    restoreSettings?.();
    restoreSettings = undefined;
    resume?.();
    resume = undefined;
  });

  container.append(root, dialog);
  return {
    root,
    close,
    dispose() {
      close();
      root.remove();
      dialog.remove();
    },
  };
}
