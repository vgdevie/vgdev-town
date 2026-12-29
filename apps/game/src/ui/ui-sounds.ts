/** installUiSounds: plays a fitting sound on interface control clicks; soundForControl picks it. */
import { UI_AUDIO } from "@vgdev/shared";
import { uiSfx, type UiSfxName } from "./ui-sfx";

const CONTROLS =
  "button, input, select, summary, a[href], [role='button'], [role='option'], [data-sfx]";

/** Sound for a click, read before the control's own handlers change state. */
export function soundForControl(control: Element): UiSfxName | undefined {
  const explicit = control.getAttribute("data-sfx");
  if (explicit !== null)
    return explicit === "none" ? undefined : (explicit as UiSfxName);
  if (control instanceof HTMLInputElement) {
    // Checkedness is already toggled when the click event is dispatched.
    if (control.type === "checkbox") return control.checked ? "on" : "off";
    if (control.type === "radio") return "select";
    if (control.type === "range") return undefined;
    return "tap";
  }
  const summaryOwner = control.matches("summary")
    ? control.closest("details")
    : null;
  if (summaryOwner) return summaryOwner.open ? "close" : "open";
  if (control.getAttribute("role") === "option") return "select";
  const expanded = control.getAttribute("aria-expanded");
  if (expanded !== null) return expanded === "true" ? "close" : "open";
  const pressed = control.getAttribute("aria-pressed");
  if (pressed !== null) return pressed === "true" ? "off" : "on";
  return "tap";
}

/** Gives every interface control a sound, including ones created later. */
export function installUiSounds(target: Document): () => void {
  const life = new AbortController();
  let lastTick = 0;
  const options = { capture: true, signal: life.signal };
  for (const type of ["pointerup", "keydown"])
    target.addEventListener(type, () => uiSfx.unlock(), options);
  target.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest(CONTROLS);
      if (!control) return;
      const name = soundForControl(control);
      if (!name) return;
      uiSfx.unlock();
      void uiSfx.play(name);
    },
    options,
  );
  target.addEventListener(
    "input",
    (event) => {
      if (
        !(event.target instanceof HTMLInputElement) ||
        event.target.type !== "range"
      )
        return;
      const now = performance.now();
      if (now - lastTick < UI_AUDIO.sliderTickThrottleMs) return;
      lastTick = now;
      uiSfx.unlock();
      void uiSfx.play("tick");
    },
    options,
  );
  return () => life.abort();
}
