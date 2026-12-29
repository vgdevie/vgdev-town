/** showMenuPlanet: standalone planet preview page with music, errors and debug draw calls. */
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { MENU_PLANET } from "@vgdev/shared";
import musicUrl from "./menu-theme.mp3?url";
import { createMenuPlanetScene } from "./scene";
import "./view.css";

const strings = navigator.language.toLowerCase().startsWith("ru")
  ? {
      planet: "Планета с орбиты",
      music: "Музыка",
      audioError: "Не удалось воспроизвести музыку.",
      renderError: "Не удалось открыть предпросмотр планеты.",
      draws: "Вызовы отрисовки",
    }
  : {
      planet: "Planet from orbit",
      music: "Music",
      audioError: "Could not play the music.",
      renderError: "Could not open the planet preview.",
      draws: "Draw calls",
    };

export async function showMenuPlanet(
  parameters: URLSearchParams,
  fixture: boolean,
) {
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) throw new Error("Application root element was not found.");
  app.classList.add("menu-planet");
  const canvas = document.createElement("canvas");
  canvas.className = "game-canvas menu-planet__canvas";
  canvas.setAttribute("aria-label", strings.planet);
  app.append(canvas);

  const status = document.createElement("p");
  status.className = "menu-planet__status";
  status.setAttribute("role", "alert");
  app.append(status);
  const life = new AbortController();
  const { signal } = life;
  const debug = document.createElement("output");
  debug.className = "menu-planet__debug";
  if (parameters.get("debug") === "1") app.append(debug);

  let engine: Engine | undefined;
  let planet: ReturnType<typeof createMenuPlanetScene> | undefined;
  let resize: ResizeObserver | undefined;
  const audio = fixture ? undefined : new Audio();

  function dispose() {
    life.abort();
    resize?.disconnect();
    audio?.pause();
    planet?.dispose();
    engine?.dispose();
  }
  window.addEventListener(
    "pagehide",
    (event) => {
      audio?.pause();
      if (!event.persisted) dispose();
    },
    { signal },
  );

  try {
    const renderer = new Engine(canvas, false, { alpha: false });
    engine = renderer;
    if (renderer.webGLVersion !== 2)
      throw new Error("Menu planet requires WebGL2.");
    renderer.maxFPS = MENU_PLANET.maxFps;
    renderer.renderEvenInBackground = false;
    const rotate = parameters.get("rotate");
    const yaw =
      MENU_PLANET.initialYaw +
      (fixture && rotate !== null && ["0", "90", "180", "270"].includes(rotate)
        ? (Number(rotate) * Math.PI) / 180
        : 0);
    const scene = createMenuPlanetScene(renderer, canvas, yaw);
    planet = scene;
    await scene.ready();
    if (signal.aborted) return;

    let frame = 0;
    let elapsed = 0;
    let previous = performance.now();
    let needsFrame = true;
    resize = new ResizeObserver(() => {
      needsFrame = true;
    });
    resize.observe(canvas);
    renderer.onContextRestoredObservable.add(() => {
      needsFrame = true;
    });
    renderer.runRenderLoop(() => {
      if (fixture && !needsFrame) return;
      if (needsFrame) {
        renderer.setSize(
          Math.max(1, Math.round(canvas.clientWidth * MENU_PLANET.renderScale)),
          Math.max(
            1,
            Math.round(canvas.clientHeight * MENU_PLANET.renderScale),
          ),
        );
        needsFrame = false;
      }
      const now = performance.now();
      if (!fixture) {
        const seconds = Math.min((now - previous) / 1000, 0.1);
        elapsed += seconds;
        scene.motion.advance(now, seconds);
      }
      previous = now;
      const draws = scene.render(elapsed);
      if (debug.isConnected) {
        debug.value = `${strings.draws}: ${draws} / ${MENU_PLANET.maxDrawCalls}`;
      }
      if (fixture) {
        app.dataset.renderFrame = String(++frame);
        app.dataset.testReady = "true";
      }
    });

    if (audio) {
      scene.motion.listen(canvas, signal);
      const title = document.createElement("h1");
      title.className = "menu-planet__title";
      title.textContent = "VGDev Town";
      const music = document.createElement("button");
      music.className = "menu-planet__music";
      music.type = "button";
      music.textContent = strings.music;
      audio.preload = "none";
      audio.src = musicUrl;
      audio.loop = true;
      audio.volume = MENU_PLANET.musicVolume;
      const updateMusic = () =>
        music.setAttribute("aria-pressed", String(!audio.paused));
      const audioError = () => {
        status.textContent = strings.audioError;
      };
      updateMusic();
      audio.addEventListener("playing", updateMusic, { signal });
      audio.addEventListener("pause", updateMusic, { signal });
      audio.addEventListener("error", audioError, { signal });
      music.addEventListener(
        "click",
        async () => {
          status.textContent = "";
          if (!audio.paused) {
            audio.pause();
            return;
          }
          try {
            await audio.play();
          } catch (error) {
            if (
              error instanceof DOMException &&
              error.name === "AbortError" &&
              audio.paused
            )
              return;
            console.error("Menu music:", error);
            audioError();
          }
        },
        { signal },
      );
      app.append(title, music);
    }
  } catch (error) {
    if (signal.aborted) return;
    dispose();
    status.textContent = strings.renderError;
    throw error;
  }
}
