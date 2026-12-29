/** createBuildingCard: the panel of a tapped building and the notice after demolition. */
// spec: 39#открытие
import { GAME_CONSTANTS } from "@vgdev/shared";

import type {
  BuildingCardModel,
  BuildingCardStrings,
} from "./building-card-model";

export interface BuildingCardCallbacks {
  close(): void;
  demolish(): void;
  openLayer(layerId: string): void;
  leaveLayer(): void;
}

export interface BuildingCard {
  root: HTMLElement;
  /** `key` identifies the building: its scroll position survives a refresh. */
  show(key: string, model: BuildingCardModel, canDemolish: boolean): void;
  /** Folds the card into a bar with the name while its layer is shown. */
  setCollapsed(collapsed: boolean): void;
  readonly collapsed: boolean;
  hide(): void;
  showUndo(undo: () => void): void;
  hideUndo(): void;
  dispose(): void;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, text?: string): HTMLButtonElement {
  const node = element("button", className, text);
  node.type = "button";
  return node;
}

export function createBuildingCard(
  container: HTMLElement,
  strings: BuildingCardStrings,
  callbacks: BuildingCardCallbacks,
): BuildingCard {
  const root = element("aside", "building-card");
  root.hidden = true;
  const header = element("header", "building-card__header");
  const thumbnail = element("img", "building-card__thumbnail");
  thumbnail.alt = "";
  const title = button("building-card__title");
  const close = button("building-card__close", "×");
  close.setAttribute("aria-label", strings.close);
  header.append(thumbnail, title, close);
  const body = element("div", "building-card__body");
  root.append(header, body);

  const notice = element("div", "building-card-undo");
  notice.hidden = true;
  notice.setAttribute("role", "status");
  const restore = button("building-card-undo__button", strings.restore);
  notice.append(
    element("span", "building-card-undo__text", strings.removed),
    restore,
  );
  container.append(root, notice);

  let collapsed = false;
  let noticeTimer: number | undefined;
  let undoAction: (() => void) | undefined;
  close.addEventListener("click", () => callbacks.close());
  title.addEventListener("click", () => {
    if (collapsed) callbacks.leaveLayer();
  });

  const hideUndo = () => {
    window.clearTimeout(noticeTimer);
    notice.hidden = true;
    undoAction = undefined;
  };
  restore.addEventListener("click", () => {
    const undo = undoAction;
    hideUndo();
    undo?.();
  });

  const setCollapsed = (next: boolean) => {
    collapsed = next;
    root.classList.toggle("building-card--collapsed", next);
    title.disabled = !next;
  };

  return {
    root,
    get collapsed() {
      return collapsed;
    },
    show(key, model, canDemolish) {
      title.textContent = model.name;
      root.setAttribute("aria-label", model.name);
      thumbnail.hidden = model.thumbnail === undefined;
      if (model.thumbnail) thumbnail.src = model.thumbnail;
      const content: HTMLElement[] = [];
      if (model.explanation) {
        content.push(
          element("p", "building-card__explanation", model.explanation),
        );
      }
      for (const block of model.blocks) {
        const section = element("section", "building-card__block");
        section.dataset.block = block.id;
        if (block.title) {
          section.append(element("h3", "building-card__heading", block.title));
        }
        for (const row of block.rows) {
          const layerId = row.layerId;
          const line = layerId
            ? button("building-card__row building-card__row--layer")
            : element("div", "building-card__row");
          line.dataset.row = row.id;
          line.append(
            element("span", "building-card__label", row.label),
            element("span", "building-card__value", row.value),
          );
          if (layerId) {
            line.addEventListener("click", () => callbacks.openLayer(layerId));
          }
          section.append(line);
        }
        content.push(section);
      }
      if (canDemolish) {
        const demolish = button("building-card__demolish", strings.demolish);
        demolish.addEventListener("click", () => callbacks.demolish());
        content.push(demolish);
      }
      const scroll = root.dataset.building === key ? body.scrollTop : 0;
      root.dataset.building = key;
      body.replaceChildren(...content);
      body.scrollTop = scroll;
      if (root.hidden) {
        setCollapsed(false);
        root.hidden = false;
      }
    },
    setCollapsed,
    hide() {
      root.hidden = true;
      setCollapsed(false);
    },
    showUndo(undo) {
      hideUndo();
      undoAction = undo;
      notice.hidden = false;
      noticeTimer = window.setTimeout(
        hideUndo,
        GAME_CONSTANTS.buildingCard.undoNoticeMs,
      );
    },
    hideUndo,
    dispose() {
      hideUndo();
      root.remove();
      notice.remove();
    },
  };
}
