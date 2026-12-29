/** createInfoWhiteControls: temporary switch and gradient pickers of the white world. */
import { INFO_COLORS, type InfoWhiteController } from "../render/info-white";
import { UI_STRINGS } from "./strings";

export function createInfoWhiteControls(
  infoWhite: InfoWhiteController,
): HTMLElement {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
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
    toggle.setAttribute("aria-pressed", String(infoWhite.enabled));
  });
  root.append(toggle);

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
