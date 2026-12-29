/** enhanceSelect: replaces a native select with a UI-kit styled dropdown kept in sync. */
import { createKitIcon } from "./town-panel";

interface CustomSelectOptions {
  label: string;
}

export function enhanceSelect(
  select: HTMLSelectElement,
  { label }: CustomSelectOptions,
): (() => void) | undefined {
  if (select.dataset.customSelect === "true") return;
  select.dataset.customSelect = "true";
  select.classList.add("vg-ui-select__native");

  const wrapper = document.createElement("div");
  wrapper.className = "vg-ui-select";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "vg-ui-select__button";
  button.setAttribute("role", "combobox");
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  const text = document.createElement("span");
  text.className = "vg-ui-select__text";
  const arrow = document.createElement("span");
  arrow.className = "vg-ui-select__arrow";
  arrow.append(createKitIcon("down"));
  button.append(text, arrow);

  const menu = document.createElement("div");
  menu.className = "vg-ui-select__menu";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", label);
  menu.hidden = true;

  const render = () => {
    const selected = select.selectedOptions[0];
    text.textContent = selected?.textContent ?? "";
    menu.replaceChildren();
    for (const option of Array.from(select.options)) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "vg-ui-select__option";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.value === select.value));
      item.textContent = option.textContent ?? option.value;
      item.disabled = option.disabled;
      item.addEventListener("click", () => {
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        close(true);
      });
      menu.append(item);
    }
  };

  let open = false;
  const close = (restoreFocus = false) => {
    if (!open) return;
    open = false;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus) button.focus({ preventScroll: true });
  };
  const openMenu = () => {
    open = true;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    const rect = button.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    menu.dataset.direction =
      below >= menu.scrollHeight + 12 || rect.top < below ? "down" : "up";
    menu.querySelector<HTMLElement>( '[aria-selected="true"]')?.focus({
      preventScroll: true,
    });
  };
  button.addEventListener("click", () => (open ? close(true) : openMenu()));
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openMenu();
    }
  });
  menu.addEventListener("keydown", (event) => {
    const items = Array.from(
      menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    );
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") close(true);
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown"
          ? (index + 1) % items.length
          : (index - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  });
  select.addEventListener("change", render);
  const disabledObserver = new MutationObserver(() => {
    button.disabled = select.disabled;
  });
  disabledObserver.observe(select, { attributes: true, attributeFilter: ["disabled"] });
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.target instanceof Node && !wrapper.contains(event.target))
        close();
    },
  );
  select.replaceWith(wrapper);
  wrapper.append(select, button, menu);
  button.disabled = select.disabled;
  render();
  // Call after assigning `select.value` from code.
  return render;
}
