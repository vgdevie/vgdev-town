/** enableInstalledFullscreen: requests fullscreen on pointer release for the installed app. */
export function enableInstalledFullscreen(): void {
  if (!document.documentElement.requestFullscreen) return;
  let pending = false;
  document.addEventListener("pointerup", () => {
    if (
      pending ||
      document.fullscreenElement ||
      (!window.matchMedia("(display-mode: standalone)").matches &&
        !window.matchMedia("(display-mode: fullscreen)").matches)
    )
      return;
    pending = true;
    void document.documentElement
      .requestFullscreen()
      .catch((error: unknown) => {
        console.warn("Installed app could not enter fullscreen.", error);
      })
      .finally(() => {
        pending = false;
      });
  });
}
