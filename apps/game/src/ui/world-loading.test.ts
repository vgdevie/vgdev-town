// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWorldLoadingPanel } from "./world-loading";

describe("world loading panel", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("reports loading stages and exposes entry only after the world is ready", () => {
    const onCancel = vi.fn();
    const onEnter = vi.fn();
    const panel = createWorldLoadingPanel(document.body, {
      onCancel,
      onEnter,
      onCreateCity: vi.fn(),
    });

    panel.start("Northport");

    expect(panel.root.classList.contains("world-loading--background")).toBe(
      true,
    );
    expect(panel.root.querySelector("strong")?.textContent).toContain(
      "Northport",
    );
    expect(panel.root.querySelector('[role="status"]')?.textContent).toMatch(
      /metadata|data/i,
    );
    expect(panel.root.querySelector("progress")?.hasAttribute("value")).toBe(
      false,
    );
    expect(
      panel.root.querySelector<HTMLButtonElement>("#world-loading-enter")
        ?.hidden,
    ).toBe(true);

    panel.setStage("chunks", { completed: 2, total: 5 });
    expect(panel.root.querySelector('[role="status"]')?.textContent).toContain(
      "2/5",
    );
    expect(panel.root.querySelector("progress")?.value).toBe(2);

    panel.setStage("meshes", { completed: 1, total: 3 });
    expect(panel.root.querySelector('[role="status"]')?.textContent).toContain(
      "1/3",
    );

    panel.setReady();
    expect(panel.root.querySelector('[role="status"]')?.textContent).toMatch(
      /ready|готов/i,
    );
    expect(
      panel.root.querySelector<HTMLButtonElement>("#world-loading-enter")
        ?.hidden,
    ).toBe(false);
    panel.root
      .querySelector<HTMLButtonElement>("#world-loading-enter")
      ?.click();
    expect(onEnter).toHaveBeenCalledOnce();
    panel.root
      .querySelector<HTMLButtonElement>("#world-loading-cancel")
      ?.click();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("offers a new city action after a load error", () => {
    const onCancel = vi.fn();
    const onEnter = vi.fn();
    const onCreateCity = vi.fn();
    const panel = createWorldLoadingPanel(document.body, {
      onCancel,
      onEnter,
      onCreateCity,
    });

    panel.start("Northport");
    panel.setError("Northport", "Unsupported save");
    expect(panel.root.querySelector('[role="status"]')?.textContent).toContain(
      "Unsupported save",
    );
    panel.root
      .querySelector<HTMLButtonElement>("#world-loading-new-city")
      ?.click();
    expect(onCreateCity).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onEnter).not.toHaveBeenCalled();
  });

  it("keeps ordinary world creation as a blocking loading screen", () => {
    const panel = createWorldLoadingPanel(document.body, {
      onCancel: vi.fn(),
      onEnter: vi.fn(),
      onCreateCity: vi.fn(),
    });

    panel.start("Northport");
    panel.showBlocking();

    expect(panel.root.classList.contains("world-loading--background")).toBe(
      false,
    );
    expect(
      panel.root
        .querySelector(".world-loading__actions")
        ?.hasAttribute("hidden"),
    ).toBe(true);
    panel.hide();
    expect(panel.root.hidden).toBe(true);
  });
});
