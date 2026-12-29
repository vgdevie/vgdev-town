/** UpdateManager: state machine for checking and activating service worker updates. */
import { GAME_CONSTANTS } from "@vgdev/shared";

export type UpdateState =
  | {
      kind:
        "idle" | "checking" | "current" | "ready" | "offline" | "activating";
    }
  | { kind: "error"; message: string };

export interface ControllerWait {
  promise: Promise<ServiceWorker | null>;
  cancel(): void;
}

export interface UpdateBackend {
  controller(): ServiceWorker | null;
  waiting(): ServiceWorker | null;
  installing(): ServiceWorker | null;
  online(): boolean;
  update(): Promise<void>;
  identify(worker: ServiceWorker): Promise<string>;
  activate(worker: ServiceWorker): Promise<"activating" | "blocked">;
  waitForController(): ControllerWait;
  now(): number;
  lock(locked: boolean): void;
  reload(): void;
}

export class UpdateManager {
  private checkPromise: Promise<void> | undefined;
  private lastCheck = -Infinity;
  private applying = false;
  private state: UpdateState = { kind: "idle" };

  constructor(
    private readonly backend: UpdateBackend,
    private readonly buildId: string,
    private readonly onState: (state: UpdateState) => void,
  ) {}

  async check(force = false): Promise<void> {
    if (this.applying) return;
    if (this.checkPromise) return this.checkPromise;
    if (!this.backend.online()) {
      this.setState({ kind: "offline" });
      return;
    }
    if (
      !force &&
      this.backend.now() - this.lastCheck <
        GAME_CONSTANTS.pwa.updateCheckIntervalMs
    ) {
      return;
    }
    this.lastCheck = this.backend.now();
    this.setState({ kind: "checking" });
    const operation = this.performCheck();
    this.checkPromise = operation;
    try {
      await operation;
    } finally {
      this.checkPromise = undefined;
    }
  }

  async refresh(): Promise<void> {
    if (this.applying) return;
    try {
      const waiting = this.backend.waiting();
      if (waiting && this.backend.controller()) {
        const id = await this.backend.identify(waiting);
        this.setState({ kind: id === this.buildId ? "current" : "ready" });
      } else if (this.backend.installing()) {
        this.setState({ kind: "checking" });
      } else {
        this.setState({ kind: "current" });
      }
    } catch (error) {
      this.fail(error);
    }
  }

  installationFailed(): void {
    if (!this.applying)
      this.fail(new Error("Service worker installation failed."));
  }

  async apply(): Promise<void> {
    if (this.applying || this.state.kind !== "ready") return;
    const waiting = this.backend.waiting();
    const original = this.backend.controller();
    if (!waiting || !original) {
      this.fail(new Error("The waiting update is no longer available."));
      return;
    }
    this.applying = true;
    this.backend.lock(true);
    this.setState({ kind: "activating" });
    let change: ControllerWait | undefined;
    try {
      const targetId = await this.backend.identify(waiting);
      if (
        targetId === this.buildId ||
        waiting !== this.backend.waiting() ||
        original !== this.backend.controller()
      ) {
        throw new Error("The waiting update changed; check again.");
      }
      change = this.backend.waitForController();
      const result = await this.backend.activate(waiting);
      if (result === "blocked") {
        throw new Error("Close other tabs or app windows and retry.");
      }
      const controller = await change.promise;
      if (
        !controller ||
        (await this.backend.identify(controller)) !== targetId
      ) {
        throw new Error(
          "Unexpected service worker controller after activation.",
        );
      }
      this.backend.reload();
    } catch (error) {
      this.fail(error);
      if (this.backend.controller() === original) {
        this.backend.lock(false);
      }
    } finally {
      change?.cancel();
      this.applying = false;
    }
  }

  private async performCheck(): Promise<void> {
    try {
      await this.backend.update();
      await this.refresh();
    } catch (error) {
      this.fail(error);
    }
  }

  private setState(state: UpdateState): void {
    this.state = state;
    this.onState(state);
  }

  private fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error("PWA update failed:", error);
    this.setState({ kind: "error", message });
  }
}
