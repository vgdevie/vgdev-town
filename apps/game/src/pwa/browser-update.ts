import { GAME_CONSTANTS } from "@vgdev/shared";
import { UpdateManager, type UpdateBackend } from "./update-manager";

function request(worker: ServiceWorker, type: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      reject(new Error(`Service worker ${type} timed out.`));
    }, GAME_CONSTANTS.pwa.messageTimeoutMs);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      window.clearTimeout(timeout);
      channel.port1.close();
      resolve(event.data);
    };
    try {
      worker.postMessage({ type }, [channel.port2]);
    } catch (error) {
      window.clearTimeout(timeout);
      channel.port1.close();
      reject(error);
    }
  });
}

function messageRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    throw new Error("Invalid service worker response.");
  }
  return value as Record<string, unknown>;
}

export function createBrowserBackend(
  registration: ServiceWorkerRegistration,
  canvas: HTMLCanvasElement,
  compass: HTMLButtonElement,
  lockTools: (locked: boolean) => void = () => {},
): UpdateBackend {
  return {
    controller: () => navigator.serviceWorker.controller,
    waiting: () => registration.waiting,
    installing: () => registration.installing,
    online: () => navigator.onLine,
    update: async () => {
      await registration.update();
    },
    identify: async (worker) => {
      const response = messageRecord(await request(worker, "GET_BUILD_ID"));
      if (
        response.type !== "BUILD_ID" ||
        typeof response.buildId !== "string"
      ) {
        throw new Error("Invalid service worker build ID.");
      }
      return response.buildId;
    },
    activate: async (worker) => {
      const response = messageRecord(await request(worker, "ACTIVATE"));
      if (response.type === "BLOCKED") return "blocked";
      if (response.type !== "ACTIVATING")
        throw new Error("Invalid activation response.");
      return "activating";
    },
    waitForController: () => {
      let cleanup = () => {};
      const promise = new Promise<ServiceWorker | null>((resolve, reject) => {
        const onChange = () => {
          cleanup();
          resolve(navigator.serviceWorker.controller);
        };
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error("Service worker activation timed out."));
        }, GAME_CONSTANTS.pwa.activationTimeoutMs);
        cleanup = () => {
          window.clearTimeout(timeout);
          navigator.serviceWorker.removeEventListener(
            "controllerchange",
            onChange,
          );
        };
        navigator.serviceWorker.addEventListener("controllerchange", onChange);
      });
      return { promise, cancel: () => cleanup() };
    },
    now: () => Date.now(),
    lock: (locked) => {
      canvas.inert = locked;
      compass.disabled = locked;
      lockTools(locked);
    },
    reload: () => location.reload(),
  };
}

export async function registerPwa(
  canvas: HTMLCanvasElement,
  compass: HTMLButtonElement,
  onState: ConstructorParameters<typeof UpdateManager>[2],
  lockTools: (locked: boolean) => void = () => {},
): Promise<UpdateManager> {
  const registration = await navigator.serviceWorker.register("/sw.js", {
    scope: "/",
    updateViaCache: "none",
  });
  const manager = new UpdateManager(
    createBrowserBackend(registration, canvas, compass, lockTools),
    __BUILD_ID__,
    onState,
  );
  const observe = (worker: ServiceWorker) => {
    let installed =
      worker.state === "installed" || worker.state === "activated";
    worker.addEventListener("statechange", () => {
      if (worker.state === "redundant" && !installed)
        manager.installationFailed();
      else if (worker.state === "installed") {
        installed = true;
        void manager.refresh();
      }
    });
  };
  if (registration.installing) observe(registration.installing);
  registration.addEventListener("updatefound", () => {
    if (registration.installing) {
      observe(registration.installing);
      void manager.refresh();
    }
  });
  window.addEventListener("online", () => {
    void manager.check(true);
  });
  window.addEventListener("offline", () => {
    void manager.check();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void manager.check();
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    void manager.refresh();
  });
  await manager.check(true);
  return manager;
}
