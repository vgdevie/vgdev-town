/** startPwaUi: builds the app update panel and notice, with confirmation before updating. */
import { confirmDialog } from "../ui/confirm-dialog";
import { UI_STRINGS } from "../ui/strings";
import { registerPwa } from "./browser-update";
import type { UpdateManager, UpdateState } from "./update-manager";

export function startPwaUi(
  notificationContainer: HTMLElement,
  canvas: HTMLCanvasElement,
  lockTools: (locked: boolean) => void = () => {},
): HTMLElement {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "pwa-panel";
  root.setAttribute("aria-label", strings.pwaTitle);
  root.dataset.buildId = __BUILD_ID__;
  const action = document.createElement("button");
  action.type = "button";
  action.className = "pwa-panel__action";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  root.append(action, status);
  const notice = document.createElement("section");
  notice.className = "pwa-notice";
  notice.hidden = true;
  const noticeStatus = document.createElement("p");
  noticeStatus.setAttribute("role", "status");
  const noticeUpdate = document.createElement("button");
  noticeUpdate.type = "button";
  noticeUpdate.textContent = strings.updateApp;
  notice.append(noticeStatus, noticeUpdate);
  notificationContainer.append(notice);
  let manager: UpdateManager | undefined;
  let noticeAction = false;
  let updateReady = false;

  const render = (state: UpdateState) => {
    const messages = {
      idle: "",
      checking: strings.updateChecking,
      current: strings.updateCurrent,
      ready: strings.updateReady,
      offline: strings.updateOffline,
      activating: strings.updateActivating,
    };
    status.textContent =
      state.kind === "error"
        ? `${strings.updateError} ${state.message}`
        : messages[state.kind];
    updateReady = state.kind === "ready";
    action.textContent =
      state.kind === "ready" || state.kind === "activating"
        ? strings.updateApp
        : strings.checkUpdates;
    action.disabled =
      state.kind === "checking" || state.kind === "activating";
    notice.hidden =
      state.kind !== "ready" && !(noticeAction && state.kind === "error");
    noticeStatus.textContent = status.textContent;
    noticeUpdate.hidden = state.kind !== "ready";
  };
  render({ kind: "idle" });
  const apply = async (fromNotice: boolean) => {
    const accepted = await confirmDialog({
      message: strings.confirmUpdate,
      accept: strings.updateApp,
      cancel: strings.updateCancel,
    });
    if (!manager || !accepted) return;
    noticeAction = fromNotice;
    await manager.apply();
  };
  action.addEventListener("click", () => {
    if (updateReady) {
      void apply(false);
      return;
    }
    noticeAction = false;
    if (manager) void manager.check(true);
    else void initialize();
  });
  noticeUpdate.addEventListener("click", () => void apply(true));
  // Keeps the browser's own install banner from covering the game.
  window.addEventListener("beforeinstallprompt", (event) =>
    event.preventDefault(),
  );

  let initializing: Promise<void> | undefined;
  const initialize = (): Promise<void> => {
    if (initializing) return initializing;
    render({ kind: "checking" });
    initializing = (async () => {
      try {
        if (!("serviceWorker" in navigator))
          throw new Error("Service workers require a secure browser context.");
        manager = await registerPwa(canvas, render, lockTools);
      } catch (error) {
        console.error("PWA registration failed:", error);
        render({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        initializing = undefined;
      }
    })();
    return initializing;
  };
  void initialize();
  return root;
}
