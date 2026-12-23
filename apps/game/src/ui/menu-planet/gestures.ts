import { MENU_PLANET } from "@vgdev/shared";

const turn = Math.PI * 2;
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export function planetMotion(yaw: number = MENU_PLANET.initialYaw) {
  let pitch: number = MENU_PLANET.initialPitch;
  let zoom = 1;
  let vx = 0;
  let vy = 0;
  let releaseTime = -Infinity;
  let pointerTime = 0;
  let focusTarget: { yaw: number; pitch: number } | undefined;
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
    focus([x, y, z]: readonly [number, number, number], viewY: number) {
      focusTarget = {
        yaw: Math.atan2(-x, -z),
        pitch: Math.atan2(y, Math.hypot(x, z)) - Math.asin(clamp(viewY, -1, 1)),
      };
      vx = vy = 0;
      releaseTime = -Infinity;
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
        releaseTime = now;
        return;
      }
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
    listen(canvas: HTMLCanvasElement, signal: AbortSignal) {
      canvas.addEventListener(
        "pointerdown",
        (event) => {
          if (event.button !== 0 || pointers.size >= 2) return;
          canvas.setPointerCapture(event.pointerId);
          pointers.set(event.pointerId, event);
          focusTarget = undefined;
          pointerTime = event.timeStamp;
          vx = vy = 0;
        },
        { signal },
      );
      canvas.addEventListener(
        "pointermove",
        (event) => {
          const previous = pointers.get(event.pointerId);
          if (!previous) return;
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
            const scale =
              MENU_PLANET.gestureRadians /
              Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight));
            const dx = (event.clientX - previous.clientX) * scale;
            const dy = (event.clientY - previous.clientY) * scale;
            const seconds = Math.max(1, event.timeStamp - pointerTime) / 1000;
            rotate(dx, dy);
            vx = clamp(
              dx / seconds,
              -MENU_PLANET.maxDragSpeed,
              MENU_PLANET.maxDragSpeed,
            );
            vy = clamp(
              dy / seconds,
              -MENU_PLANET.maxDragSpeed,
              MENU_PLANET.maxDragSpeed,
            );
          }
          pointerTime = event.timeStamp;
        },
        { signal },
      );
      function release(event: PointerEvent) {
        if (!pointers.delete(event.pointerId)) return;
        if (pointers.size || event.type !== "pointerup") vx = vy = 0;
        const idleDamping = Math.exp(
          (-MENU_PLANET.inertiaDecay * (event.timeStamp - pointerTime)) / 1000,
        );
        vx *= idleDamping;
        vy *= idleDamping;
        releaseTime = pointerTime = event.timeStamp;
      }
      for (const event of [
        "pointerup",
        "pointercancel",
        "lostpointercapture",
      ] as const) {
        canvas.addEventListener(event, release, { signal });
      }
    },
  };

  function angleDelta(target: number, current: number): number {
    return Math.atan2(Math.sin(target - current), Math.cos(target - current));
  }
}
