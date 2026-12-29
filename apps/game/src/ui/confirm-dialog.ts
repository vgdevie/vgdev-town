/** confirmDialog: in-game promise-based replacement for window.confirm. */
interface ConfirmOptions {
  message: string;
  accept: string;
  cancel: string;
}

/** In-game replacement for window.confirm in the town panel style. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className = "pause-menu confirm-dialog";
  const panel = document.createElement("div");
  panel.className = "town-panel pause-menu__panel";
  const body = document.createElement("div");
  body.className = "town-panel__body";
  const message = document.createElement("p");
  message.textContent = options.message;
  dialog.setAttribute("aria-label", options.message);
  const accept = document.createElement("button");
  accept.type = "button";
  accept.className = "town-button town-button--accent confirm-dialog__accept";
  accept.textContent = options.accept;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "town-button confirm-dialog__cancel";
  cancel.textContent = options.cancel;
  body.append(message, accept, cancel);
  panel.append(body);
  dialog.append(panel);
  document.body.append(dialog);

  return new Promise((resolve) => {
    accept.addEventListener("click", () => dialog.close("accept"));
    cancel.addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "accept");
    });
    dialog.showModal();
  });
}
