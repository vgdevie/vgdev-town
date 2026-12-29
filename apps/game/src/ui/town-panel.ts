/** UI-kit helpers: createKitIcon for tinted pixel icons and createPanelHeader for panels. */
export type KitIcon =
  | "arrow"
  | "dice"
  | "down"
  | "gear"
  | "layers"
  | "map"
  | "screen"
  | "x";

/** Filled pixel icon from the UI kit, tinted with the current text colour. */
export function createKitIcon(name: KitIcon): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = "town-icon";
  icon.dataset.icon = name;
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

export function createPanelHeader(
  title: HTMLHeadingElement,
  icon: KitIcon,
  closeLabel: string,
): {
  root: HTMLElement;
  close: HTMLButtonElement;
  setIcon(name: KitIcon): void;
} {
  const root = document.createElement("header");
  root.className = "town-panel__header";
  const mark = createKitIcon(icon);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "town-panel__close";
  close.dataset.sfx = "close";
  close.setAttribute("aria-label", closeLabel);
  close.append(createKitIcon("x"));
  root.append(mark, title, close);
  return {
    root,
    close,
    setIcon(name) {
      mark.dataset.icon = name;
    },
  };
}
