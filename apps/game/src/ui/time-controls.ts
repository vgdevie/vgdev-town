/** createTimeControls: pause and double-speed buttons for the simulation. */
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";

export function createTimeControls(
  container: HTMLElement,
  onSpeedChange: (scale: number) => void,
  onError: (error: Error) => void,
): { root: HTMLElement; suspend(): () => void; dispose(): void } {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("div");
  root.className = "time-controls";
  let paused = false;
  let fast = false;
  const pause = document.createElement("button");
  pause.type = "button";
  pause.dataset.action = "pause";
  const speed = document.createElement("button");
  speed.type = "button";
  speed.dataset.action = "speed";
  speed.setAttribute("aria-label", strings.doubleTime);
  speed.title = strings.doubleTime;
  speed.append(createIcon("fast-forward"));
  const refresh = () => {
    const label = paused ? strings.resumeTime : strings.pauseTime;
    pause.setAttribute("aria-label", label);
    pause.title = label;
    pause.setAttribute("aria-pressed", String(paused));
    pause.replaceChildren(createIcon(paused ? "play" : "pause"));
    speed.setAttribute("aria-pressed", String(fast));
  };
  const change = (nextPaused: boolean, nextFast: boolean) => {
    try {
      onSpeedChange(nextPaused ? 0 : nextFast ? 2 : 1);
      paused = nextPaused;
      fast = nextFast;
      refresh();
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  pause.addEventListener("click", () => change(!paused, fast));
  speed.addEventListener("click", () => change(paused, !fast));
  root.append(pause, speed);
  container.append(root);
  refresh();
  const send = (scale: number) => {
    try {
      onSpeedChange(scale);
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  return {
    root,
    /** Stops the simulation without touching the buttons; returns the undo. */
    suspend() {
      send(0);
      return () => send(paused ? 0 : fast ? 2 : 1);
    },
    dispose() {
      root.remove();
    },
  };
}
