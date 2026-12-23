// @vitest-environment happy-dom
import { MENU_PLANET } from "@vgdev/shared";
import { expect, test, vi } from "vitest";
import { planetMotion } from "./gestures";
import { cityDirections, elevation } from "./terrain";

function input() {
  const canvas = document.createElement("canvas");
  Object.defineProperties(canvas, {
    clientWidth: { value: 600 },
    clientHeight: { value: 400 },
  });
  canvas.setPointerCapture = vi.fn();
  const motion = planetMotion();
  motion.listen(canvas, new AbortController().signal);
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

  motion.advance(released + 2_100, 2);
  const settled = motion.pose;
  motion.advance(released + MENU_PLANET.orbitIdleMs, 1);
  expect(motion.pose.yaw).toBeCloseTo(settled.yaw, 5);
  motion.advance(released + MENU_PLANET.orbitIdleMs + 1_000, 1);
  expect(motion.pose.yaw).toBeGreaterThan(settled.yaw);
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

  pointer("pointerdown", 1, 100);
  pointer("pointermove", 1, 150, 10);
  const dragged = motion.pose;
  const released = pointer("pointercancel", 1, 150, 10);
  motion.advance(released + 1_000, 1);
  expect(motion.pose).toEqual(dragged);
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
