// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIntersectionPanel } from "./intersection-panel";

beforeEach(() => {
  document.body.replaceChildren();
});

describe("intersection settings", () => {
  it("opens with the current setting, updates it, and closes on outside tap", () => {
    const change = vi.fn();
    const panel = createIntersectionPanel(document.body, change, vi.fn());
    const tile = [4, -2] as const;

    panel.open(tile, true, [100, 120]);
    const checkbox = panel.root.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(panel.root.hidden).toBe(false);
    expect(checkbox?.checked).toBe(true);

    if (!checkbox) throw new Error("Crosswalk checkbox was not rendered.");
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(change).toHaveBeenCalledWith(tile, false);

    panel.root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(panel.root.hidden).toBe(true);
    panel.dispose();
  });

  it("reports synchronous command failures", () => {
    const error = new Error("Worker is not ready.");
    const onError = vi.fn();
    const panel = createIntersectionPanel(
      document.body,
      () => {
        throw error;
      },
      onError,
    );
    panel.open([0, 0], false, [0, 0]);
    const checkbox = panel.root.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    if (!checkbox) throw new Error("Crosswalk checkbox was not rendered.");
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));

    expect(onError).toHaveBeenCalledWith(error);
    panel.dispose();
  });
});
