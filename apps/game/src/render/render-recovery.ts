/** attachRenderRecovery: refreshes or rebuilds rendering after context loss or app resume. */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

type RecoveryEngine = Pick<
  AbstractEngine,
  | "onContextLostObservable"
  | "onContextRestoredObservable"
  | "onEndFrameObservable"
  | "resize"
  | "wipeCaches"
>;

export function attachRenderRecovery(
  engine: RecoveryEngine,
  refresh: () => void,
  rebuild: () => Promise<void>,
  onError: (error: Error) => void,
): () => void {
  let lost = false;
  let disposed = false;
  let rebuilding = false;
  let timeout: number | undefined;
  const clearTimeout = () => {
    if (timeout !== undefined) window.clearTimeout(timeout);
    timeout = undefined;
  };
  const watch = () => {
    clearTimeout();
    if (document.hidden || disposed || rebuilding) return;
    timeout = window.setTimeout(() => {
      timeout = undefined;
      rebuilding = true;
      void rebuild()
        .catch((error: unknown) => {
          if (!disposed)
            onError(error instanceof Error ? error : new Error(String(error)));
        })
        .finally(() => {
          rebuilding = false;
        });
    }, GAME_CONSTANTS.graphics.contextRecoveryTimeoutMs);
  };
  const resume = () => {
    if (document.hidden || disposed || rebuilding) return;
    if (!lost) {
      try {
        engine.resize(true);
        engine.wipeCaches(true);
        refresh();
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    }
    watch();
  };
  const lostObserver = engine.onContextLostObservable.add(() => {
    lost = true;
    watch();
  });
  const restoredObserver = engine.onContextRestoredObservable.add(() => {
    lost = false;
    resume();
  });
  const frameObserver = engine.onEndFrameObservable.add(() => {
    if (!lost) clearTimeout();
  });
  const visibility = () => {
    if (document.hidden) clearTimeout();
    else resume();
  };
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pageshow", resume);
  return () => {
    disposed = true;
    clearTimeout();
    engine.onContextLostObservable.remove(lostObserver);
    engine.onContextRestoredObservable.remove(restoredObserver);
    engine.onEndFrameObservable.remove(frameObserver);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pageshow", resume);
  };
}
