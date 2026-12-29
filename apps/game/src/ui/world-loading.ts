/** createWorldLoadingPanel: world loading progress by stage, ready and error states. */
import { UI_STRINGS } from "./strings";

export type WorldLoadStage = "metadata" | "chunks" | "meshes";

export interface WorldLoadingPanel {
  root: HTMLElement;
  showBlocking(): void;
  setBlockingProgress(completed: number, total: number): void;
  start(cityName: string): void;
  setStage(
    stage: WorldLoadStage,
    progress?: { completed: number; total: number },
  ): void;
  setReady(): void;
  setError(cityName: string, reason: string): void;
  hide(): void;
}

export function createWorldLoadingPanel(
  container: HTMLElement,
  actions: {
    onCancel(): void;
    onEnter(): void;
    onCreateCity(): void;
  },
): WorldLoadingPanel {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "world-loading";
  root.hidden = true;
  const title = document.createElement("strong");
  title.className = "world-loading__title";
  title.id = "world-loading-title";
  title.hidden = true;
  const status = document.createElement("span");
  status.id = "world-loading-status";
  status.setAttribute("role", "status");
  status.textContent = strings.worldLoading;
  const progress = document.createElement("progress");
  progress.className = "world-loading__progress";
  progress.setAttribute("aria-labelledby", status.id);
  const actionsRoot = document.createElement("div");
  actionsRoot.className = "world-loading__actions";
  const cancel = document.createElement("button");
  cancel.id = "world-loading-cancel";
  cancel.type = "button";
  cancel.textContent = strings.worldLoadingCancel;
  cancel.addEventListener("click", actions.onCancel);
  const enter = document.createElement("button");
  enter.id = "world-loading-enter";
  enter.type = "button";
  enter.textContent = strings.worldLoadingEnter;
  enter.hidden = true;
  enter.addEventListener("click", actions.onEnter);
  const createCity = document.createElement("button");
  createCity.id = "world-loading-new-city";
  createCity.type = "button";
  createCity.textContent = strings.worldLoadingNewCity;
  createCity.hidden = true;
  createCity.addEventListener("click", actions.onCreateCity);
  actionsRoot.append(cancel, enter, createCity);
  root.append(title, status, progress, actionsRoot);
  container.append(root);

  const formatProgress = (template: string, completed: number, total: number) =>
    template
      .replace("{completed}", String(completed))
      .replace("{total}", String(total));

  function setProgress(completed: number, total: number): void {
    if (total <= 0) {
      progress.removeAttribute("value");
      return;
    }
    progress.max = total;
    progress.value = Math.min(completed, total);
  }

  return {
    root,
    showBlocking() {
      root.classList.remove("world-loading--background");
      root.hidden = false;
      title.hidden = true;
      actionsRoot.hidden = true;
      status.textContent = strings.worldLoading;
      progress.removeAttribute("value");
    },
    setBlockingProgress(completed, total) {
      setProgress(completed, total);
    },
    start(cityName) {
      root.classList.add("world-loading--background");
      root.hidden = false;
      title.hidden = false;
      title.textContent = strings.worldLoadingCity.replace("{city}", cityName);
      status.textContent = strings.worldLoadingMetadata;
      progress.removeAttribute("value");
      actionsRoot.hidden = false;
      cancel.hidden = false;
      enter.hidden = true;
      createCity.hidden = true;
    },
    setStage(stage, stageProgress) {
      const message =
        stage === "metadata"
          ? strings.worldLoadingMetadata
          : stage === "chunks"
            ? strings.worldLoadingChunks
            : strings.worldLoadingMeshes;
      if (stageProgress) {
        status.textContent = formatProgress(
          message,
          stageProgress.completed,
          stageProgress.total,
        );
        setProgress(stageProgress.completed, stageProgress.total);
      } else {
        status.textContent = message;
        progress.removeAttribute("value");
      }
    },
    setReady() {
      status.textContent = strings.worldLoadingReady;
      progress.max = 1;
      progress.value = 1;
      cancel.hidden = true;
      enter.hidden = false;
      createCity.hidden = true;
    },
    setError(cityName, reason) {
      root.classList.add("world-loading--background");
      root.hidden = false;
      title.hidden = false;
      title.textContent = strings.worldLoadingCity.replace("{city}", cityName);
      status.textContent = strings.worldLoadingError.replace("{error}", reason);
      progress.removeAttribute("value");
      actionsRoot.hidden = false;
      cancel.hidden = true;
      enter.hidden = true;
      createCity.hidden = false;
    },
    hide() {
      root.hidden = true;
      root.classList.remove("world-loading--background");
    },
  };
}
