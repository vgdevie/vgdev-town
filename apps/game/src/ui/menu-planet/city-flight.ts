/** runCityFlight: skippable cloud transition that hides the swap between planet and city. */
import { MENU_PLANET } from "@vgdev/shared";
import { uiSfx } from "../ui-sfx";
import "./city-flight.css";

interface CityFlight {
  direction: "enter" | "return";
  depart: (amount: number) => void;
  swap: (skipped: boolean) => Promise<void>;
  arrive: (amount: number) => void;
}

const frame = () =>
  new Promise<number>((resolve) => requestAnimationFrame(resolve));
const ease = (t: number) => t * t * (3 - 2 * t);

export async function runCityFlight(
  app: HTMLElement,
  skipLabel: string,
  flight: CityFlight,
): Promise<void> {
  const clouds = document.createElement("button");
  clouds.type = "button";
  clouds.className = "city-flight";
  clouds.setAttribute("aria-label", skipLabel);
  const previouslyFocused = document.activeElement;
  let skipped = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const skip = () => {
    skipped = true;
    uiSfx.stopFlight();
  };
  clouds.addEventListener("click", skip);
  clouds.addEventListener("keydown", (event) => {
    if (event.key === "Escape") skip();
  });
  const { approachMs, coverMs, descentMs, cityRevealFraction } =
    MENU_PLANET.flight;
  const entering = flight.direction === "enter";
  uiSfx.unlock();
  void uiSfx.playFlight();

  const paint = (opacity: number, amount: number, cityHaze: number) => {
    // Keep all visual state on the overlay itself. A missing city/canvas frame
    // must never make the cloud bank disappear or expose the swap gap.
    clouds.style.setProperty("--cloud-opacity", String(opacity));
    clouds.style.setProperty("--cloud-scale", String(1 + amount));
    clouds.style.setProperty("--city-haze-opacity", String(cityHaze));
  };
  const animate = async (ms: number, update: (progress: number) => void) => {
    const start = performance.now();
    let progress = 0;
    while (!skipped && progress < 1) {
      const now = await frame();
      if (skipped) break;
      progress = Math.min(1, (now - start) / ms);
      update(Math.max(0, progress));
    }
  };

  app.inert = true;
  app.classList.add("city-flight-active");
  document.body.append(clouds);
  clouds.focus({ preventScroll: true });
  try {
    clouds.dataset.phase = "departure";
    await animate(entering ? approachMs + coverMs : descentMs, (progress) => {
      flight.depart(ease(progress));
      const opacity = entering
        ? Math.max(
            0,
            (progress * (approachMs + coverMs) - approachMs) / coverMs,
          )
        : progress;
      paint(
        ease(Math.min(1, opacity)),
        progress,
        entering ? 0 : ease(progress),
      );
    });
    paint(1, 1, 0);
    clouds.dataset.phase = "covered";
    // At least one opaque frame is painted before either scene changes.
    await frame();
    await frame();
    await flight.swap(skipped);
    clouds.dataset.phase = "arrival";
    await animate(entering ? descentMs : coverMs + approachMs, (progress) => {
      const amount = 1 - ease(progress);
      const cameraProgress = entering
        ? Math.max(
            0,
            (progress - cityRevealFraction) / (1 - cityRevealFraction),
          )
        : progress;
      flight.arrive(1 - ease(cameraProgress));
      const opacity = entering
        ? Math.max(0, 1 - progress / cityRevealFraction)
        : Math.max(0, 1 - (progress * (coverMs + approachMs)) / coverMs);
      paint(ease(opacity), amount, entering ? ease(Math.min(1, opacity)) : 0);
    });
    flight.arrive(0);
  } finally {
    uiSfx.stopFlight();
    clouds.remove();
    app.classList.remove("city-flight-active");
    app.inert = false;
    if (
      previouslyFocused instanceof HTMLElement &&
      previouslyFocused.isConnected
    ) {
      previouslyFocused.focus({ preventScroll: true });
    }
  }
}
