/** planetMotion: planet drag rotation, inertia and zoom; angle delta and focus pose helpers. */
import { MENU_PLANET } from "@vgdev/shared";

const turn = Math.PI * 2;
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export function angleDelta(target: number, current: number): number {
  return Math.atan2(Math.sin(target - current), Math.cos(target - current));
}

export function planetFocusPose(
  [x, y, z]: readonly [number, number, number],
  viewY: number,
) {
  return {
    yaw: Math.atan2(-x, -z),
    pitch: Math.atan2(y, Math.hypot(x, z)) - Math.asin(clamp(viewY, -1, 1)),
  };
}

export function planetMotion(yaw: number = MENU_PLANET.initialYaw) {
  let pitch: number = MENU_PLANET.initialPitch;
  let zoom = 1;
  let vx = 0;
  let vy = 0;
  let releaseTime = -Infinity;
  let pointerTime = 0;
  let focusTarget: { yaw: number; pitch: number } | undefined;
  let followingCity = false;
  let tap: { id: number; action: () => void } | undefined;
  let drag: { x: number; y: number; moved: boolean } | undefined;
  const pointers = new Map<number, Pick<PointerEvent, "clientX" | "clientY">>();

  function pinchDistance() {
    const [first, second] = pointers.values();
    return first && second
      ? Math.hypot(
          first.clientX - second.clientX,
          first.clientY - second.clientY,
        )
      : 0;
  }

  function rotate(dx: number, dy: number) {
    yaw = (yaw + dx) % turn;
    pitch = clamp(
      pitch + dy,
      Math.min(pitch, -Math.PI / 2),
      Math.max(pitch, Math.PI / 2),
    );
  }

  return {
    get pose() {
      return { pitch, yaw, zoom };
    },
    /** True while a pointer holds the planet or drag inertia still turns it. */
    get moving() {
      return (
        pointers.size > 0 ||
        Math.hypot(vx, vy) >= MENU_PLANET.restSpeed ||
        focusTarget !== undefined
      );
    },
    focus(
      direction: readonly [number, number, number],
      viewY: number,
      immediate = false,
    ) {
      followingCity = true;
      const target = planetFocusPose(direction, viewY);
      focusTarget = immediate ? undefined : target;
      if (immediate) ({ yaw, pitch } = target);
      vx = vy = 0;
      releaseTime = -Infinity;
    },
    clearFocus() {
      if (!followingCity) return;
      followingCity = false;
      focusTarget = undefined;
      releaseTime = performance.now();
    },
    advance(now: number, seconds: number) {
      if (pointers.size) return;
      if (focusTarget) {
        const step = Math.min(1, seconds * 3);
        yaw += angleDelta(focusTarget.yaw, yaw) * step;
        pitch += (focusTarget.pitch - pitch) * step;
        if (
          step === 1 ||
          (Math.abs(angleDelta(focusTarget.yaw, yaw)) < 0.001 &&
            Math.abs(focusTarget.pitch - pitch) < 0.001)
        ) {
          yaw = focusTarget.yaw;
          pitch = focusTarget.pitch;
          focusTarget = undefined;
        }
        return;
      }
      if (followingCity) return;
      const damping = Math.exp(-MENU_PLANET.inertiaDecay * seconds);
      const integral = (1 - damping) / MENU_PLANET.inertiaDecay;
      const orbitTime = Math.min(
        seconds,
        Math.max(0, (now - releaseTime - MENU_PLANET.orbitIdleMs) / 1000),
      );
      rotate(
        vx * integral + (turn * orbitTime) / MENU_PLANET.orbitSeconds,
        vy * integral,
      );
      vx *= damping;
      vy *= damping;
    },
    listen(
      surface: HTMLElement,
      signal: AbortSignal,
      input?: {
        onGrab: () => void;
        /** Called when the last pointer lifts after rotating the planet. */
        onDragEnd?: () => void;
        tapAction: (event: PointerEvent) => (() => void) | undefined;
      },
    ) {
      surface.addEventListener(
        "pointerdown",
        (event) => {
          if (event.button !== 0 || pointers.size >= 2) return;
          surface.setPointerCapture(event.pointerId);
          const action = !pointers.size ? input?.tapAction(event) : undefined;
          tap = action ? { id: event.pointerId, action } : undefined;
          if (!pointers.size)
            drag = { x: event.clientX, y: event.clientY, moved: false };
          pointers.set(event.pointerId, event);
          focusTarget = undefined;
          followingCity = false;
          input?.onGrab();
          pointerTime = event.timeStamp;
          vx = vy = 0;
        },
        { signal },
      );
      surface.addEventListener(
        "pointermove",
        (event) => {
          const previous = pointers.get(event.pointerId);
          if (!previous) return;
          if (tap?.id === event.pointerId) {
            if (
              Math.hypot(
                event.clientX - previous.clientX,
                event.clientY - previous.clientY,
              ) < MENU_PLANET.markerDragThreshold
            )
              return;
            tap = undefined;
          }
          const distance = pinchDistance();
          pointers.set(event.pointerId, event);
          if (pointers.size === 2) {
            if (distance > 0)
              zoom = clamp(
                zoom * (pinchDistance() / distance),
                1,
                MENU_PLANET.maxZoom,
              );
          } else {
            if (
              drag &&
              Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >=
                MENU_PLANET.markerDragThreshold
            )
              drag.moved = true;
            const scale =
              MENU_PLANET.gestureRadians /
              zoom /
              Math.max(1, Math.min(surface.clientWidth, surface.clientHeight));
            const dx = (event.clientX - previous.clientX) * scale;
            const dy = (event.clientY - previous.clientY) * scale;
            const seconds = Math.max(8, event.timeStamp - pointerTime) / 1000;
            rotate(dx, dy);
            const weight = MENU_PLANET.dragVelocitySmoothing;
            vx = clamp(
              vx + (dx / seconds - vx) * weight,
              -MENU_PLANET.maxDragSpeed,
              MENU_PLANET.maxDragSpeed,
            );
            vy = clamp(
              vy + (dy / seconds - vy) * weight,
              -MENU_PLANET.maxDragSpeed,
              MENU_PLANET.maxDragSpeed,
            );
          }
          pointerTime = event.timeStamp;
        },
        { signal },
      );
      function release(event: PointerEvent) {
        const previous = pointers.get(event.pointerId);
        if (!previous) return;
        pointers.delete(event.pointerId);
        const action = tap?.id === event.pointerId ? tap.action : undefined;
        tap = undefined;
        if (pointers.size || event.type !== "pointerup") vx = vy = 0;
        const idleDamping = Math.exp(
          (-MENU_PLANET.inertiaDecay * (event.timeStamp - pointerTime)) / 1000,
        );
        vx *= idleDamping;
        vy *= idleDamping;
        releaseTime = pointerTime = event.timeStamp;
        if (!pointers.size) {
          const dragged = drag?.moved === true;
          drag = undefined;
          if (dragged) input?.onDragEnd?.();
        }
        if (
          event.type === "pointerup" &&
          Math.hypot(
            event.clientX - previous.clientX,
            event.clientY - previous.clientY,
          ) < MENU_PLANET.markerDragThreshold
        )
          action?.();
      }
      for (const event of [
        "pointerup",
        "pointercancel",
        "lostpointercapture",
      ] as const) {
        surface.addEventListener(event, release, { signal });
      }
    },
  };
}
