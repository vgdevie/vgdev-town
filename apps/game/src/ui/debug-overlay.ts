import type { Renderer } from "../render/engine";
import { UI_STRINGS } from "./strings";

export interface DebugOverlay {
  root: HTMLElement;
  rendererValue: HTMLSpanElement;
  fpsValue: HTMLSpanElement;
  frameTimeValue: HTMLSpanElement;
  compassButton: HTMLButtonElement;
  setStatus(message: string): void;
  setRenderer(renderer: Renderer): void;
  setError(message: string): void;
  update(fps: number, frameTimeMs: number): void;
}

function createMetric(label: string): {
  root: HTMLDivElement;
  value: HTMLSpanElement;
} {
  const root = document.createElement("div");
  root.className = "debug-overlay__metric";
  const labelElement = document.createElement("span");
  labelElement.textContent = label;
  const value = document.createElement("span");
  value.className = "debug-overlay__value";
  root.append(labelElement, value);
  return { root, value };
}

export function createDebugOverlay(container: HTMLElement): DebugOverlay {
  const root = document.createElement("section");
  root.className = "debug-overlay";
  root.setAttribute("aria-label", UI_STRINGS.en.rendererLabel);

  const rendererMetric = createMetric(UI_STRINGS.en.rendererLabel);
  const fpsMetric = createMetric(UI_STRINGS.en.fpsLabel);
  const frameTimeMetric = createMetric(UI_STRINGS.en.frameTimeLabel);
  const compassButton = document.createElement("button");
  compassButton.className = "compass-button";
  compassButton.type = "button";
  compassButton.textContent = UI_STRINGS.en.north;
  compassButton.setAttribute("aria-label", UI_STRINGS.en.resetNorth);

  root.append(
    rendererMetric.root,
    fpsMetric.root,
    frameTimeMetric.root,
    compassButton,
  );
  container.append(root);

  return {
    root,
    rendererValue: rendererMetric.value,
    fpsValue: fpsMetric.value,
    frameTimeValue: frameTimeMetric.value,
    compassButton,
    setStatus(message) {
      this.rendererValue.textContent = message;
      this.root.classList.remove("debug-overlay--error");
    },
    setRenderer(renderer) {
      this.rendererValue.textContent = renderer.backend;
      this.rendererValue.title = renderer.fallbackReason ?? "";
      this.root.classList.remove("debug-overlay--error");
    },
    setError(message) {
      this.rendererValue.textContent = `${UI_STRINGS.en.rendererInitializationFailed}: ${message}`;
      this.rendererValue.title = message;
      this.root.classList.add("debug-overlay--error");
    },
    update(fps, frameTimeMs) {
      this.fpsValue.textContent = String(Math.round(fps));
      this.frameTimeValue.textContent = `${frameTimeMs.toFixed(1)} ms`;
    },
  };
}
