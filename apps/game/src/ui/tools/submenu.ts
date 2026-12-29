/** createToolSubmenu: labelled rows of icon buttons with pressed and unavailable states. */
import { createIcon, type IconName } from "../icons";

export interface ToolSubmenuButton {
  id: string;
  label: string;
  icon: IconName;
  active?: boolean;
  unavailableReason?: string;
  onPress(): void;
}

export interface ToolSubmenuRow {
  id: string;
  label: string;
  value?: string | number;
  buttons: readonly ToolSubmenuButton[];
}

export function createToolSubmenu(onUnavailable: (reason: string) => void): {
  root: HTMLElement;
  setRows(rows: readonly ToolSubmenuRow[]): void;
} {
  const root = document.createElement("section");
  root.className = "tool-submenu";
  root.hidden = true;

  return {
    root,
    setRows(rows) {
      root.replaceChildren();
      for (const row of rows) {
        const element = document.createElement("div");
        element.className = "tool-submenu__row";
        element.dataset.row = row.id;
        element.setAttribute("role", "group");
        element.setAttribute("aria-label", row.label);

        const label = document.createElement("span");
        label.className = "tool-submenu__label";
        label.textContent = row.label;
        element.append(label);
        if (row.value !== undefined) {
          const value = document.createElement("span");
          value.className = "tool-submenu__value";
          value.textContent = String(row.value);
          element.append(value);
        }

        for (const action of row.buttons) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "tool-submenu__button";
          button.dataset.action = action.id;
          button.setAttribute("aria-label", action.label);
          button.title = action.unavailableReason ?? action.label;
          if (action.active !== undefined) {
            button.setAttribute("aria-pressed", String(action.active));
          }
          if (action.unavailableReason !== undefined) {
            button.setAttribute("aria-disabled", "true");
          }
          button.append(createIcon(action.icon));
          button.addEventListener("click", () => {
            if (action.unavailableReason !== undefined) {
              onUnavailable(action.unavailableReason);
            } else {
              action.onPress();
            }
          });
          element.append(button);
        }
        root.append(element);
      }
    },
  };
}
