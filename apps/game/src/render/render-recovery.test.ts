// @vitest-environment happy-dom
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { afterEach, expect, it, vi } from "vitest";
import { attachRenderRecovery } from "./render-recovery";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const engine = new NullEngine();
  vi.spyOn(engine, "resize");
  vi.spyOn(engine, "wipeCaches");
  const refresh = vi.fn();
  const rebuild = vi.fn(async () => {});
  const error = vi.fn();
  const detach = attachRenderRecovery(engine, refresh, rebuild, error);
  const dispose = () => {
    detach();
    engine.dispose();
  };
  return { engine, refresh, rebuild, error, dispose };
}

it("refreshes on resume and does not reload a rendering world", async () => {
  const fixture = setup();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fixture.refresh).toHaveBeenCalledOnce();
  fixture.engine.onEndFrameObservable.notifyObservers(fixture.engine);
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.rebuild).not.toHaveBeenCalled();
  fixture.dispose();
});

it("waits while hidden, rebuilds once if the context cannot return, and cleans up", async () => {
  const fixture = setup();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fixture.engine.onContextLostObservable.notifyObservers(fixture.engine);
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.rebuild).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.rebuild).toHaveBeenCalledOnce();
  fixture.dispose();
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.rebuild).toHaveBeenCalledOnce();
});

it("uses the restored context without rebuilding, and surfaces failed recovery", async () => {
  const fixture = setup();
  fixture.engine.onContextLostObservable.notifyObservers(fixture.engine);
  fixture.engine.onContextRestoredObservable.notifyObservers(fixture.engine);
  expect(fixture.refresh).toHaveBeenCalledOnce();
  fixture.engine.onEndFrameObservable.notifyObservers(fixture.engine);
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.rebuild).not.toHaveBeenCalled();
  const failure = new Error("Cannot export the world.");
  fixture.rebuild.mockRejectedValueOnce(failure);
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.error).toHaveBeenCalledWith(failure);
  fixture.dispose();
});

it("reports a failed refresh and still attempts recovery when frames do not return", async () => {
  const fixture = setup();
  const failure = new Error("Cannot refresh streamed meshes.");
  fixture.refresh.mockImplementationOnce(() => {
    throw failure;
  });
  window.dispatchEvent(new Event("pageshow"));
  expect(fixture.error).toHaveBeenCalledWith(failure);
  await vi.advanceTimersByTimeAsync(
    GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs,
  );
  expect(fixture.rebuild).toHaveBeenCalledOnce();
  fixture.dispose();
});
