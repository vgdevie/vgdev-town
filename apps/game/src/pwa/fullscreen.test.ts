// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { enableInstalledFullscreen } from "./fullscreen";

afterEach(() => vi.restoreAllMocks());

it("requests fullscreen only from a gesture in an installed app", async () => {
  const fullscreen = vi.fn(async () => {});
  Object.defineProperty(document.documentElement, "requestFullscreen", {
    value: fullscreen,
    configurable: true,
  });
  let installed = false;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: installed && query === "(display-mode: standalone)",
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  enableInstalledFullscreen();
  document.dispatchEvent(new Event("pointerup"));
  expect(fullscreen).not.toHaveBeenCalled();
  installed = true;
  document.dispatchEvent(new Event("pointerup"));
  expect(fullscreen).toHaveBeenCalledOnce();
  await Promise.resolve();
});
