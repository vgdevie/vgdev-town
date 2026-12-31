/** PropEffects: animated cosmetic effects on LOD0 props (fans, plumes) and night state. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, PROP_EFFECTS as effects } from "@vgdev/shared";
import type { PropEffect } from "../../../../assets/props/catalog.mts";

const mpp = GAME_CONSTANTS.grid.metersPerPixel;

export function propNight(gameTimeSeconds: number): boolean {
  const { gameDaySeconds, hoursPerDay } = GAME_CONSTANTS.traffic;
  const hour = (gameTimeSeconds / gameDaySeconds) * hoursPerDay;
  return hour < effects.dawnHour || hour >= effects.duskHour;
}

interface Plume {
  mesh: Mesh;
  matrices: Float32Array;
  intensity: number;
}

type FanEffect = Extract<PropEffect, { kind: "fans" }>;

interface Rotor {
  mesh: Mesh;
  matrices: Float32Array;
  fans: FanEffect["fans"];
}

/** Cosmetic effects are children of LOD0 props and never part of a far batch. */
export class PropEffects {
  private readonly beacons = new Set<Mesh>();
  private readonly plumes = new Set<Plume>();
  private readonly rotors = new Set<Rotor>();
  private readonly materials = new Map<PropEffect["kind"], StandardMaterial>();
  private rotorTemplate?: Mesh;
  private readonly observer;
  private seconds = 0;
  private night: boolean;

  constructor(
    private readonly scene: Scene,
    private readonly preview?: "day" | "night",
  ) {
    this.night = preview === "night";
    this.observer = preview
      ? undefined
      : scene.onBeforeRenderObservable.add(() => {
          this.seconds += scene.getEngine().getDeltaTime() / 1000;
          const planes = scene.frustumPlanes;
          const visible = (mesh: Mesh) =>
            mesh.isEnabled() && (!planes || mesh.isInFrustum(planes));
          for (const plume of this.plumes) {
            if (visible(plume.mesh)) this.animate(plume, this.seconds);
          }
          for (const rotor of this.rotors) {
            if (visible(rotor.mesh)) this.spin(rotor, this.seconds);
          }
        });
  }

  setNight(night: boolean): void {
    if (this.night === night) return;
    this.night = night;
    for (const beacon of this.beacons) beacon.setEnabled(night);
  }

  attach(parent: AbstractMesh, effect: PropEffect): void {
    if (effect.kind === "fans") {
      this.attachRotor(parent, effect);
      return;
    }
    if (this.preview === "night" && effect.kind !== "beacon") return;
    const name = `${parent.name}-${effect.kind}`;
    const mesh = MeshBuilder.CreateIcoSphere(
      name,
      {
        radius:
          effect.kind === "beacon"
            ? (effects.beaconDiameterPixels * mpp) / 2
            : mpp / 2,
        subdivisions: 1,
        flat: true,
      },
      this.scene,
    );
    mesh.material = this.material(effect.kind);
    mesh.parent = parent;
    mesh.position.y = effect.height * mpp;
    mesh.isPickable = false;
    if (effect.kind === "beacon") {
      mesh.setEnabled(this.night);
      this.beacons.add(mesh);
      mesh.onDisposeObservable.addOnce(() => this.beacons.delete(mesh));
    } else {
      const matrices = new Float32Array(
        effect.intensity * effects.plumePuffsPerIntensity * 16,
      );
      const plume = { mesh, matrices, intensity: effect.intensity };
      mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
      this.animate(plume, this.preview ? effects.previewSeconds : this.seconds);
      this.plumes.add(plume);
      mesh.onDisposeObservable.addOnce(() => this.plumes.delete(plume));
    }
  }

  private attachRotor(parent: AbstractMesh, { fans }: FanEffect): void {
    this.rotorTemplate ??= this.createRotorTemplate();
    const mesh = this.rotorTemplate.clone(`${parent.name}-fans`, parent);
    // Thin-instance vertex bindings belong to the geometry, not the clone.
    mesh.makeGeometryUnique();
    mesh.setEnabled(true);
    mesh.isPickable = false;
    const matrices = new Float32Array(fans.length * 16);
    const rotor = { mesh, matrices, fans };
    mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
    this.spin(rotor, this.preview ? effects.previewSeconds : this.seconds);
    this.rotors.add(rotor);
    mesh.onDisposeObservable.addOnce(() => this.rotors.delete(rotor));
  }

  /** Unit-diameter rotor: hub and blades, scaled per fan. Height is in texture pixels. */
  private createRotorTemplate(): Mesh {
    const parts = Array.from({ length: effects.fanBladeCount }, (_, i) => {
      const angle = (i / effects.fanBladeCount) * Math.PI * 2;
      const blade = MeshBuilder.CreateBox(
        "prop-fan-blade",
        { width: 0.43, height: 0.13, depth: 0.15 },
        this.scene,
      );
      blade.position.set(Math.cos(angle) * 0.215, 0, Math.sin(angle) * 0.215);
      blade.rotation.y = -angle;
      return blade;
    });
    const hub = MeshBuilder.CreateCylinder(
      "prop-fan-hub",
      { diameter: 0.23, height: 0.26, tessellation: 6 },
      this.scene,
    );
    hub.position.y = 0.1;
    const template = Mesh.MergeMeshes([...parts, hub], true, true);
    if (!template) throw new Error("Unable to create the fan rotor model.");
    template.name = "prop-fan-rotor";
    template.material = this.material("fans");
    template.isPickable = false;
    template.setEnabled(false);
    return template;
  }

  private spin({ mesh, matrices, fans }: Rotor, seconds: number): void {
    const turn = seconds * effects.fanRevolutionsPerSecond * Math.PI * 2;
    const matrix = Matrix.Identity();
    fans.forEach(([x, y, z, diameter], i) => {
      Matrix.ScalingToRef(diameter * mpp, mpp, diameter * mpp, matrix);
      // Neighboring fans get different phases so they never look locked together.
      matrix.multiplyToRef(Matrix.RotationY(turn + i * 1.3), matrix);
      matrix.setTranslationFromFloats(x * mpp, y * mpp, z * mpp);
      matrix.copyToArray(matrices, i * 16);
    });
    mesh.thinInstanceBufferUpdated("matrix");
    mesh.thinInstanceRefreshBoundingInfo();
  }

  private animate({ mesh, matrices, intensity }: Plume, seconds: number): void {
    const count = matrices.length / 16;
    const matrix = Matrix.Identity();
    const scale =
      1 + Math.max(0, intensity - 3) * effects.heavyPlumeScalePerIntensity;
    const lifetime = effects.plumeLifetimeSeconds * Math.sqrt(scale);
    for (let i = 0; i < count; i++) {
      const age = (seconds / lifetime + i / count) % 1;
      const endFade = Math.min(1, (1 - age) * 5);
      const size =
        (effects.plumeStartDiameterPixels + age * effects.plumeGrowthPixels) *
        scale *
        endFade;
      Matrix.ScalingToRef(size, size, size, matrix);
      matrix.setTranslationFromFloats(
        (age * effects.plumeDriftPixels + Math.sin(i * 2.4 + age * 3) * age) *
          scale *
          mpp,
        age *
          effects.plumeRisePixels *
          (0.65 + Math.min(intensity, 3) * 0.18) *
          scale *
          mpp,
        Math.cos(i * 2.4 + age * 3) * age * scale * mpp,
      );
      matrix.copyToArray(matrices, i * 16);
    }
    mesh.thinInstanceBufferUpdated("matrix");
    mesh.thinInstanceRefreshBoundingInfo();
  }

  private material(kind: PropEffect["kind"]): StandardMaterial {
    let material = this.materials.get(kind);
    if (!material) {
      material = new StandardMaterial(`prop-effect-${kind}`, this.scene);
      material.specularColor.setAll(0);
      if (kind === "beacon") {
        material.disableLighting = true;
        material.diffuseColor.setAll(0);
        material.emissiveColor = Color3.FromHexString("#ff2532");
      } else if (kind === "fans") {
        material.diffuseColor = Color3.FromHexString("#8ca1b3");
        material.linkEmissiveWithDiffuse = true;
        material.emissiveColor = Color3.White().scale(
          GAME_CONSTANTS.building.lotAmbientFraction,
        );
      } else {
        const color = Color3.FromHexString(
          kind === "smoke" ? "#262f36" : "#e0e3ea",
        );
        material.diffuseColor = color;
        material.emissiveColor = color.scale(0.35);
        material.alpha = kind === "smoke" ? 0.72 : 0.58;
      }
      this.materials.set(kind, material);
    }
    return material;
  }

  dispose(): void {
    if (this.observer)
      this.scene.onBeforeRenderObservable.remove(this.observer);
    this.rotorTemplate?.dispose();
    this.rotorTemplate = undefined;
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }
}
