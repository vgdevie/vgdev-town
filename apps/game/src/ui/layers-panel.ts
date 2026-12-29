/** createLayersPanel: layers button, list window and the legend of the active layer. */
// spec: 38#интерфейс
import {
  INFO_LAYERS,
  type InfoLayerDefinition,
  type InfoLayerGroup,
} from "../render/info-layers/registry";
import { createIcon } from "./icons";
import type { LayerChoice } from "./layer-choice";
import { UI_STRINGS } from "./strings";

export interface LayersPanelOptions {
  choice: LayerChoice;
  active(): InfoLayerDefinition | undefined;
  /** City numbers of the active layer; empty before the data arrives. */
  summary(): readonly number[];
}

export interface LayersPanel {
  root: HTMLElement;
  /** The active layer changed. */
  refresh(): void;
  /** New numbers of the active layer. */
  refreshSummary(): void;
  dispose(): void;
}

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const button = (className: string, text?: string): HTMLButtonElement => {
  const node = element("button", className, text);
  node.type = "button";
  return node;
};

export function createLayersPanel(
  container: HTMLElement,
  { choice, active, summary }: LayersPanelOptions,
): LayersPanel {
  const russian = navigator.language.toLowerCase().startsWith("ru");
  const strings = russian ? UI_STRINGS.ru : UI_STRINGS.en;
  const text = (value: { en: string; ru: string }) =>
    russian ? value.ru : value.en;
  const root = element("section", "layers");
  root.setAttribute("aria-label", strings.layers);

  const toggle = button("layers__toggle");
  toggle.dataset.testid = "layers-toggle";
  toggle.setAttribute("aria-label", strings.layers);
  toggle.title = strings.layers;
  toggle.append(createIcon("layers"));
  toggle.setAttribute("aria-expanded", "false");

  const list = element("div", "layers__window");
  list.setAttribute("role", "dialog");
  list.setAttribute("aria-label", strings.layers);
  list.hidden = true;

  const card = element("div", "layers__card");
  card.setAttribute("role", "group");
  card.hidden = true;

  const setOpen = (open: boolean) => {
    list.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    // The list takes the place of the card until a layer is picked.
    card.hidden = open || !active();
  };
  const closeButton = (label: string, onPress: () => void) => {
    const node = button("layers__close");
    node.setAttribute("aria-label", label);
    node.title = label;
    node.append(createIcon("close"));
    node.addEventListener("click", onPress);
    return node;
  };

  const renderList = () => {
    const header = element("div", "layers__header");
    header.append(
      element("h2", "layers__title", strings.layers),
      closeButton(strings.layersCloseList, () => {
        setOpen(false);
        toggle.focus();
      }),
    );
    list.replaceChildren(header);
    const groups = new Map<InfoLayerGroup, InfoLayerDefinition[]>();
    for (const layer of INFO_LAYERS) {
      if (layer.group === "debug") continue;
      groups.set(layer.group, [...(groups.get(layer.group) ?? []), layer]);
    }
    for (const [group, layers] of groups) {
      list.append(
        element("h3", "layers__group", strings.layerGroups[group as "city"]),
      );
      for (const layer of layers) {
        const item = button("layers__item");
        item.dataset.layerId = layer.id;
        item.setAttribute("aria-pressed", String(active()?.id === layer.id));
        const icon = element("span", "layers__item-icon", layer.icon);
        icon.setAttribute("aria-hidden", "true");
        item.append(icon, text(layer.title));
        item.addEventListener("click", () => {
          // A second press of the active layer turns it off.
          choice.openLayer(active()?.id === layer.id ? undefined : layer.id);
          setOpen(false);
          toggle.focus();
        });
        list.append(item);
      }
    }
  };

  const values: HTMLElement[] = [];
  const refreshSummary = () => {
    const numbers = summary();
    values.forEach((node, index) => {
      const value = numbers[index];
      const unit = node.dataset.unit ?? "";
      node.textContent =
        value === undefined ? strings.layerNoData : `${value}${unit}`;
    });
  };

  const swatch = (color: string) => {
    const node = element("i", "layers__swatch");
    node.style.background = color;
    return node;
  };

  const renderLegend = (layer: InfoLayerDefinition) => {
    const legend = element("ul", "layers__legend");
    legend.setAttribute("aria-label", strings.layerLegend);
    for (const { label, colors } of layer.classes ?? []) {
      const item = element("li", "layers__class");
      const shades = element("span", "layers__swatches");
      shades.append(...colors.map(swatch));
      item.append(shades, text(label));
      legend.append(item);
    }
    if (layer.classes) return [legend];
    legend.classList.add("layers__legend--scale");
    layer.palette.forEach((color, step) => {
      const item = element("li", "layers__step");
      const mark = swatch(color);
      // Lines also differ in width, not only in colour.
      if (layer.methods.includes("lines"))
        mark.style.height = `${3 + step * 2}px`;
      item.append(mark);
      legend.append(item);
    });
    const ends = element("div", "layers__ends");
    if (layer.scale)
      ends.append(
        element("span", "", text(layer.scale.low)),
        element("span", "", text(layer.scale.high)),
      );
    return [legend, ends];
  };

  const renderCard = () => {
    const layer = active();
    values.length = 0;
    if (!layer) {
      card.replaceChildren();
      card.hidden = true;
      return;
    }
    card.dataset.layerId = layer.id;
    card.setAttribute("aria-label", text(layer.title));
    const header = element("div", "layers__header");
    const change = button("layers__change", strings.layerChange);
    change.addEventListener("click", () => {
      renderList();
      setOpen(true);
    });
    header.append(
      element("h2", "layers__title", text(layer.title)),
      change,
      closeButton(strings.layerClose, () => {
        choice.openLayer(undefined);
        toggle.focus();
      }),
    );
    const stats = element("dl", "layers__stats");
    for (const { label, unit } of layer.stats) {
      const row = element("div", "layers__stat");
      const value = element("dd", "layers__value");
      value.dataset.unit = unit;
      values.push(value);
      row.append(element("dt", "", text(label)), value);
      stats.append(row);
    }
    card.replaceChildren(header, ...renderLegend(layer), stats);
    if (layer.id === "zones") {
      card.append(element("p", "layers__note", strings.layerOccupied));
      const label = element("label", "layers__auto");
      const box = element("input", "");
      box.type = "checkbox";
      box.checked = choice.autoZones();
      box.addEventListener("change", () => choice.setAutoZones(box.checked));
      label.append(box, strings.layerAutoZones);
      card.append(label);
    }
    card.hidden = !list.hidden;
    refreshSummary();
  };

  toggle.addEventListener("click", () => {
    if (list.hidden) renderList();
    setOpen(list.hidden);
  });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || list.hidden) return;
    event.stopPropagation();
    setOpen(false);
    toggle.focus();
  });
  root.append(toggle, list, card);
  container.append(root);
  renderCard();

  return {
    root,
    refresh() {
      renderCard();
      if (!list.hidden) {
        renderList();
        card.hidden = true;
      }
    },
    refreshSummary,
    dispose() {
      root.remove();
    },
  };
}
