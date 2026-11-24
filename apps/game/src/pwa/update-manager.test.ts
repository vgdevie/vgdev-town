import { describe, expect, it, vi } from "vitest";
import {
  UpdateManager,
  type UpdateBackend,
  type UpdateState,
} from "./update-manager";

function setup() {
  const active = { state: "activated" } as ServiceWorker;
  const waiting = { state: "installed" } as ServiceWorker;
  let controller: ServiceWorker | null = active;
  let pending: ServiceWorker | null = waiting;
  let online = true;
  let resolveChange: (worker: ServiceWorker | null) => void = () => {};
  const states: UpdateState[] = [];
  const backend: UpdateBackend = {
    controller: () => controller,
    waiting: () => pending,
    installing: () => null,
    online: () => online,
    update: vi.fn(async () => {}),
    identify: vi.fn(async (worker) => (worker === active ? "A" : "B")),
    activate: vi.fn<UpdateBackend["activate"]>(async () => "activating"),
    waitForController: () => ({
      promise: new Promise((resolve) => {
        resolveChange = resolve;
      }),
      cancel: vi.fn(),
    }),
    now: () => 100000,
    lock: vi.fn(),
    reload: vi.fn(),
  };
  const manager = new UpdateManager(backend, "A", (state) =>
    states.push(state),
  );
  return {
    manager,
    backend,
    states,
    active,
    waiting,
    setController: (value: ServiceWorker | null) => {
      controller = value;
    },
    setWaiting: (value: ServiceWorker | null) => {
      pending = value;
    },
    setOnline: (value: boolean) => {
      online = value;
    },
    finish: () => {
      controller = waiting;
      resolveChange(waiting);
    },
  };
}

describe("PWA update manager", () => {
  it("does not report a first installation as an update and reports offline", async () => {
    const test = setup();
    test.setController(null);
    await test.manager.check(true);
    expect(test.states.at(-1)).toEqual({ kind: "current" });
    test.setOnline(false);
    await test.manager.check(true);
    expect(test.states.at(-1)).toEqual({ kind: "offline" });
  });

  it("reloads once only after the intended controller takes over", async () => {
    const test = setup();
    await test.manager.check(true);
    expect(test.states.at(-1)).toEqual({ kind: "ready" });
    const apply = test.manager.apply();
    await vi.waitFor(() =>
      expect(test.backend.activate).toHaveBeenCalledOnce(),
    );
    await test.manager.apply();
    expect(test.backend.reload).not.toHaveBeenCalled();
    test.finish();
    await apply;
    expect(test.backend.reload).toHaveBeenCalledOnce();
    expect(test.backend.lock).toHaveBeenCalledWith(true);
  });

  it("restores control on rejection and surfaces the reason", async () => {
    const test = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(test.backend.activate).mockResolvedValue("blocked");
    await test.manager.check(true);
    await test.manager.apply();
    expect(test.states.at(-1)).toMatchObject({
      kind: "error",
      message: expect.stringContaining("other tabs"),
    });
    expect(test.backend.lock).toHaveBeenLastCalledWith(false);
    expect(test.backend.reload).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("surfaces failed checks without reporting an up-to-date version", async () => {
    const test = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(test.backend.update).mockRejectedValue(new Error("network"));
    await test.manager.check(true);
    expect(test.states.at(-1)).toEqual({ kind: "error", message: "network" });
    vi.restoreAllMocks();
  });

  it("coalesces overlapping checks and unlocks after an activation timeout", async () => {
    const test = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let finishCheck: () => void = () => {};
    vi.mocked(test.backend.update).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishCheck = resolve;
        }),
    );
    const first = test.manager.check(true);
    const second = test.manager.check(true);
    expect(test.backend.update).toHaveBeenCalledOnce();
    finishCheck();
    await Promise.all([first, second]);
    vi.spyOn(test.backend, "waitForController").mockReturnValue({
      promise: Promise.reject(new Error("activation timeout")),
      cancel: vi.fn(),
    });
    await test.manager.apply();
    expect(test.states.at(-1)).toEqual({
      kind: "error",
      message: "activation timeout",
    });
    expect(test.backend.lock).toHaveBeenLastCalledWith(false);
    expect(test.backend.reload).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
