// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { parseAudioSettings } from "./audio-settings";
import { createPauseMenu } from "./pause-menu";
import { createTimeControls } from "./time-controls";
import { soundForControl } from "./ui-sounds";

function element(html: string): Element {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.firstElementChild!;
}

describe("pause window", () => {
  it("pauses on open, borrows settings and restores them on resume", () => {
    const home = document.createElement("div");
    const settings = document.createElement("section");
    settings.hidden = true;
    home.append(settings);
    document.body.append(home);
    const resume = vi.fn();
    const onMainMenu = vi.fn();
    const menu = createPauseMenu(document.body, {
      settings,
      onPause: () => resume,
      onMainMenu,
    });
    const query = (selector: string) =>
      document.querySelector<HTMLButtonElement>(selector)!;
    menu.root.click();
    const dialog = document.querySelector<HTMLDialogElement>(".pause-menu")!;
    expect(dialog.open).toBe(true);
    query(".pause-menu__settings").click();
    expect(dialog.contains(settings)).toBe(true);
    expect(settings.hidden).toBe(false);

    query(".town-panel__close").click();
    expect(dialog.open).toBe(true);
    expect(settings.parentElement).toBe(home);
    expect(settings.hidden).toBe(true);
    expect(resume).not.toHaveBeenCalled();

    query(".town-panel__close").click();
    expect(dialog.open).toBe(false);
    expect(resume).toHaveBeenCalledOnce();

    menu.root.click();
    query(".pause-menu__main-menu").click();
    expect(dialog.open).toBe(false);
    expect(onMainMenu).toHaveBeenCalledOnce();
    menu.dispose();
    home.remove();
  });

  it("restores the chosen game speed after suspending it", () => {
    const speeds: number[] = [];
    const controls = createTimeControls(
      document.body,
      (scale) => speeds.push(scale),
      () => undefined,
    );
    controls.root
      .querySelector<HTMLButtonElement>('[data-action="speed"]')!
      .click();
    controls.suspend()();
    expect(speeds).toEqual([2, 0, 2]);
    controls.dispose();
  });
});

describe("interface audio", () => {
  it("clamps stored volumes and survives damaged storage", () => {
    expect(
      parseAudioSettings('{"musicPercent":250,"sfxPercent":-5}'),
    ).toEqual({ musicPercent: 100, sfxPercent: 0 });
    expect(parseAudioSettings("{oops")).toEqual(parseAudioSettings(null));
  });

  it("picks a sound from the state of a control", () => {
    expect(soundForControl(element("<button></button>"))).toBe("tap");
    expect(
      soundForControl(element('<button data-sfx="none"></button>')),
    ).toBeUndefined();
    expect(
      soundForControl(element('<button aria-pressed="true"></button>')),
    ).toBe("off");
    expect(
      soundForControl(element('<input type="checkbox" checked>')),
    ).toBe("on");
    const details = element("<details><summary></summary></details>");
    expect(soundForControl(details.firstElementChild!)).toBe("open");
  });
});
