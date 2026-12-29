/** TripMarkerOverlay: instanced home, work, shop and depot markers over loaded chunks. */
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
import type { Scene } from "@babylonjs/core/scene.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import { setInfoRole } from "./info-white";
import {
  GAME_CONSTANTS,
  type TripMarker,
  type TripMarkerKind,
} from "@vgdev/shared";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";

const markerKinds: readonly TripMarkerKind[] = [
  "home",
  "work",
  "shop",
  "depot",
];
const markerColors: Record<TripMarkerKind, string> = {
  home: "#54a7ff",
  work: "#f2c14e",
  shop: "#ef8354",
  depot: "#9b8cff",
};
const markerGlyphs: Record<TripMarkerKind, string> = {
  home: "H",
  work: "W",
  shop: "$",
  depot: "D",
};

interface MarkerBatch {
  mesh: Mesh;
  texture: DynamicTexture;
  material: StandardMaterial;
}

function createBatch(
  scene: Scene,
  kind: TripMarkerKind,
  size: number,
): MarkerBatch {
  const texture = new DynamicTexture(
    `trip-marker-${kind}-${size}`,
    { width: 64, height: 64 },
    scene,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  texture.hasAlpha = true;
  const context = texture.getContext() as CanvasRenderingContext2D;
  context.clearRect(0, 0, 64, 64);
  context.fillStyle = "#202633";
  context.beginPath();
  context.roundRect(2, 2, 60, 60, 12);
  context.fill();
  context.fillStyle = markerColors[kind];
  context.font = "bold 38px ui-monospace, monospace";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(markerGlyphs[kind], 25, 30);
  context.font = "bold 22px ui-monospace, monospace";
  context.fillStyle = "#ffffff";
  context.fillText(String(size), 49, 49);
  texture.update();

  const material = new StandardMaterial(
    `trip-marker-material-${kind}-${size}`,
    scene,
  );
  material.diffuseTexture = texture;
  material.emissiveColor = Color3.White();
  material.specularColor = Color3.Black();
  material.disableLighting = true;
  material.backFaceCulling = false;
  setInfoRole(material, "overlay");
  const mesh = MeshBuilder.CreatePlane(
    `trip-marker-${kind}-${size}`,
    { size: GAME_CONSTANTS.debug.tripMarkerIconSizeMeters },
    scene,
  );
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.setEnabled(false);
  return { mesh, texture, material };
}

export class TripMarkerOverlay {
  private readonly batches = new Map<string, MarkerBatch>();
  private markers: readonly TripMarker[] = [];
  private visible = true;
  private originX = 0;
  private originZ = 0;
  private readonly rotation = Quaternion.Identity();
  private readonly cameraRotation = Quaternion.Identity();
  private readonly beforeRender: Observer<Scene>;

  constructor(
    private readonly scene: Scene,
    private readonly meshes: Pick<ChunkMeshSet, "tileOutline">,
  ) {
    for (const kind of markerKinds) {
      for (
        let size = GAME_CONSTANTS.worldFormat.minTripMarkerSize;
        size <= GAME_CONSTANTS.worldFormat.maxTripMarkerSize;
        size++
      ) {
        this.batches.set(`${kind}:${size}`, createBatch(scene, kind, size));
      }
    }
    this.beforeRender = scene.onBeforeRenderObservable.add(() => {
      const camera = scene.activeCamera;
      if (!camera) return;
      camera.getWorldMatrix().decompose(undefined, this.cameraRotation);
      if (this.rotation.equals(this.cameraRotation)) return;
      this.rotation.copyFrom(this.cameraRotation);
      this.refresh();
    });
  }

  setMarkers(markers: readonly TripMarker[]): void {
    this.markers = markers;
    this.refresh();
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.refresh();
  }

  setOrigin(originX: number, originZ: number): void {
    this.originX = originX;
    this.originZ = originZ;
    this.refresh();
  }

  refreshChunk(cx: number, cz: number): void {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    if (
      this.markers.some(
        ({ x, z }) =>
          Math.floor(x / side) === cx && Math.floor(z / side) === cz,
      )
    ) {
      this.refresh();
    }
  }

  private refresh(): void {
    const instances = new Map<string, number[]>();
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    for (const marker of this.visible ? this.markers : []) {
      const outline = this.meshes.tileOutline(marker.x, marker.z);
      if (!outline) continue;
      const key = `${marker.kind}:${marker.size}`;
      const transforms = instances.get(key) ?? [];
      const y =
        Math.max(...outline.map((point) => point.y)) +
        GAME_CONSTANTS.debug.tripMarkerTerrainOffsetMeters +
        GAME_CONSTANTS.debug.tripMarkerIconSizeMeters / 2;
      const matrix = Matrix.Compose(
        Vector3.One(),
        this.rotation,
        new Vector3(
          (marker.x + 0.5) * meters - this.originX,
          y,
          (marker.z + 0.5) * meters - this.originZ,
        ),
      ).asArray();
      transforms.push(...matrix);
      instances.set(key, transforms);
    }

    for (const [key, batch] of this.batches) {
      const transforms = instances.get(key);
      if (!transforms?.length) {
        batch.mesh.setEnabled(false);
        continue;
      }
      batch.mesh.thinInstanceSetBuffer(
        "matrix",
        new Float32Array(transforms),
        16,
        true,
      );
      batch.mesh.setEnabled(true);
    }
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.beforeRender);
    for (const { mesh, material, texture } of this.batches.values()) {
      mesh.dispose();
      material.dispose();
      texture.dispose();
    }
    this.batches.clear();
  }
}
