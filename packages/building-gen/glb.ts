import type { BuildingGeometry } from "./building.ts";

const JSON_CHUNK_TYPE = 0x4e4f534a;
const BIN_CHUNK_TYPE = 0x004e4942;

interface GlbParts {
  readonly json: Record<string, unknown>;
  readonly binary: Uint8Array;
}

export interface LodTextureSizes {
  readonly [lod: string]: Readonly<Record<string, readonly [number, number]>>;
}

export interface GlbLodMetrics {
  readonly node: "LOD0" | "LOD1" | "LOD2";
  readonly tris: number;
  readonly meshes: number;
  readonly materials: number;
  readonly textures: Readonly<Record<string, readonly [number, number]>>;
}

interface GlbDocument {
  readonly scene: number;
  readonly scenes: readonly { readonly nodes: readonly number[] }[];
  readonly nodes: readonly {
    readonly name?: string;
    readonly children?: readonly number[];
    readonly mesh?: number;
    readonly extensions?: {
      readonly MSFT_lod?: { readonly ids: readonly number[] };
    };
  }[];
  readonly meshes: readonly {
    readonly primitives: readonly {
      readonly indices?: number;
      readonly attributes: { readonly POSITION: number };
      readonly material?: number;
    }[];
  }[];
  readonly accessors: readonly { readonly count: number }[];
}

function materialGroup(lod: string, mesh: string): string {
  if (lod === "LOD0") {
    if (/_walls$|_plinth$/.test(mesh)) return "LOD0-facade";
    if (/_details$/.test(mesh)) return "LOD0-details";
    return "LOD0-surfaces";
  }
  if (lod === "LOD1" && mesh === "LOD1-facade") return "LOD1-facade";
  if (lod === "LOD1" && mesh === "LOD1-surfaces") return "LOD1-surfaces";
  if (lod === "LOD2" && mesh === "LOD2-box") return "LOD2-box";
  throw new Error(`Mesh "${mesh}" has no material group in ${lod}`);
}

function align4(value: number): number {
  return (value + 3) & ~3;
}

function float32Bytes(values: Float32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index += 1) {
    view.setFloat32(index * 4, values[index], true);
  }
  return bytes;
}

function uint32Bytes(values: Uint32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index += 1) {
    view.setUint32(index * 4, values[index], true);
  }
  return bytes;
}

function encodeMeshData(geometry: BuildingGeometry): GlbParts {
  const { lods } = geometry;
  const bufferViews: Record<string, number>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [];
  const chunks: Uint8Array[] = [];
  const lodNodeIndices: number[] = [];
  const materials: Record<string, unknown>[] = [];
  const materialIndices = new Map<string, number>();
  const images: Record<string, string>[] = [];
  const textures: Record<string, number>[] = [];
  const imageIndices = new Map<string, number>();
  const textureIndices = new Map<string, number>();
  const samplers = [
    { magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 },
  ];
  let byteOffset = 0;

  const append = (data: Uint8Array, target: number): number => {
    const alignedOffset = align4(byteOffset);
    if (alignedOffset > byteOffset) {
      chunks.push(new Uint8Array(alignedOffset - byteOffset));
      byteOffset = alignedOffset;
    }
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: data.byteLength,
      target,
    });
    chunks.push(data);
    byteOffset += data.byteLength;
    return viewIndex;
  };

  const textureIndex = (uri: string): number => {
    const existing = textureIndices.get(uri);
    if (existing !== undefined) return existing;
    let image = imageIndices.get(uri);
    if (image === undefined) {
      image = images.length;
      imageIndices.set(uri, image);
      images.push({ uri });
    }
    const index = textures.length;
    textureIndices.set(uri, index);
    textures.push({ sampler: 0, source: image });
    return index;
  };
  const materialIndex = (name: string): number => {
    const existing = materialIndices.get(name);
    if (existing !== undefined) return existing;
    const index = materials.length;
    const textureUri =
      name === "LOD0-facade"
        ? "albedo.png"
        : name === "LOD1-facade"
          ? "lod1_facade.png"
          : undefined;
    materials.push({
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0,
        roughnessFactor: 1,
        ...(textureUri
          ? { baseColorTexture: { index: textureIndex(textureUri) } }
          : {}),
      },
      ...(name === "LOD0-facade"
        ? {
            alphaMode: "MASK",
            emissiveFactor: [1, 1, 1],
            emissiveTexture: {
              index: textureIndex("emissive.png"),
            },
          }
        : {}),
    });
    materialIndices.set(name, index);
    return index;
  };

  for (const lod of lods) {
    const childNodes: number[] = [];
    const lodNodeIndex = nodes.length;
    lodNodeIndices.push(lodNodeIndex);
    nodes.push({ name: lod.name, children: childNodes });
    for (const mesh of lod.meshes) {
      const positionView = append(float32Bytes(mesh.positions), 34962);
      const normalView = append(float32Bytes(mesh.normals), 34962);
      const uvView = mesh.uvs
        ? append(float32Bytes(mesh.uvs), 34962)
        : undefined;
      const colorView = mesh.colors
        ? append(float32Bytes(mesh.colors), 34962)
        : undefined;
      const indexView = append(uint32Bytes(mesh.indices), 34963);
      const positions = Array.from(mesh.positions);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let index = 0; index < positions.length; index += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis], positions[index + axis]);
          max[axis] = Math.max(max[axis], positions[index + axis]);
        }
      }
      const positionAccessor = accessors.length;
      accessors.push({
        bufferView: positionView,
        componentType: 5126,
        count: mesh.positions.length / 3,
        type: "VEC3",
        min,
        max,
      });
      const normalAccessor = accessors.length;
      accessors.push({
        bufferView: normalView,
        componentType: 5126,
        count: mesh.normals.length / 3,
        type: "VEC3",
      });
      const uvAccessor = uvView === undefined ? undefined : accessors.length;
      if (uvView !== undefined) {
        accessors.push({
          bufferView: uvView,
          componentType: 5126,
          count: mesh.positions.length / 3,
          type: "VEC2",
        });
      }
      const colorAccessor = colorView === undefined ? undefined : accessors.length;
      if (colorView !== undefined) {
        if (mesh.colors?.length !== (mesh.positions.length / 3) * 4) {
          throw new Error(`Mesh "${mesh.name}" has invalid vertex colors`);
        }
        accessors.push({
          bufferView: colorView,
          componentType: 5126,
          count: mesh.positions.length / 3,
          type: "VEC4",
        });
      }
      const indexAccessor = accessors.length;
      accessors.push({
        bufferView: indexView,
        componentType: 5125,
        count: mesh.indices.length,
        type: "SCALAR",
      });
      const meshIndex = meshes.length;
      meshes.push({
        name: mesh.name,
        primitives: [
          {
            attributes: {
              POSITION: positionAccessor,
              NORMAL: normalAccessor,
              ...(uvAccessor === undefined ? {} : { TEXCOORD_0: uvAccessor }),
              ...(colorAccessor === undefined ? {} : { COLOR_0: colorAccessor }),
            },
            indices: indexAccessor,
            material: materialIndex(materialGroup(lod.name, mesh.name)),
            mode: 4,
          },
        ],
      });
      childNodes.push(nodes.length);
      nodes.push({ name: mesh.name, mesh: meshIndex });
    }
  }

  const binary = new Uint8Array(byteOffset);
  let writeOffset = 0;
  for (const chunk of chunks) {
    binary.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }
  const json = {
    asset: { version: "2.0", generator: "@vgdev/building-gen" },
    scene: 0,
    scenes: [{ nodes: lodNodeIndices.slice(0, 1) }],
    nodes,
    meshes,
    materials,
    ...(images.length ? { images, samplers, textures } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binary.byteLength }],
    extensionsUsed: ["MSFT_lod"],
  };
  const lod0 = nodes[lodNodeIndices[0]];
  lod0.extensions = {
    MSFT_lod: { ids: lodNodeIndices.slice(1).reverse() },
  };
  lod0.extras = {
    size_px: geometry.size_px,
    sockets: geometry.sockets,
  };
  return { json, binary };
}

export function encodeGlb(geometry: BuildingGeometry): Uint8Array {
  const { json, binary } = encodeMeshData(geometry);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = align4(jsonBytes.byteLength);
  const binaryLength = align4(binary.byteLength);
  const totalLength = 12 + 8 + jsonLength + 8 + binaryLength;
  const glb = new Uint8Array(totalLength);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, JSON_CHUNK_TYPE, true);
  glb.fill(0x20, 20, 20 + jsonLength);
  glb.set(jsonBytes, 20);
  const binaryHeader = 20 + jsonLength;
  view.setUint32(binaryHeader, binaryLength, true);
  view.setUint32(binaryHeader + 4, BIN_CHUNK_TYPE, true);
  glb.set(binary, binaryHeader + 8);
  return glb;
}

export function glbMeshSummary(buffer: Uint8Array): {
  nodeNames: string[];
  meshNames: string[];
  lodNodeIndices: number[];
} {
  if (buffer.byteLength < 20) throw new Error("GLB is shorter than its header");
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
    throw new Error("Invalid GLB header");
  }
  const jsonLength = view.getUint32(12, true);
  if (
    view.getUint32(16, true) !== JSON_CHUNK_TYPE ||
    20 + jsonLength > buffer.byteLength
  ) {
    throw new Error("Invalid GLB JSON chunk");
  }
  const json = JSON.parse(
    new TextDecoder().decode(buffer.subarray(20, 20 + jsonLength)),
  );
  return {
    nodeNames: json.nodes.map((node: { name: string }) => node.name),
    meshNames: json.meshes.map((mesh: { name: string }) => mesh.name),
    lodNodeIndices:
      json.nodes[json.scenes[json.scene].nodes[0]].extensions.MSFT_lod.ids,
  };
}

export function glbLodMetrics(
  buffer: Uint8Array,
  textureSizes: LodTextureSizes = {},
): GlbLodMetrics[] {
  if (buffer.byteLength < 20) throw new Error("GLB is shorter than its header");
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  if (
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2
  ) {
    throw new Error("Invalid GLB header");
  }
  const jsonLength = view.getUint32(12, true);
  if (
    view.getUint32(16, true) !== JSON_CHUNK_TYPE ||
    20 + jsonLength > buffer.byteLength
  ) {
    throw new Error("Invalid GLB JSON chunk");
  }
  const json = JSON.parse(
    new TextDecoder().decode(buffer.subarray(20, 20 + jsonLength)),
  ) as GlbDocument;
  return (["LOD0", "LOD1", "LOD2"] as const).map((name) => {
    const root = json.nodes.find((node) => node.name === name);
    if (!root) throw new Error(`GLB is missing ${name}`);
    const meshIndices = (root.children ?? [])
      .map((index) => json.nodes[index]?.mesh)
      .filter((index): index is number => index !== undefined);
    let tris = 0;
    const materialIndices = new Set<number>();
    for (const meshIndex of meshIndices) {
      const mesh = json.meshes[meshIndex];
      if (!mesh) throw new Error(`${name} references a missing mesh`);
      for (const primitive of mesh.primitives) {
        const indexCount =
          primitive.indices === undefined
            ? json.accessors[primitive.attributes.POSITION]?.count
            : json.accessors[primitive.indices]?.count;
        if (indexCount === undefined || indexCount % 3 !== 0) {
          throw new Error(`${name} contains a non-triangle primitive`);
        }
        tris += indexCount / 3;
        if (primitive.material !== undefined) {
          materialIndices.add(primitive.material);
        }
      }
    }
    return {
      node: name,
      tris,
      meshes: meshIndices.length,
      materials: materialIndices.size,
      textures: textureSizes[name] ?? {},
    };
  });
}
