// @vitest-environment happy-dom
import { MENU_PLANET } from "@vgdev/shared";
import { expect, test, vi } from "vitest";
import { planetMotion } from "./gestures";
import { cityDirections, elevation } from "./terrain";

function input(
  options?: Parameters<ReturnType<typeof planetMotion>["listen"]>[2],
) {
  const canvas = document.createElement("canvas");
  Object.defineProperties(canvas, {
    clientWidth: { value: 600 },
    clientHeight: { value: 400 },
  });
  canvas.setPointerCapture = vi.fn();
  const motion = planetMotion();
  motion.listen(canvas, new AbortController().signal, options);
  return {
    motion,
    pointer(type: string, id: number, x: number, y = 0) {
      const event = new PointerEvent(type, {
        pointerId: id,
        pointerType: "touch",
        clientX: x,
        clientY: y,
      });
      canvas.dispatchEvent(event);
      return event.timeStamp;
    },
  };
}

test("drag rotates both axes, coasts, and delays automatic orbit", () => {
  const { motion, pointer } = input();
  const original = motion.pose;
  const pressed = pointer("pointerdown", 1, 100);
  motion.advance(pressed + 1_000, 1);
  expect(motion.pose).toEqual(original);

  pointer("pointermove", 1, 160, 45);
  expect(motion.pose.yaw).toBeGreaterThan(original.yaw);
  expect(motion.pose.pitch).toBeGreaterThan(original.pitch);
  const released = pointer("pointerup", 1, 160, 45);
  const dragged = motion.pose;
  motion.advance(released + 100, 0.1);
  expect(motion.pose.yaw).toBeGreaterThan(dragged.yaw);

  motion.advance(released + 6_100, 6);
  const settled = motion.pose;
  motion.advance(released + MENU_PLANET.orbitIdleMs, 1);
  expect(motion.pose.yaw).toBeCloseTo(settled.yaw, 5);
  motion.advance(released + MENU_PLANET.orbitIdleMs + 1_000, 1);
  expect(motion.pose.yaw).toBeGreaterThan(settled.yaw);
});

test("a sharp flick turns the heavy globe gently and slower when zoomed", () => {
  const { motion, pointer } = input();
  const original = motion.pose;
  pointer("pointerdown", 1, 0);
  pointer("pointermove", 1, 400);
  const released = pointer("pointerup", 1, 400);
  const dragged = motion.pose;
  expect(dragged.yaw - original.yaw).toBeCloseTo(MENU_PLANET.gestureRadians, 5);
  motion.advance(released + 5_000, 5);
  expect(motion.pose.yaw - dragged.yaw).toBeLessThanOrEqual(
    MENU_PLANET.maxDragSpeed / MENU_PLANET.inertiaDecay + 1e-6,
  );

  pointer("pointerdown", 1, 100);
  pointer("pointerdown", 2, 120);
  pointer("pointermove", 2, 270);
  pointer("pointerup", 2, 270);
  const zoomed = motion.pose;
  pointer("pointermove", 1, 500);
  expect(motion.pose.yaw - zoomed.yaw).toBeCloseTo(
    MENU_PLANET.gestureRadians / MENU_PLANET.maxZoom,
    5,
  );
});

test("pinch is clamped in both directions and never adds drag inertia", () => {
  const { motion, pointer } = input();
  const { yaw, pitch } = motion.pose;
  pointer("pointerdown", 1, 100);
  pointer("pointerdown", 2, 120);
  pointer("pointermove", 2, 270);
  expect(motion.pose).toEqual({ yaw, pitch, zoom: 1.6 });
  pointer("pointermove", 2, 104);
  expect(motion.pose).toEqual({ yaw, pitch, zoom: 1 });
  pointer("pointercancel", 1, 100);
  const released = pointer("pointerup", 2, 104);
  motion.advance(released + 500, 0.5);
  expect(motion.pose).toEqual({ yaw, pitch, zoom: 1 });
});

test("the latest city stays focused across the yaw seam until a drag takes over", () => {
  const { motion, pointer } = input();
  motion.focus([0, 0, -1], 0.7);
  motion.advance(1_000, 1);

  const angle = Math.PI - 0.05;
  motion.focus([-Math.sin(angle), 0, -Math.cos(angle)], 0.7);
  motion.advance(2_000, 1);
  motion.focus([-Math.sin(-angle), 0, -Math.cos(-angle)], 0.7);
  motion.advance(2_100, 0.1);
  expect(motion.pose.yaw).toBeGreaterThan(angle);
  expect(motion.pose.yaw - angle).toBeLessThan(0.1);
  motion.advance(3_100, 1);
  const focused = motion.pose;
  motion.advance(3_100 + MENU_PLANET.orbitIdleMs + 1_000, 1);
  expect(motion.pose).toEqual(focused);

  pointer("pointerdown", 1, 100);
  pointer("pointermove", 1, 150, 10);
  const dragged = motion.pose;
  const released = pointer("pointercancel", 1, 150, 10);
  motion.advance(released + 1_000, 1);
  expect(motion.pose).toEqual(dragged);
});

test("marker touches select on release, while dragging or pinching never selects", () => {
  const select = vi.fn();
  const { motion, pointer } = input({
    onGrab: vi.fn(),
    tapAction: () => select,
  });
  pointer("pointerdown", 1, 100);
  pointer("pointermove", 1, 102);
  pointer("pointerup", 1, 102);
  expect(select).toHaveBeenCalledOnce();

  const original = motion.pose;
  pointer("pointerdown", 1, 100);
  pointer("pointermove", 1, 155);
  pointer("pointerup", 1, 155);
  expect(motion.pose.yaw).not.toBe(original.yaw);
  pointer("pointerdown", 1, 100);
  pointer("pointerdown", 2, 120);
  pointer("pointermove", 2, 180);
  pointer("pointerup", 2, 180);
  pointer("pointerup", 1, 100);
  expect(motion.pose.zoom).toBeGreaterThan(1);
  expect(select).toHaveBeenCalledOnce();
});

test("only a real drag reports its end, and the globe rests once inertia fades", () => {
  const onDragEnd = vi.fn();
  const { motion, pointer } = input({
    onGrab: vi.fn(),
    onDragEnd,
    tapAction: () => undefined,
  });
  pointer("pointerdown", 1, 100);
  pointer("pointermove", 1, 102);
  pointer("pointerup", 1, 102);
  pointer("pointerdown", 1, 100);
  pointer("pointerdown", 2, 120);
  pointer("pointermove", 2, 180);
  pointer("pointerup", 2, 180);
  pointer("pointerup", 1, 100);
  expect(onDragEnd).not.toHaveBeenCalled();

  pointer("pointerdown", 1, 100);
  expect(motion.moving).toBe(true);
  pointer("pointermove", 1, 300);
  const released = pointer("pointerup", 1, 300);
  expect(onDragEnd).toHaveBeenCalledOnce();
  expect(motion.moving).toBe(true);
  motion.advance(released + 3_000, 3);
  expect(motion.moving).toBe(false);
});

test("the seeded globe has roughly 35% land and at least 20 dry-land lights", () => {
  const samples = 8_192;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  let land = 0;
  for (let index = 0; index < samples; index++) {
    const y = (2 * (index + 0.5)) / samples - 1;
    const r = Math.sqrt(1 - y * y);
    const angle = index * goldenAngle;
    if (
      elevation([r * Math.cos(angle), y, r * Math.sin(angle)]) >=
      MENU_PLANET.landThreshold
    )
      land++;
  }
  expect(land / samples).toBeGreaterThanOrEqual(0.3);
  expect(land / samples).toBeLessThanOrEqual(0.4);
  const cities = cityDirections();
  expect(cities.length).toBeGreaterThanOrEqual(20);
  expect(cities.length).toBeLessThanOrEqual(40);
  expect(
    cities.every((city) => elevation(city) > MENU_PLANET.landThreshold),
  ).toBe(true);
});
