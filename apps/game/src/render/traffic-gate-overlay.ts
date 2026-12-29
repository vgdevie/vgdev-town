/** TrafficGateOverlay: camera-facing debug markers for traffic gates. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import {
  Matrix,
  Quaternion,
  Vector3,
} from "@babylonjs/core/Maths/math.vector.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import { setInfoRole } from "./info-white";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, type TrafficDebugGate } from "@vgdev/shared";

export class TrafficGateOverlay {
  private readonly mesh: Mesh;
  private readonly texture: DynamicTexture;
  private readonly material: StandardMaterial;
  private readonly rotation = Quaternion.Identity();
  private readonly cameraRotation = Quaternion.Identity();
  private readonly beforeRender: Observer<Scene>;
  private gates: readonly TrafficDebugGate[] = [];
  private originX = 0;
  private originZ = 0;
  private visible = false;

  constructor(private readonly scene: Scene) {
    this.texture = new DynamicTexture(
      "traffic-gate-overlay-texture",
      { width: 64, height: 64 },
      scene,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    this.texture.hasAlpha = true;
    const context = this.texture.getContext() as CanvasRenderingContext2D;
    context.clearRect(0, 0, 64, 64);
    context.fillStyle = "#173c47";
    context.beginPath();
    context.roundRect(2, 2, 60, 60, 12);
    context.fill();
    context.strokeStyle = "#68d7e8";
    context.lineWidth = 4;
    context.stroke();
    context.fillStyle = "#ffffff";
    context.font = "bold 36px ui-monospace, monospace";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("G", 32, 32);
    this.texture.update();

    this.material = new StandardMaterial(
      "traffic-gate-overlay-material",
      scene,
    );
    this.material.diffuseTexture = this.texture;
    this.material.emissiveColor = Color3.White();
    this.material.specularColor = Color3.Black();
    this.material.disableLighting = true;
    this.material.backFaceCulling = false;
    setInfoRole(this.material, "overlay");
    this.mesh = MeshBuilder.CreatePlane(
      "traffic-gate-overlay",
      { size: GAME_CONSTANTS.debug.tripMarkerIconSizeMeters },
      scene,
    );
    this.mesh.material = this.material;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.setEnabled(false);
    this.beforeRender = scene.onBeforeRenderObservable.add(() => {
      const camera = scene.activeCamera;
      if (!camera) return;
      camera.getWorldMatrix().decompose(undefined, this.cameraRotation);
      if (this.rotation.equals(this.cameraRotation)) return;
      this.rotation.copyFrom(this.cameraRotation);
      this.refresh();
    });
  }

  setGates(gates: readonly TrafficDebugGate[]): void {
    this.gates = gates;
    this.refresh();
  }

  setOrigin(originX: number, originZ: number): void {
    this.originX = originX;
    this.originZ = originZ;
    this.refresh();
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.refresh();
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.beforeRender);
    this.mesh.dispose();
    this.material.dispose();
    this.texture.dispose();
  }

  private refresh(): void {
    if (!this.visible || this.gates.length === 0) {
      this.mesh.setEnabled(false);
      return;
    }
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    const icon = GAME_CONSTANTS.debug.tripMarkerIconSizeMeters;
    const elevation =
      GAME_CONSTANTS.debug.roadCatalogPreviewLaneHeightMeters +
      GAME_CONSTANTS.debug.tripMarkerTerrainOffsetMeters +
      icon / 2;
    const transforms = this.gates.map((gate) =>
      Matrix.Compose(
        Vector3.One(),
        this.rotation,
        new Vector3(
          (gate.x + 0.5) * tile - this.originX,
          gate.baseHeight * GAME_CONSTANTS.terrain.heightStepMeters + elevation,
          (gate.z + 0.5) * tile - this.originZ,
        ),
      ),
    );
    this.mesh.thinInstanceSetBuffer(
      "matrix",
      new Float32Array(transforms.flatMap((matrix) => [...matrix.asArray()])),
      16,
      true,
    );
    this.mesh.setEnabled(true);
  }
}
