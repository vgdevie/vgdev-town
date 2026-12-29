/** createIntersectionPanel: modal dialog that toggles crosswalks of an intersection. */
import { UI_STRINGS } from "./strings";

export interface IntersectionPanel {
  root: HTMLElement;
  open(
    tile: readonly [number, number],
    crosswalks: boolean,
    anchor: readonly [x: number, y: number],
  ): void;
  close(): void;
  dispose(): void;
}

export function createIntersectionPanel(
  container: HTMLElement,
  onCrosswalksChange: (
    tile: readonly [number, number],
    enabled: boolean,
  ) => void,
  onError: (error: Error) => void,
): IntersectionPanel {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("div");
  root.className = "intersection-window";
  root.hidden = true;
  const dialog = document.createElement("section");
  dialog.className = "intersection-window__dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", strings.intersectionTitle);
  const header = document.createElement("header");
  header.className = "intersection-window__header";
  const title = document.createElement("h2");
  title.textContent = strings.intersectionTitle;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "intersection-window__close";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", strings.intersectionClose);
  closeButton.addEventListener("click", close);
  header.append(title, closeButton);

  const label = document.createElement("label");
  label.className = "intersection-window__option";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  const text = document.createElement("span");
  text.textContent = strings.intersectionCrosswalks;
  label.append(checkbox, text);
  dialog.append(header, label);
  root.append(dialog);
  container.append(root);

  let selectedTile: readonly [number, number] | undefined;
  checkbox.addEventListener("change", () => {
    if (!selectedTile) return;
    try {
      onCrosswalksChange(selectedTile, checkbox.checked);
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  });
  root.addEventListener("pointerdown", (event) => {
    if (event.target === root) close();
  });

  function close(): void {
    root.hidden = true;
    selectedTile = undefined;
  }

  return {
    root,
    open(tile, crosswalks, anchor) {
      selectedTile = tile;
      checkbox.checked = crosswalks;
      root.hidden = false;
      const width = Math.min(320, window.innerWidth - 24);
      const height = dialog.offsetHeight || 120;
      dialog.style.left = `${Math.max(12, Math.min(anchor[0], window.innerWidth - width - 12))}px`;
      dialog.style.top = `${Math.max(12, Math.min(anchor[1], window.innerHeight - height - 12))}px`;
    },
    close,
    dispose() {
      root.remove();
    },
  };
}
