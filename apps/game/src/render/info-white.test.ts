import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { expect, it } from "vitest";
import {
  createInfoWhite,
  infoWhiteMix,
  prewarmForInfoWhite,
  setInfoRole,
} from "./info-white";

const half = GAME_CONSTANTS.infoLayers.transitionMs / 2;

function setup(reducedMotion = false) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.2, 0.3, 0.4, 1);
  const earlier = new StandardMaterial("earlier", scene);
  const infoWhite = createInfoWhite(scene, () => reducedMotion);
  const later = new StandardMaterial("later", scene);
  const dispose = () => {
    scene.dispose();
    engine.dispose();
  };
  return { engine, scene, earlier, later, infoWhite, dispose };
}

const hasPlugin = (material: StandardMaterial) =>
  Boolean(material.pluginManager?.getPlugin("info-white"));

it("adds the plugin to the materials of its scene only", () => {
  const { engine, earlier, later, dispose } = setup();
  // A new world is a new scene: it starts colored, with no leftovers.
  const otherScene = new Scene(engine);
  const other = new StandardMaterial("other", otherScene);
  try {
    expect(hasPlugin(earlier)).toBe(true);
    expect(hasPlugin(later)).toBe(true);
    expect(hasPlugin(other)).toBe(false);
    expect(infoWhiteMix(otherScene)).toBe(0);
  } finally {
    otherScene.dispose();
    dispose();
  }
});

it("moves the colors over the transition and restores the background", () => {
  const { scene, infoWhite, dispose } = setup();
  const changes: boolean[] = [];
  infoWhite.onChange((enabled) => changes.push(enabled));
  const colored = scene.clearColor.asArray();
  try {
    infoWhite.setEnabled(true, 1000);
    expect(infoWhite.mix).toBe(0);
    infoWhite.update(1000 + half);
    expect(infoWhite.mix).toBeCloseTo(0.5);
    expect(scene.clearColor.asArray()).not.toEqual(colored);
    infoWhite.update(1000 + 3 * half);
    expect(infoWhiteMix(scene)).toBe(1);
    infoWhite.setEnabled(false, 5000);
    infoWhite.update(5000 + half);
    expect(infoWhite.mix).toBeCloseTo(0.5);
    infoWhite.update(5000 + 3 * half);
    expect(infoWhite.mix).toBe(0);
    expect(scene.clearColor.asArray()).toEqual(colored);
    expect(changes).toEqual([true, false]);
  } finally {
    dispose();
  }
});

it("prepares a material before compiling its shader ahead", () => {
  const { later, infoWhite, dispose } = setup();
  const calls: string[] = [];
  later.forceCompilationAsync = async () => {
    calls.push("compile");
  };
  infoWhite.setPrewarmSetup(() => calls.push("setup"));
  try {
    prewarmForInfoWhite(later, undefined as never);
    prewarmForInfoWhite(later, undefined as never);
    expect(calls).toEqual(["setup", "compile"]);
  } finally {
    dispose();
  }
});

it("switches at once with reduced motion and binds the material role", () => {
  const { later, infoWhite, dispose } = setup(true);
  const bound: number[][] = [];
  const buffer = {
    updateFloat4: (_: string, ...values: number[]) => bound.push(values),
    updateColor3: () => {},
  };
  const bind = () => {
    const plugin = later.pluginManager!.getPlugin("info-white")!;
    plugin.bindForSubMesh(buffer as never, undefined as never, undefined as never, undefined as never);
    return bound.at(-1)!.slice(0, 2);
  };
  try {
    infoWhite.setEnabled(true);
    expect(infoWhite.mix).toBe(1);
    expect(bind()).toEqual([1, 0]);
    setInfoRole(later, "road");
    expect(bind()).toEqual([1, 1]);
    // Information drawn over the world keeps its colors.
    setInfoRole(later, "overlay");
    expect(bind()[0]).toBe(0);
  } finally {
    dispose();
  }
});
