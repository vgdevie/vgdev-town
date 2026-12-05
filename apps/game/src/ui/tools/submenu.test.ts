// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createToolSubmenu } from "./submenu";

describe("tool submenu", () => {
  it("renders button states and reports why unavailable actions cannot run", () => {
    const onPress = vi.fn();
    const onUnavailable = vi.fn();
    const submenu = createToolSubmenu(onUnavailable);
    submenu.setRows([
      {
        id: "brush",
        label: "Brush",
        value: 3,
        buttons: [
          { id: "off", label: "Off", icon: "minus", active: false, onPress },
          { id: "on", label: "On", icon: "plus", active: true, onPress },
          {
            id: "blocked",
            label: "Unavailable",
            icon: "plus",
            unavailableReason: "Cannot increase the value",
            onPress,
          },
        ],
      },
    ]);

    expect(
      submenu.root.querySelector(".tool-submenu__value")?.textContent,
    ).toBe("3");
    const off = submenu.root.querySelector<HTMLButtonElement>(
      '[data-action="off"]',
    );
    const on =
      submenu.root.querySelector<HTMLButtonElement>('[data-action="on"]');
    const blocked = submenu.root.querySelector<HTMLButtonElement>(
      '[data-action="blocked"]',
    );
    expect(off?.getAttribute("aria-pressed")).toBe("false");
    expect(on?.getAttribute("aria-pressed")).toBe("true");
    expect(blocked?.getAttribute("aria-disabled")).toBe("true");
    off?.click();
    blocked?.click();
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledWith("Cannot increase the value");

    submenu.setRows([
      {
        id: "next-phase",
        label: "End",
        value: 5,
        buttons: [{ id: "on", label: "On", icon: "plus", onPress }],
      },
    ]);
    expect(submenu.root.querySelector('[data-row="brush"]')).toBeNull();
    expect(
      submenu.root.querySelector('[data-row="next-phase"] .tool-submenu__value')
        ?.textContent,
    ).toBe("5");
    expect(submenu.root.querySelector('[data-action="blocked"]')).toBeNull();
  });
});
