import { expect, it } from "vitest";
import { createLayerChoice } from "./layer-choice";

function setup() {
  const state: { layer?: string } = {};
  const choice = createLayerChoice({
    current: () => state.layer,
    apply: (id) => {
      state.layer = id;
    },
  });
  return { state, choice };
}

it("shows the normal city with the tool and restores what was shown", () => {
  const { state, choice } = setup();
  choice.setZoneTool(true);
  expect(state.layer).toBeUndefined();
  // Another zone tool keeps the saved state.
  choice.setZoneTool(true);
  choice.setZoneTool(false);
  expect(state.layer).toBeUndefined();

  choice.openLayer("traffic");
  choice.setZoneTool(true);
  expect(state.layer).toBeUndefined();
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
