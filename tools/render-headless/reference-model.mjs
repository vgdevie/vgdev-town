import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

const maxBytes = GAME_CONSTANTS.building.bundleVisualArchiveMaxBytes;
const maxTriangles = GAME_CONSTANTS.building.referencePreviewMaxTriangles;
const supportedExtensions = new Set([
  "KHR_materials_unlit",
  "KHR_texture_transform",
]);

export async function readReferenceModel(file, sha256) {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size < 20 || size > maxBytes)
      throw new Error(`Reference GLB must fit within ${maxBytes} bytes.`);
    const bytes = Buffer.alloc(size);
    if ((await handle.read(bytes, 0, size, 0)).bytesRead !== size)
      throw new Error("Reference GLB changed while being read.");
    if (sha256 && createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new Error(
        "Reference GLB SHA-256 differs from the bundle manifest.",
      );
    const end = 20 + bytes.readUInt32LE(12);
    if (
      bytes.toString("ascii", 0, 4) !== "glTF" ||
      bytes.readUInt32LE(4) !== 2 ||
      bytes.readUInt32LE(8) !== size ||
      bytes.toString("ascii", 16, 20) !== "JSON" ||
      end > size
    )
      throw new Error("Invalid GLB 2.0 header.");
    const model = JSON.parse(bytes.toString("utf8", 20, end));
    if (
      [...(model.buffers ?? []), ...(model.images ?? [])].some(
        (item) => "uri" in item,
      )
    )
      throw new Error("Reference GLB must embed all buffers and images.");
    if (
      [
        ...(model.extensionsUsed ?? []),
        ...(model.extensionsRequired ?? []),
      ].some((name) => !supportedExtensions.has(name))
    )
      throw new Error("Reference GLB uses an unsupported extension.");
    const meshTriangles = (model.meshes ?? []).map(({ primitives }) =>
      primitives.reduce((total, primitive) => {
        const mode = primitive.mode ?? 4;
        const count =
          model.accessors?.[primitive.indices ?? primitive.attributes?.POSITION]
            ?.count;
        if (
          !Number.isSafeInteger(count) ||
          count < 0 ||
          ![4, 5, 6].includes(mode)
        )
          throw new Error(
            "Reference GLB must contain triangle primitives with valid counts.",
          );
        return (
          total + (mode === 4 ? Math.ceil(count / 3) : Math.max(0, count - 2))
        );
      }, 0),
    );
    const nodes = [...(model.scenes?.[model.scene ?? 0]?.nodes ?? [])];
    const visited = new Set();
    let triangles = 0;
    while (nodes.length) {
      const index = nodes.pop();
      const node = model.nodes?.[index];
      if (!node || visited.has(index))
        throw new Error("Invalid reference GLB scene tree.");
      visited.add(index);
      if (node.mesh !== undefined) {
        if (!Number.isInteger(meshTriangles[node.mesh]))
          throw new Error("Invalid reference GLB mesh index.");
        triangles += meshTriangles[node.mesh];
        if (triangles > maxTriangles)
          throw new Error(`Reference GLB exceeds ${maxTriangles} triangles.`);
      }
      for (const child of node.children ?? []) nodes.push(child);
    }
    if (!triangles) throw new Error("Reference GLB contains no triangles.");
    return bytes;
  } finally {
    await handle.close();
  }
}
