/** createGraphicsPanel: settings controls for graphics, detail, traffic and sound, with reset. */
import { GAME_CONSTANTS, UI_AUDIO } from "@vgdev/shared";
import {
  DEFAULT_GRAPHICS_SETTINGS,
  needsReload,
  type GraphicsSettings,
} from "../render/graphics-settings";
import { getAudioSettings, setAudioSettings } from "./audio-settings";
import { enhanceSelect } from "./custom-select";
import { UI_STRINGS } from "./strings";
import { createKitIcon, type KitIcon } from "./town-panel";

export interface GraphicsPanel {
  root: HTMLElement;
  /** Bottom row with "Reset"; the PWA update control is added to its end. */
  actions: HTMLElement;
  setRenderPixelRatio(ratio: number): void;
  setDecorationDensityPercent(percent: number): void;
  setResolvedBackend(backend: "WebGPU" | "WebGL2" | undefined): void;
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
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const initial = { ...active };
  let pending: GraphicsSettings = { ...active };
  const refreshers: (() => void)[] = [];

  const root = document.createElement("section");
  root.className = "graphics-panel";
  root.setAttribute("aria-label", strings.graphicsTitle);
  const form = document.createElement("div");
  form.className = "graphics-panel__form";
  let activeGroup: HTMLElement;
  const beginGroup = (summary: string, icon: KitIcon, open = false) => {
    const details = document.createElement("details");
    details.className = "graphics-panel__group";
    details.open = open;
    const title = document.createElement("summary");
    title.append(
      createKitIcon(icon),
      document.createTextNode(summary),
      createKitIcon("down"),
    );
    const rows = document.createElement("div");
    rows.className = "graphics-panel__rows";
    details.append(title, rows);
    details.addEventListener("toggle", () => {
      if (!details.open) return;
      for (const other of form.querySelectorAll("details"))
        if (other !== details) other.open = false;
    });
    form.append(details);
    activeGroup = rows;
  };

  const commit = (next: GraphicsSettings) => {
    pending = next;
    save(pending);
    for (const refresh of refreshers) refresh();
  };

  beginGroup(strings.settingsGroupGraphics, "screen", true);

  const addRow = (label: string, control: HTMLElement, element = "label") => {
    const row = document.createElement(element);
    row.className = "graphics-panel__row";
    const text = document.createElement("span");
    text.textContent = label;
    row.append(text, control);
    activeGroup.append(row);
  };

  const addSelect = (
    key: SelectKey,
    label: string,
    options: Option[],
    parse: (value: string) => GraphicsSettings[SelectKey],
  ): { select: HTMLSelectElement; rerender: () => void } => {
    const select = document.createElement("select");
    select.setAttribute("aria-label", label);
    for (const option of options) {
      const element = document.createElement("option");
      element.value = option.value;
      element.textContent = option.label;
      select.append(element);
    }
    select.addEventListener("change", () => {
      commit({ ...pending, [key]: parse(select.value) });
    });
    addRow(label, select, "div");
    const render = enhanceSelect(select, { label });
    refreshers.push(() => {
      select.value = String(pending[key]);
      render?.();
    });
    return {
      select,
      rerender: () => render?.(),
    };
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

  const backendSelect = addSelect(
    "backend",
    strings.graphicsBackend,
    [
      { value: "auto", label: strings.graphicsBackendAuto },
      { value: "webgpu", label: "WebGPU" },
      { value: "webgl2", label: "WebGL2" },
    ],
    (value) => value as GraphicsSettings["backend"],
  );
  const backendAutoOption =
    backendSelect.select.querySelector<HTMLOptionElement>(
      'option[value="auto"]',
    );
  let resolvedBackend: "WebGPU" | "WebGL2" | undefined;
  const refreshBackendAutoLabel = () => {
    if (!backendAutoOption) return;
    backendAutoOption.textContent = resolvedBackend
      ? strings.graphicsBackendAutoActive(resolvedBackend)
      : strings.graphicsBackendAuto;
    backendSelect.rerender();
  };
  refreshers.push(refreshBackendAutoLabel);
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
  addCheckbox("ssao", strings.graphicsSsao);
  addCheckbox("naturalColorCorrection", strings.graphicsNaturalColorCorrection);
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
  addCheckbox("developerTools", strings.newGameDeveloperTools);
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
  addSelect(
    "shadowNormalBias",
    strings.graphicsShadowNormalBias,
    GAME_CONSTANTS.graphics.shadowNormalBiasOptions.map((bias) => ({
      value: String(bias),
      label: String(bias),
    })),
    (value) => Number(value),
  );

  const createRail = (
    label: string,
    min: number,
    max: number,
    step: number,
    suffix: string,
  ) => {
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const value = document.createElement("output");
    const control = document.createElement("span");
    control.className = "graphics-panel__rail";
    control.append(input, value);
    const paint = () => {
      value.value = `${input.value}${suffix}`;
      const share = (Number(input.value) - min) / (max - min);
      input.style.setProperty("--pct", `${share * 100}%`);
    };
    input.addEventListener("input", paint);
    addRow(label, control);
    return {
      input,
      set(next: number) {
        input.value = String(next);
        paint();
      },
    };
  };

  const addRange = (
    key:
      | "decorationDensityPercent"
      | "tripIntensity"
      | "decorationLodViewHeight"
      | "vehicleLodViewHeight"
      | "hazeStartMeters"
      | "buildingLodViewHeight",
    label: string,
    min: number,
    max: number,
    step: number,
    suffix: string,
  ) => {
    const rail = createRail(label, min, max, step, suffix);
    refreshers.push(() => rail.set(pending[key]));
    rail.input.addEventListener("change", () => {
      commit({ ...pending, [key]: Number(rail.input.value) });
    });
  };
  beginGroup(strings.settingsGroupDetail, "layers");
  addRange(
    "decorationDensityPercent",
    strings.graphicsDecorationDensity,
    GAME_CONSTANTS.vegetation.densityMinPercent,
    GAME_CONSTANTS.vegetation.densityMaxPercent,
    GAME_CONSTANTS.vegetation.densityControlStepPercent,
    "%",
  );
  for (const [key, label] of [
    ["decorationLodViewHeight", strings.graphicsDecorationLod],
    ["vehicleLodViewHeight", strings.graphicsVehicleLod],
    ["buildingLodViewHeight", strings.graphicsBuildingLod],
    ["hazeStartMeters", strings.graphicsHazeStart],
  ] as const) {
    addRange(
      key,
      label,
      GAME_CONSTANTS.graphics.lodMinViewHeightMeters,
      GAME_CONSTANTS.graphics.lodMaxViewHeightMeters,
      GAME_CONSTANTS.graphics.lodViewHeightStepMeters,
      " m",
    );
  }
  beginGroup(strings.settingsGroupTraffic, "map");
  addRange(
    "tripIntensity",
    strings.tripIntensity,
    GAME_CONSTANTS.traffic.tripIntensity.minMultiplier,
    GAME_CONSTANTS.traffic.tripIntensity.maxMultiplier,
    GAME_CONSTANTS.traffic.tripIntensity.controlStep,
    "×",
  );

  beginGroup(strings.settingsGroupSound, "gear");
  for (const [key, label] of [
    ["musicPercent", strings.musicVolume],
    ["sfxPercent", strings.sfxVolume],
  ] as const) {
    const rail = createRail(label, 0, 100, UI_AUDIO.volumeStepPercent, "%");
    rail.set(getAudioSettings()[key]);
    rail.input.addEventListener("input", () => {
      setAudioSettings({ [key]: Number(rail.input.value) });
    });
  }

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
    const required = needsReload(initial, pending);
    reloadNotice.hidden = !required;
    reload.hidden = !required;
  });

  const actions = document.createElement("div");
  actions.className = "graphics-panel__actions";
  actions.append(reset);
  root.append(form, pixelRatio, reloadNotice, reload, actions);
  container.append(root);
  for (const refresh of refreshers) refresh();

  return {
    root,
    actions,
    setRenderPixelRatio(ratio) {
      pixelRatio.textContent = `${strings.graphicsActivePixelRatio}: ${ratio.toFixed(2)}`;
    },
    setDecorationDensityPercent(percent) {
      pending = { ...pending, decorationDensityPercent: percent };
      for (const refresh of refreshers) refresh();
    },
    setResolvedBackend(backend) {
      resolvedBackend = backend;
      refreshBackendAutoLabel();
    },
  };
}
