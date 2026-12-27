// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { UI_STRINGS } from "../strings";
import { createBuildToolsPanel, TOOL_CHANGE_EVENT } from "./panel";

afterEach(() => {
  document.body.replaceChildren();
});

describe("build tool selection", () => {
  it("shows zones and manual building categories instead of a root buildings category", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    const toggle = panel.root.querySelector<HTMLButtonElement>(
      ".build-tools__toggle",
    );
    toggle?.click();
    expect(
      panel.root.querySelector('[data-tool-id="zones"]'),
    ).not.toBeNull();
    expect(
      panel.root.querySelector('[data-tool-id="buildings"]'),
    ).toBeNull();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="zones"]')
      ?.click();
    expect(
      panel.root.querySelector('[data-tool-id="manual-buildings"]'),
    ).not.toBeNull();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="manual-buildings"]')
      ?.click();
    expect(
      panel.root.querySelector('[data-tool-id="manual-residential"]'),
    ).not.toBeNull();
    panel.setCurrentTool("zone-clear");
    panel.setCurrentTool(null);
    panel.dispose();
  });
  it("returns to the root after selecting and cancelling a tool, including the eyedropper", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    const toggle = panel.root.querySelector<HTMLButtonElement>(
      ".build-tools__toggle",
    );
    toggle?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="roads"]')
      ?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="street"]')
      ?.click();
    expect(panel.currentTool).toBe("street");
    toggle?.click();
    toggle?.click();
    expect(panel.root.querySelector(".build-tools__path")?.textContent).toBe(
      "Tools",
    );
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="eyedropper"]')
      ?.click();
    expect(panel.currentTool).toBe("eyedropper");
    panel.dispose();
  });
  it("resets the selected tool and reports the change through the event and callback", () => {
    const onToolChange = vi.fn();
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange,
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    const events: (string | null)[] = [];
    panel.root.addEventListener(TOOL_CHANGE_EVENT, (event) => {
      events.push((event as CustomEvent<{ id: string | null }>).detail.id);
    });

    panel.setCurrentTool("street");
    expect(panel.currentTool).toBe("street");
    panel.root
      .querySelector<HTMLButtonElement>(
        `[aria-label="${UI_STRINGS.en.buildToolReset}"]`,
      )
      ?.click();

    expect(panel.currentTool).toBeNull();
    expect(onToolChange.mock.calls).toEqual([["street"], [null]]);
    expect(events).toEqual(["street", null]);
    expect(
      panel.root.querySelector(
        `.build-tools__toggle[aria-label="${UI_STRINGS.en.buildToolsTitle}"]`,
      ),
    ).not.toBeNull();
    expect(
      panel.root.querySelector<HTMLButtonElement>(".build-tools__current")
        ?.hidden,
    ).toBe(true);
    panel.dispose();
  });

  it("reopens the selected tool category even after visiting a different one", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    panel.setCurrentTool("street");
    const current = panel.root.querySelector<HTMLButtonElement>(
      ".build-tools__current",
    );
    current?.click();
    expect(panel.root.querySelector(".build-tools__path")?.textContent).toBe(
      "Tools › Roads",
    );
    panel.root.querySelector<HTMLButtonElement>(".build-tools__back")?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="debug"]')
      ?.click();
    current?.click();
    current?.click();
    expect(panel.root.querySelector(".build-tools__path")?.textContent).toBe(
      "Tools › Roads",
    );

    panel.setCurrentTool("erase");
    current?.click();
    current?.click();
    expect(panel.root.querySelector(".build-tools__path")?.textContent).toBe(
      "Tools › Terrain",
    );
    panel.dispose();
  });

  it("keeps the common history row when tool phases change", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    panel.setHistoryRow({ id: "history", label: "History", buttons: [] });
    panel.setCurrentTool("street");
    panel.setSubmenuRows([{ id: "start", label: "Start", buttons: [] }]);
    panel.setSubmenuRows([{ id: "end", label: "End", buttons: [] }]);
    expect(panel.root.querySelector('[data-row="start"]')).toBeNull();
    expect(panel.root.querySelector('[data-row="end"]')).not.toBeNull();
    expect(panel.root.querySelector('[data-row="history"]')).not.toBeNull();

    panel.setCurrentTool("raise");
    expect(panel.root.querySelector('[data-row="end"]')).toBeNull();
    expect(panel.root.querySelector('[data-row="history"]')).not.toBeNull();
    panel.dispose();
  });
});
