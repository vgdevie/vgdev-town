import { expect, it, vi } from "vitest";
import { createLayerChoice } from "./layer-choice";

function setup(saved: string | null = null) {
  const state: { layer?: string } = {};
  const storage = { getItem: vi.fn(() => saved), setItem: vi.fn() };
  const choice = createLayerChoice({
    current: () => state.layer,
    apply: (id) => {
      state.layer = id;
    },
    storage,
  });
  return { state, storage, choice };
}

it("opens the zone layer with the tool and restores what was shown", () => {
  const { state, choice } = setup();
  choice.setZoneTool(true);
  expect(state.layer).toBe("zones");
  // Another zone tool keeps the saved state.
  choice.setZoneTool(true);
  choice.setZoneTool(false);
  expect(state.layer).toBeUndefined();

  choice.openLayer("traffic");
  choice.setZoneTool(true);
  choice.setZoneTool(false);
  expect(state.layer).toBe("traffic");
});

it("keeps the layer the player chose while the tool was open", () => {
  const { state, choice } = setup();
  choice.setZoneTool(true);
  choice.openLayer("traffic");
  choice.setZoneTool(false);
  expect(state.layer).toBe("traffic");

  choice.openLayer("zones");
  choice.setZoneTool(true);
  choice.setZoneTool(false);
  expect(state.layer).toBe("zones");
});

it("remembers that the automatic layer is off", () => {
  const { state, storage, choice } = setup("off");
  expect(choice.autoZones()).toBe(false);
  choice.setZoneTool(true);
  expect(state.layer).toBeUndefined();
  choice.setZoneTool(false);
  choice.setAutoZones(true);
  expect(storage.setItem).toHaveBeenCalledWith(expect.any(String), "on");
  choice.setZoneTool(true);
  expect(state.layer).toBe("zones");
});
