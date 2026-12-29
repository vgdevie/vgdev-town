/** TouchTapTracker: detects touch double taps by movement, duration and interval limits. */
import { GAME_CONSTANTS } from "@vgdev/shared";

interface Tap {
  id: number;
  x: number;
  y: number;
  time: number;
}

export class TouchTapTracker {
  private current: Tap | undefined;
  private previous: Tap | undefined;

  start(id: number, x: number, y: number, time: number, single: boolean): void {
    if (!single) {
      this.cancel();
      return;
    }
    this.current = { id, x, y, time };
  }

  move(id: number, x: number, y: number): void {
    if (
      this.current?.id === id &&
      Math.hypot(x - this.current.x, y - this.current.y) >
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      this.cancel();
    }
  }

  end(id: number, x: number, y: number, time: number): boolean {
    this.move(id, x, y);
    const current = this.current;
    this.current = undefined;
    if (
      !current ||
      current.id !== id ||
      time - current.time > GAME_CONSTANTS.camera.touchTapMaxDurationMs
    ) {
      this.previous = undefined;
      return false;
    }
    const previous = this.previous;
    this.previous = { id, x, y, time };
    if (
      previous &&
      time - previous.time <=
        GAME_CONSTANTS.camera.touchDoubleTapMaxIntervalMs &&
      Math.hypot(x - previous.x, y - previous.y) <=
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      this.previous = undefined;
      return true;
    }
    return false;
  }

  cancel(): void {
    this.current = undefined;
    this.previous = undefined;
  }
}
