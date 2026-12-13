import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import type {
  PropDefinition,
  PropPart,
} from "../../../../assets/props/catalog.mts";
import { neutralFoliageUvs, treeFoliageUvs } from "./tree-foliage";

const mpp = GAME_CONSTANTS.grid.metersPerPixel;

function buildPart(name: string, part: PropPart, scene: Scene): Mesh {
  switch (part.shape) {
    case "box":
    case "facet": {
      const [width, height, depth] = part.size;
      const mesh =
        part.shape === "box"
          ? MeshBuilder.CreateBox(name, { width, height, depth }, scene)
          : MeshBuilder.CreatePolyhedron(
              name,
              { type: part.coarse ? 1 : 3, flat: true },
              scene,
            );
      if (part.shape === "facet") {
        const bounds = mesh.getBoundingInfo().boundingBox.extendSize;
        mesh.scaling.set(
          width / (2 * bounds.x),
          height / (2 * bounds.y),
          depth / (2 * bounds.z),
        );
      }
      mesh.scaling.scaleInPlace(mpp);
      mesh.position.copyFromFloats(...part.center).scaleInPlace(mpp);
      return mesh;
    }
    case "prism": {
      const mesh = MeshBuilder.CreateCylinder(
        name,
        {
          diameterBottom: part.lower * mpp,
          diameterTop: part.upper * mpp,
          height: part.height * mpp,
          tessellation: part.sides,
        },
        scene,
      );
      const [x, y, z] = part.base;
      mesh.position.set(x * mpp, (y + part.height / 2) * mpp, z * mpp);
      return mesh.convertToFlatShadedMesh();
    }
    case "beam": {
      const start = Vector3.FromArray(part.from);
      const end = Vector3.FromArray(part.to);
      const axis = end.subtract(start);
      const mesh = MeshBuilder.CreateBox(
        name,
        {
          width: part.width * mpp,
          height: axis.length() * mpp,
          depth: part.depth * mpp,
        },
        scene,
      );
      mesh.position.copyFrom(start.addInPlace(end).scaleInPlace(mpp / 2));
      mesh.rotationQuaternion = Quaternion.Identity();
      Quaternion.FromUnitVectorsToRef(
        Vector3.UpReadOnly,
        axis.normalize(),
        mesh.rotationQuaternion,
      );
      return mesh;
    }
  }
}

/** Builds one disabled, vertex-colored template per requested prop and LOD. */
export function createPropModel(
  scene: Scene,
  prop: PropDefinition,
  lod: 0 | 1,
): Mesh {
  const name = `${prop.id}-lod${lod}`;
  const parts = prop.lods[lod].map((part, index) => {
    const mesh = buildPart(`${name}-${index}`, part, scene);
    const { r, g, b } = Color3.FromHexString(part.color);
    const color = [r, g, b, 1];
    const colors = new Float32Array(mesh.getTotalVertices() * color.length);
    for (let offset = 0; offset < colors.length; offset += color.length) {
      colors.set(color, offset);
    }
    mesh.setVerticesData(VertexBuffer.ColorKind, colors);
    if (lod === 0 && prop.category === "tree") {
      let uvs;
      if (part.foliage) {
        const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
        const normals = mesh.getVerticesData(VertexBuffer.NormalKind);
        if (!positions || !normals)
          throw new Error(`Missing crown geometry: ${mesh.name}`);
        uvs = treeFoliageUvs(positions, normals, 0, mesh.scaling);
      } else {
        uvs = neutralFoliageUvs(mesh.getTotalVertices());
      }
      mesh.setVerticesData(VertexBuffer.UVKind, uvs);
    }
    return mesh;
  });
  const mesh = Mesh.MergeMeshes(parts, true, true);
  if (!mesh)
    throw new Error(`Unable to create prop model: ${prop.id} LOD${lod}`);
  mesh.name = name;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return mesh;
}
