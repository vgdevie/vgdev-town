/** createInfoWhiteControls: temporary switch, layers and gradient pickers of the white world. */
import type { InfoLayerController } from "../render/info-layers/controller";
import { INFO_LAYERS } from "../render/info-layers/registry";
import { INFO_COLORS, type InfoWhiteController } from "../render/info-white";
import { UI_STRINGS } from "./strings";

export function createInfoWhiteControls(
  infoWhite: InfoWhiteController,
  layers?: InfoLayerController,
): HTMLElement {
  const russian = navigator.language.toLowerCase().startsWith("ru");
  const strings = russian ? UI_STRINGS.ru : UI_STRINGS.en;
  const root = document.createElement("div");
  root.className = "traffic-debug__layers";

  const toggle = document.createElement("button");
  toggle.className = "traffic-debug__layer";
  toggle.type = "button";
  toggle.textContent = strings.infoWhiteWorld;
  toggle.dataset.testid = "info-white-toggle";
  toggle.setAttribute("aria-pressed", String(infoWhite.enabled));
  toggle.addEventListener("click", () => {
    infoWhite.setEnabled(!infoWhite.enabled);
  });
  // The layers window switches the white world too.
  infoWhite.onChange((enabled) =>
    toggle.setAttribute("aria-pressed", String(enabled)),
  );
  root.append(toggle);

  if (layers) {
    const label = document.createElement("label");
    label.className = "traffic-debug__layer";
    const select = document.createElement("select");
    select.dataset.testid = "info-layer-select";
    select.append(new Option("—", ""));
    for (const layer of INFO_LAYERS)
      select.append(
        new Option(russian ? layer.title.ru : layer.title.en, layer.id),
      );
    select.addEventListener("change", () => {
      layers.setLayer(select.value || undefined);
    });
    select.value = layers.active ?? "";
    layers.onChange(() => {
      select.value = layers.active ?? "";
    });
    label.append(strings.infoLayer, " ", select);
    root.append(label);
  }

  const colors: [string, string, string] = [...INFO_COLORS];
  const labels = [
    strings.infoWhiteShadow,
    strings.infoWhiteMid,
    strings.infoWhiteLight,
  ];
  labels.forEach((text, index) => {
    const label = document.createElement("label");
    label.className = "traffic-debug__layer";
    const input = document.createElement("input");
    input.type = "color";
    input.value = colors[index]!;
    input.addEventListener("input", () => {
      colors[index] = input.value;
      infoWhite.setColors(colors);
    });
    label.append(text, " ", input);
    root.append(label);
  });
  return root;
}
