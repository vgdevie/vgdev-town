import { UI_STRINGS } from "../ui/strings";
import { registerPwa } from "./browser-update";
import type { UpdateManager, UpdateState } from "./update-manager";

interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function startPwaUi(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  compass: HTMLButtonElement,
  lockTools: (locked: boolean) => void = () => {},
): void {
  const strings = UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "pwa-panel";
  root.setAttribute("aria-label", strings.pwaTitle);
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = strings.pwaTitle;
  const build = document.createElement("p");
  build.textContent = `${strings.buildId}: ${__BUILD_ID__}`;
  const check = document.createElement("button");
  check.type = "button";
  check.textContent = strings.checkUpdates;
  const install = document.createElement("button");
  install.type = "button";
  install.textContent = strings.installApp;
  install.hidden = true;
  const help = document.createElement("p");
  help.textContent = strings.installHelp;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const update = document.createElement("button");
  update.type = "button";
  update.textContent = strings.updateApp;
  update.hidden = true;
  details.append(summary, build, check, install, help);
  root.append(details, status, update);
  container.append(root);
  let manager: UpdateManager | undefined;
  let installEvent: InstallEvent | undefined;

  const render = (state: UpdateState) => {
    const messages = {
      idle: strings.updateIdle,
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
    update.hidden = state.kind !== "ready";
    check.disabled = state.kind === "checking" || state.kind === "activating";
    update.disabled = state.kind === "activating";
  };
  render({ kind: "idle" });
  check.addEventListener("click", () => {
    if (manager) void manager.check(true);
    else void initialize();
  });
  update.addEventListener("click", () => {
    if (manager && window.confirm(strings.confirmUpdate)) void manager.apply();
  });
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installEvent = event as InstallEvent;
    install.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    installEvent = undefined;
    install.hidden = true;
    help.hidden = true;
  });
  install.addEventListener("click", () => {
    const prompt = installEvent;
    if (!prompt) return;
    installEvent = undefined;
    install.hidden = true;
    void prompt.prompt().catch((error: unknown) => {
      console.error("PWA installation prompt failed:", error);
      render({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });
  });
  if (window.matchMedia("(display-mode: standalone)").matches)
    help.hidden = true;

  let initializing: Promise<void> | undefined;
  const initialize = (): Promise<void> => {
    if (initializing) return initializing;
    render({ kind: "checking" });
    initializing = (async () => {
      try {
        if (!("serviceWorker" in navigator))
          throw new Error("Service workers require a secure browser context.");
        manager = await registerPwa(canvas, compass, render, lockTools);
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
}
