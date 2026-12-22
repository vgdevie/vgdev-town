import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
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

/** Cosmetic effects are children of LOD0 props and never part of a far batch. */
export class PropEffects {
  private readonly beacons = new Set<Mesh>();
  private readonly plumes = new Set<Plume>();
  private readonly materials = new Map<PropEffect["kind"], StandardMaterial>();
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
          for (const plume of this.plumes) {
            if (
              plume.mesh.isEnabled() &&
              (!planes || plume.mesh.isInFrustum(planes))
            ) {
              this.animate(plume, this.seconds);
            }
          }
        });
  }

  setNight(night: boolean): void {
    if (this.night === night) return;
    this.night = night;
    for (const beacon of this.beacons) beacon.setEnabled(night);
  }

  attach(parent: Mesh, effect: PropEffect): void {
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

  private animate({ mesh, matrices, intensity }: Plume, seconds: number): void {
    const count = matrices.length / 16;
    const matrix = Matrix.Identity();
    for (let i = 0; i < count; i++) {
      const age = (seconds / effects.plumeLifetimeSeconds + i / count) % 1;
      const endFade = Math.min(1, (1 - age) * 5);
      const size =
        (effects.plumeStartDiameterPixels + age * effects.plumeGrowthPixels) *
        endFade;
      Matrix.ScalingToRef(size, size, size, matrix);
      matrix.setTranslationFromFloats(
        (age * effects.plumeDriftPixels + Math.sin(i * 2.4 + age * 3) * age) *
          mpp,
        age * effects.plumeRisePixels * (0.65 + intensity * 0.18) * mpp,
        Math.cos(i * 2.4 + age * 3) * age * mpp,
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
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }
}
