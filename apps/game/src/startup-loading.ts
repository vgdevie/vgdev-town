/** Removes the startup loading screen or shows its failure state. */
export function finishStartupLoading(): void {
  document.getElementById("startup")?.remove();
}

export function failStartupLoading(error: unknown): void {
  console.error("Unable to start the game:", error);
  const root = document.getElementById("startup");
  if (!root) return;
  root.setAttribute("role", "alert");
  const message = document.getElementById("startup-message");
  if (message) {
    message.textContent = navigator.language.toLowerCase().startsWith("ru")
      ? "Не удалось загрузить игру. Проверьте подключение и повторите попытку."
      : "Could not load the game. Check your connection and try again.";
  }
  document.getElementById("startup-progress")?.remove();
  const retry = document.getElementById("startup-retry");
  if (retry) retry.hidden = false;
}
