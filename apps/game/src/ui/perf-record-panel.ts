/** createPerfRecordPanel: record toggle and dialog showing the performance CSV for copying. */
import { UI_STRINGS } from "./strings";

type Strings = Readonly<
  Record<Extract<keyof (typeof UI_STRINGS)["en"], `perf${string}`>, string>
>;

export interface PerfRecordPanel {
  readonly button: HTMLButtonElement;
  readonly dialog: HTMLElement;
  readonly lastLog: HTMLButtonElement;
  setRecording(recording: boolean): void;
  showLog(csv: string): void;
  dispose(): void;
}

/** "Rec"/"Stop" toggle plus a dialog that shows the finished CSV for copying. */
export function createPerfRecordPanel(
  container: HTMLElement,
  strings: Strings,
  onToggle: () => void,
): PerfRecordPanel {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "perf-record-button";
  button.addEventListener("click", onToggle);

  const lastLog = document.createElement("button");
  lastLog.type = "button";
  lastLog.disabled = true;
  lastLog.addEventListener("click", () => {
    dialog.hidden = false;
    text.scrollTop = 0;
  });
  const dialog = document.createElement("section");
  dialog.className = "perf-log";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", strings.perfLogTitle);
  dialog.hidden = true;
  const title = document.createElement("h2");
  title.textContent = strings.perfLogTitle;
  const text = document.createElement("textarea");
  text.className = "perf-log__text";
  text.readOnly = true;
  text.spellcheck = false;
  const status = document.createElement("span");
  status.className = "perf-log__status";
  status.setAttribute("role", "status");
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = strings.perfLogCopy;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = strings.perfLogClose;
  const actions = document.createElement("div");
  actions.className = "perf-log__actions";
  actions.append(status, copy, close);
  dialog.append(title, text, actions);

  copy.addEventListener("click", () => {
    const fallback = () => {
      text.focus();
      text.select();
      const copied = document.execCommand("copy");
      status.textContent = copied
        ? strings.perfLogCopied
        : strings.perfLogCopyFailed;
    };
    if (!navigator.clipboard) {
      fallback();
      return;
    }
    navigator.clipboard
      .writeText(text.value)
      .then(() => (status.textContent = strings.perfLogCopied), fallback);
  });
  close.addEventListener("click", () => {
    dialog.hidden = true;
    status.textContent = "";
  });

  container.append(button, dialog);

  const panel: PerfRecordPanel = {
    button,
    dialog,
    lastLog,
    setRecording(recording) {
      button.textContent = recording
        ? `■ ${strings.perfRecordStop}`
        : `● ${strings.perfRecordStart}`;
      button.setAttribute(
        "aria-label",
        recording ? strings.perfRecordStopLabel : strings.perfRecordStartLabel,
      );
      button.setAttribute("aria-pressed", String(recording));
    },
    showLog(csv) {
      lastLog.disabled = false;
      text.value = csv;
      status.textContent = "";
      dialog.hidden = false;
      text.scrollTop = 0;
    },
    dispose() {
      button.remove();
      dialog.remove();
      lastLog.remove();
    },
  };
  panel.setRecording(false);
  return panel;
}
