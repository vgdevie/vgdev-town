import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, expect, it } from "vitest";
import { attachFogRing } from "./fog-ring";

let engine: NullEngine;
afterEach(() => engine.dispose());

it("adds the fog plugin while a material is constructed", () => {
  engine = new NullEngine();
  const scene = new Scene(engine);
  const fog = attachFogRing(scene, { minX: 0, minZ: 0, maxX: 15, maxZ: 15 });

  const material = new StandardMaterial("late", scene);
  fog.attachMaterial(material);

  expect(material.pluginManager?.getPlugin("fog-ring")).toBeTruthy();
});

it("leaves materials of other scenes alone", () => {
  engine = new NullEngine();
  attachFogRing(new Scene(engine), { minX: 0, minZ: 0, maxX: 15, maxZ: 15 });

  const material = new StandardMaterial("menu", new Scene(engine));

  expect(material.pluginManager?.getPlugin("fog-ring") ?? null).toBeNull();
});
