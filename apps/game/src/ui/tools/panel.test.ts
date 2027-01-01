// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILDING_CATALOG } from "../../render/building-catalog";
import { buildingFolder, TOOL_REGISTRY } from "./registry";
import { UI_STRINGS } from "../strings";
import { createBuildToolsPanel, TOOL_CHANGE_EVENT } from "./panel";

afterEach(() => {
  document.body.replaceChildren();
});

describe("build tool selection", () => {
  it.each([
    ["special", "zones", "special"],
    ["utility/power", "utility", "power"],
    ["utility/water", "utility", "waterSupply"],
    ["utility/sewage", "utility", "sewage"],
    ["utility/waste", "utility", "waste"],
    ["civic/education/school", "civic", "education"],
    ["civic/education/college", "civic", "education"],
    ["civic/education/university", "civic", "education"],
    ["civic/health", "civic", "health"],
    ["civic/fire", "civic", "fire"],
    ["civic/police", "civic", "police"],
    ["leisure/parks", "leisure", "parks"],
    ["leisure/sport", "leisure", "sport"],
    ["leisure/culture", "leisure", "culture"],
    ["leisure/religion", "leisure", "religion"],
    ["decor/objects", "decor", "objects"],
    ["decor/landmarks", "decor", "landmarks"],
  ])("routes %s to %s / %s", (category, parent, id) => {
    expect(buildingFolder(category)).toBe(id);
    expect(TOOL_REGISTRY).toContainEqual(
      expect.objectContaining({ id, parent, kind: "category" }),
    );
  });
  it("shows all zone subtypes together and selects zone marking by default", () => {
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
    expect(panel.root.querySelector('[data-tool-id="transport"]')).toBeNull();
    expect(panel.root.querySelector('[data-tool-id="zones"]')).not.toBeNull();
    expect(
      panel.root
        .querySelector('[data-tool-id="civic"] img')
        ?.getAttribute("src"),
    ).toBe("/assets/tool-icons/services.png");
    expect(
      panel.root
        .querySelector('[data-tool-id="roads"] img')
        ?.getAttribute("src"),
    ).toBe("/assets/tool-icons/roads.png");
    expect(panel.root.querySelector('[data-tool-id="buildings"]')).toBeNull();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="zones"]')
      ?.click();
    expect(panel.root.querySelectorAll(".build-tools__item img")).toHaveLength(
      11,
    );
    expect(panel.root.querySelector('[data-tool-id="zone-clear"]')).toBeNull();
    expect(
      panel.root.querySelector('[data-tool-id="zone-residential"]'),
    ).toBeNull();
    expect(
      panel.root.querySelector('[data-tool-id="zone-residential-low"]'),
    ).not.toBeNull();
    expect(
      panel.root.querySelector('[data-tool-id="zone-residential-medium"]'),
    ).not.toBeNull();
    expect(
      panel.root.querySelector('[data-tool-id="zone-residential-high"]'),
    ).not.toBeNull();
    expect(
      panel.root.querySelector('[data-tool-id="zone-commercial-low"]'),
    ).not.toBeNull();
    expect(
      panel.root.querySelector<HTMLInputElement>(
        ".build-tools__zone-mode input",
      )?.checked,
    ).toBe(true);
    expect(
      Array.from(
        panel.root.querySelectorAll<HTMLButtonElement>(".build-tools__item"),
      ).map((button) => button.dataset.toolId),
    ).toEqual([
      "zone-residential-low",
      "zone-residential-medium",
      "zone-residential-high",
      "zone-commercial-low",
      "zone-commercial-high",
      "zone-office-low",
      "zone-office-high",
      "zone-industrial-low",
      "zone-industrial-high",
      "zone-logistics",
      "zone-mixed",
    ]);
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="zone-residential-low"]')
      ?.click();
    expect(panel.currentTool).toBe("zone-residential-low");
    panel.dispose();
  });

  it("opens the matching catalog in manual mode and keeps service buildings accessible", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    panel.root
      .querySelector<HTMLButtonElement>(".build-tools__toggle")
      ?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="zones"]')
      ?.click();
    const zoneModeSwitch = panel.root.querySelector<HTMLInputElement>(
      ".build-tools__zone-mode input",
    );
    expect(zoneModeSwitch).not.toBeNull();
    if (!zoneModeSwitch) throw new Error("Missing zone mode switch.");
    zoneModeSwitch.checked = false;
    zoneModeSwitch.dispatchEvent(new Event("change", { bubbles: true }));
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="zone-residential-low"]')
      ?.click();

    const expectedResidentialBuildings = BUILDING_CATALOG.filter(
      (building) =>
        building.status === "approved" &&
        building.category === "residential/low",
    ).map((building) => `building:${building.assetId}`);
    const visibleBuildingIds = Array.from(
      panel.root.querySelectorAll<HTMLElement>(".build-tools__item--building"),
    ).map((button) => button.dataset.toolId);
    expect(visibleBuildingIds).toEqual(expectedResidentialBuildings);
    expect(panel.root.querySelector(".build-tools__path")?.textContent).toBe(
      `Tools › Zones › ${UI_STRINGS.en.zoneResidentialLow}`,
    );

    panel.root.querySelector<HTMLButtonElement>(".build-tools__back")?.click();
    expect(zoneModeSwitch.checked).toBe(false);
    expect(panel.root.querySelector('[data-tool-id="civic"]')).toBeNull();
    panel.root.querySelector<HTMLButtonElement>(".build-tools__back")?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="civic"]')
      ?.click();
    panel.root
      .querySelector<HTMLButtonElement>('[data-tool-id="education"]')
      ?.click();
    expect(
      panel.root.querySelector(".build-tools__item--building"),
    ).not.toBeNull();
    panel.dispose();
  });

  it("keeps demolition and the eyedropper outside the panel and hides them while it is open", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    const quickTools = panel.root.querySelector<HTMLElement>(
      ".build-tools__quick-tools",
    );
    expect(quickTools?.hidden).toBe(false);
    panel.root
      .querySelector<HTMLButtonElement>(".build-tools__toggle")
      ?.click();
    expect(quickTools?.hidden).toBe(true);
    expect(
      panel.root.querySelector('.build-tools__panel [data-tool-id="demolish"]'),
    ).toBeNull();
    expect(
      panel.root.querySelector(
        '.build-tools__panel [data-tool-id="eyedropper"]',
      ),
    ).toBeNull();
    panel.root
      .querySelector<HTMLButtonElement>(".build-tools__toggle")
      ?.click();
    panel.root
      .querySelector<HTMLButtonElement>(
        '.build-tools__quick-tool[data-tool-id="eyedropper"]',
      )
      ?.click();
    expect(panel.currentTool).toBe("eyedropper");
    panel.dispose();
  });
  it("hides quick tools and shifts submenu when a tool is active", () => {
    const panel = createBuildToolsPanel(document.body, {
      graphVisible: false,
      onToolChange: vi.fn(),
      onToggle: vi.fn(),
      onUnavailable: vi.fn(),
      onError: vi.fn(),
    });
    panel.root
      .querySelector<HTMLButtonElement>(
        '.build-tools__quick-tool[data-tool-id="demolish"]',
      )
      ?.click();
    expect(
      panel.root.querySelector<HTMLElement>(".build-tools__quick-tools")
        ?.hidden,
    ).toBe(true);
    expect(panel.root.classList.contains("build-tools--tool-active")).toBe(
      true,
    );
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
      .querySelector<HTMLButtonElement>(
        '.build-tools__quick-tool[data-tool-id="eyedropper"]',
      )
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
      "Tools › Nature",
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
