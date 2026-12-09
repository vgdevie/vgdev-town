import { GAME_CONSTANTS } from "@vgdev/shared";
import type { Renderer } from "../render/engine";
import { UI_STRINGS } from "./strings";

export interface DebugOverlay {
  root: HTMLElement;
  fpsValue: HTMLSpanElement;
  compassButton: HTMLButtonElement;
  setStatus(message: string): void;
  setRenderer(renderer: Renderer): void;
  setVehicleDrawCalls(count: number): void;
  setError(message: string): void;
  showNotice(message: string): void;
  update(fps: number): void;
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
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "debug-overlay";
  root.setAttribute("aria-label", UI_STRINGS.en.fpsLabel);

  const fpsMetric = createMetric(UI_STRINGS.en.fpsLabel);
  const vehicleDrawCallsMetric = createMetric(strings.vehicleDrawCallsLabel);
  const compassButton = document.createElement("button");
  compassButton.className = "compass-button";
  compassButton.type = "button";
  compassButton.textContent = UI_STRINGS.en.north;
  compassButton.setAttribute("aria-label", UI_STRINGS.en.resetNorth);

  root.append(fpsMetric.root, compassButton);
  const notice = document.createElement("aside");
  notice.className = "game-error";
  notice.hidden = true;
  const noticeMessage = document.createElement("p");
  noticeMessage.setAttribute("role", "alert");
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = strings.dismissError;
  let noticeTimeout: number | undefined;
  const dismissNotice = () => {
    if (noticeTimeout !== undefined) window.clearTimeout(noticeTimeout);
    noticeTimeout = undefined;
    notice.hidden = true;
    noticeMessage.textContent = "";
  };
  notice.addEventListener("click", dismissNotice);
  notice.append(noticeMessage, dismiss);
  container.append(root, notice);

  return {
    root,
    fpsValue: fpsMetric.value,
    compassButton,
    setStatus(message) {
      this.root.dataset.status = message;
    },
    setRenderer(renderer) {
      this.root.dataset.renderer = renderer.backend;
    },
    setVehicleDrawCalls(count) {
      if (!vehicleDrawCallsMetric.root.isConnected) {
        root.insertBefore(vehicleDrawCallsMetric.root, compassButton);
      }
      vehicleDrawCallsMetric.value.textContent = String(count);
      this.root.dataset.vehicleDrawCalls = String(count);
    },
    setError(message) {
      this.root.dataset.status = message;
      this.showNotice(message);
      if (noticeTimeout !== undefined) window.clearTimeout(noticeTimeout);
      noticeTimeout = undefined;
    },
    showNotice(message) {
      if (noticeTimeout !== undefined) window.clearTimeout(noticeTimeout);
      notice.hidden = false;
      noticeMessage.textContent = message;
      noticeTimeout = window.setTimeout(
        dismissNotice,
        GAME_CONSTANTS.ui.toastDurationMs,
      );
    },
    update(fps) {
      this.fpsValue.textContent = String(Math.round(fps));
    },
  };
}
