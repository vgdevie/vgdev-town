import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  DEFAULT_GRAPHICS_SETTINGS,
  needsReload,
  type GraphicsSettings,
} from "../render/graphics-settings";
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";

export interface GraphicsPanel {
  root: HTMLElement;
  /** Receives every change after it is saved. */
  onChange(listener: (settings: GraphicsSettings) => void): void;
  setRenderPixelRatio(ratio: number): void;
  setDecorationDensityPercent(percent: number): void;
}

interface Option {
  value: string;
  label: string;
}

type SelectKey = {
  [K in keyof GraphicsSettings]: GraphicsSettings[K] extends boolean
    ? never
    : K;
}[keyof GraphicsSettings];
type CheckboxKey = {
  [K in keyof GraphicsSettings]: GraphicsSettings[K] extends boolean
    ? K
    : never;
}[keyof GraphicsSettings];

export function createGraphicsPanel(
  container: HTMLElement,
  active: GraphicsSettings,
  save: (settings: GraphicsSettings) => void,
): GraphicsPanel {
  const strings = UI_STRINGS.en;
  let pending: GraphicsSettings = { ...active };
  const listeners: ((settings: GraphicsSettings) => void)[] = [];
  const refreshers: (() => void)[] = [];

  const root = document.createElement("section");
  root.className = "graphics-panel";
  root.setAttribute("aria-label", strings.graphicsTitle);
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.className = "graphics-panel__summary";
  summary.setAttribute("aria-label", strings.graphicsTitle);
  summary.title = strings.graphicsTitle;
  const summaryLabel = document.createElement("span");
  summaryLabel.className = "visually-hidden";
  summaryLabel.textContent = strings.graphicsTitle;
  summary.append(createIcon("settings"), summaryLabel);
  const form = document.createElement("div");
  form.className = "graphics-panel__form";

  const commit = (next: GraphicsSettings) => {
    pending = next;
    save(pending);
    for (const refresh of refreshers) refresh();
    for (const listener of listeners) listener(pending);
  };

  const addRow = (label: string, control: HTMLElement) => {
    const row = document.createElement("label");
    row.className = "graphics-panel__row";
    const text = document.createElement("span");
    text.textContent = label;
    row.append(text, control);
    form.append(row);
  };

  const addSelect = (
    key: SelectKey,
    label: string,
    options: Option[],
    parse: (value: string) => GraphicsSettings[SelectKey],
  ) => {
    const select = document.createElement("select");
    for (const option of options) {
      const element = document.createElement("option");
      element.value = option.value;
      element.textContent = option.label;
      select.append(element);
    }
    refreshers.push(() => {
      select.value = String(pending[key]);
    });
    select.addEventListener("change", () => {
      commit({ ...pending, [key]: parse(select.value) });
    });
    addRow(label, select);
  };

  const addCheckbox = (key: CheckboxKey, label: string) => {
    const input = document.createElement("input");
    input.type = "checkbox";
    refreshers.push(() => {
      input.checked = pending[key];
    });
    input.addEventListener("change", () => {
      commit({ ...pending, [key]: input.checked });
    });
    addRow(label, input);
  };

  addSelect(
    "backend",
    strings.graphicsBackend,
    [
      { value: "auto", label: strings.graphicsBackendAuto },
      { value: "webgpu", label: "WebGPU" },
      { value: "webgl2", label: "WebGL2" },
    ],
    (value) => value as GraphicsSettings["backend"],
  );
  addCheckbox("msaa", strings.graphicsMsaa);
  addSelect(
    "shaderPrecision",
    strings.graphicsShaderPrecision,
    [
      { value: "high", label: strings.graphicsPrecisionHigh },
      { value: "medium", label: strings.graphicsPrecisionMedium },
    ],
    (value) => value as GraphicsSettings["shaderPrecision"],
  );
  addSelect(
    "renderScale",
    strings.graphicsRenderScale,
    [
      ...GAME_CONSTANTS.graphics.renderScaleOptions.map((scale) => ({
        value: String(scale),
        label: `${scale}×`,
      })),
      { value: "device", label: strings.graphicsRenderScaleDevice },
    ],
    (value) => (value === "device" ? "device" : Number(value)),
  );
  addCheckbox("rotationSupersampling", strings.graphicsRotationSupersampling);
  addCheckbox("fxaa", strings.graphicsFxaa);
  addSelect(
    "textureFilter",
    strings.graphicsTextureFilter,
    [
      { value: "pixel", label: strings.graphicsFilterPixel },
      { value: "smooth", label: strings.graphicsFilterSmooth },
    ],
    (value) => value as GraphicsSettings["textureFilter"],
  );
  addSelect(
    "anisotropy",
    strings.graphicsAnisotropy,
    GAME_CONSTANTS.graphics.anisotropyLevels.map((level) => ({
      value: String(level),
      label: `${level}×`,
    })),
    (value) => Number(value),
  );
  addCheckbox("chunkBorders", strings.graphicsChunkBorders);
  addCheckbox("shadows", strings.graphicsShadows);
  addSelect(
    "shadowMapSize",
    strings.graphicsShadowQuality,
    GAME_CONSTANTS.graphics.shadowMapSizeOptions.map((size) => ({
      value: String(size),
      label: `${size} × ${size}`,
    })),
    (value) => Number(value),
  );

  const densityInput = document.createElement("input");
  densityInput.type = "range";
  densityInput.min = String(GAME_CONSTANTS.vegetation.densityMinPercent);
  densityInput.max = String(GAME_CONSTANTS.vegetation.densityMaxPercent);
  densityInput.step = String(
    GAME_CONSTANTS.vegetation.densityControlStepPercent,
  );
  const densityValue = document.createElement("output");
  const densityControl = document.createElement("span");
  densityControl.append(densityInput, densityValue);
  refreshers.push(() => {
    densityInput.value = String(pending.decorationDensityPercent);
    densityValue.value = `${pending.decorationDensityPercent}%`;
  });
  densityInput.addEventListener("input", () => {
    densityValue.value = `${densityInput.value}%`;
  });
  densityInput.addEventListener("change", () => {
    commit({
      ...pending,
      decorationDensityPercent: Number(densityInput.value),
    });
  });
  addRow(strings.graphicsDecorationDensity, densityControl);

  const pixelRatio = document.createElement("p");
  const reloadNotice = document.createElement("p");
  reloadNotice.setAttribute("role", "status");
  reloadNotice.textContent = strings.graphicsReloadRequired;
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = strings.graphicsReload;
  reload.addEventListener("click", () => location.reload());
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = strings.graphicsReset;
  reset.addEventListener("click", () =>
    commit({ ...DEFAULT_GRAPHICS_SETTINGS }),
  );
  refreshers.push(() => {
    const required = needsReload(active, pending);
    reloadNotice.hidden = !required;
    reload.hidden = !required;
  });

  details.append(summary, form, pixelRatio, reloadNotice, reload, reset);
  root.append(details);
  container.append(root);
  for (const refresh of refreshers) refresh();

  return {
    root,
    onChange(listener) {
      listeners.push(listener);
    },
    setRenderPixelRatio(ratio) {
      pixelRatio.textContent = `${strings.graphicsActivePixelRatio}: ${ratio.toFixed(2)}`;
    },
    setDecorationDensityPercent(percent) {
      pending = { ...pending, decorationDensityPercent: percent };
      for (const refresh of refreshers) refresh();
    },
  };
}
