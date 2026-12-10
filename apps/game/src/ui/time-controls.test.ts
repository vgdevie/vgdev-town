// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createTimeControls } from "./time-controls";

afterEach(() => document.body.replaceChildren());

it("toggles pause and double speed independently, preserving the speed on resume", () => {
  const change = vi.fn();
  const controls = createTimeControls(document.body, change, vi.fn());
  const [pause, speed] = controls.root.querySelectorAll("button");
  expect(pause.textContent).toBe("");
  expect(speed.textContent).toBe("");
  pause.click();
  expect(pause.getAttribute("aria-label")).toBe("Resume time");
  expect(pause.getAttribute("aria-pressed")).toBe("true");
  speed.click();
  expect(speed.getAttribute("aria-pressed")).toBe("true");
  pause.click();
  expect(pause.getAttribute("aria-pressed")).toBe("false");
  speed.click();
  expect(change.mock.calls).toEqual([[0], [0], [2], [1]]);
  controls.dispose();
  expect(controls.root.isConnected).toBe(false);
});

it("reports a rejected speed command without changing the displayed state", () => {
  const error = new Error("Worker not ready");
  const onError = vi.fn();
  const controls = createTimeControls(
    document.body,
    () => {
      throw error;
    },
    onError,
  );
  controls.root
    .querySelector<HTMLButtonElement>('[data-action="pause"]')
    ?.click();
  expect(onError).toHaveBeenCalledWith(error);
  expect(
    controls.root.querySelector("button")?.getAttribute("aria-pressed"),
  ).toBe("false");
});
