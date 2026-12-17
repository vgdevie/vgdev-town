import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { BlobReader, ZipReader } from "@zip.js/zip.js/index-native.js";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

const { bundleMaxEntries, bundleMaxBytes, bundleMaxCompressionRatio } =
  GAME_CONSTANTS.building;
export const bundleFiles = ["shape.obj", "iso.png", "notes.json", "visual.glb"];
const blend = "building_ref.blend";
const archiveName = /\.(zip|zipx|7z|rar|tar|gz|bz2|xz|tgz|tbz2|txz|zst|jar)$/i;
const archiveSignatures = [
  "504b0304",
  "504b0506",
  "504b0708",
  "377abcaf271c",
  "526172211a07",
  "1f8b08",
  "425a68",
  "fd377a585a00",
  "28b52ffd",
];
const unsafePart = /[\\:<>|?*"\p{Cc}]|[. ]$/u;
const deviceName = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

export class InvalidBundleError extends Error {
  code = "INVALID_BUNDLE";
}

function entryName(entry) {
  const path = entry.filename;
  const parts = (entry.directory ? path.replace(/\/$/, "") : path).split("/");
  const type = (entry.externalFileAttributes >>> 16) & 0o170000;
  if (
    parts.some(
      (part) => !part || unsafePart.test(part) || deviceName.test(part),
    ) ||
    entry.symlink ||
    entry.externalFileAttributes & 0x400 ||
    (type !== 0 && type !== (entry.directory ? 0o040000 : 0o100000)) ||
    entry.encrypted
  ) {
    throw new InvalidBundleError(`Unsafe ZIP entry: ${JSON.stringify(path)}.`);
  }
  return parts;
}

async function readEntry(entry, retain, inspectSignature) {
  const bytes = retain ? Buffer.alloc(entry.uncompressedSize) : undefined;
  const hash = createHash("sha256");
  const header = Buffer.alloc(6);
  let size = 0;
  await entry.getData(
    new WritableStream({
      write(chunk) {
        if (size + chunk.length > entry.uncompressedSize) {
          throw new InvalidBundleError(
            `ZIP entry exceeds its declared size: ${entry.filename}.`,
          );
        }
        if (inspectSignature && size < header.length) {
          header.set(chunk.subarray(0, header.length - size), size);
        }
        bytes?.set(chunk, size);
        hash.update(chunk);
        size += chunk.length;
      },
    }),
  );
  if (size !== entry.uncompressedSize) {
    throw new InvalidBundleError(`Wrong ZIP entry size: ${entry.filename}.`);
  }
  if (
    inspectSignature &&
    archiveSignatures.some((signature) =>
      header.toString("hex").startsWith(signature),
    )
  ) {
    throw new InvalidBundleError(`Nested archive: ${entry.filename}.`);
  }
  return { bytes, sha256: hash.digest("hex"), size };
}

export async function readReferenceBundle(path) {
  let reader;
  try {
    const blob = await openAsBlob(path);
    // Leave room for ZIP headers without allowing an unbounded directory read.
    if (blob.size > 2 * bundleMaxBytes)
      throw new InvalidBundleError("ZIP container exceeds the input budget.");
    reader = new ZipReader(new BlobReader(blob), {
      useWebWorkers: false,
      useCompressionStream: false,
      strictness: "strict",
      checkOverlappingEntry: true,
      checkCrc32: true,
    });
    const entries = [];
    const names = new Set();
    let wrapper;
    let directory;
    let size = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      const parts = entryName(entry).map((part) => part.toLowerCase());
      const key = parts.join("/");
      if (names.has(key)) {
        throw new InvalidBundleError(`Duplicate ZIP entry: ${entry.filename}.`);
      }
      names.add(key);
      if (entry.directory) {
        if (directory || parts.length !== 1 || entry.uncompressedSize !== 0) {
          throw new InvalidBundleError(
            `Unexpected ZIP directory: ${entry.filename}.`,
          );
        }
        directory = parts[0];
        continue;
      }
      const parent = parts.length === 2 ? parts[0] : "";
      wrapper ??= parent;
      const file = parts.at(-1);
      if (parts.length > 2 || parent !== wrapper || archiveName.test(file)) {
        throw new InvalidBundleError(
          `Unexpected ZIP path or nested archive: ${entry.filename}.`,
        );
      }
      if (entries.length >= bundleMaxEntries)
        throw new InvalidBundleError(
          `ZIP file count exceeds ${bundleMaxEntries}.`,
        );
      size += entry.uncompressedSize;
      if (!Number.isSafeInteger(size) || size > bundleMaxBytes)
        throw new InvalidBundleError(
          `ZIP uncompressed size exceeds ${bundleMaxBytes} bytes.`,
        );
      if (
        entry.uncompressedSize >
        entry.compressedSize * bundleMaxCompressionRatio
      )
        throw new InvalidBundleError(
          `ZIP compression ratio exceeds ${bundleMaxCompressionRatio}: ${entry.filename}.`,
        );
      entries.push({ entry, file });
    }
    if (
      (directory !== undefined && directory !== wrapper) ||
      !entries.some(({ file }) =>
        ["shape.obj", "iso.png", "visual.glb"].includes(file),
      )
    ) {
      throw new InvalidBundleError(
        "Expected shape.obj, iso.png or visual.glb in the ZIP root or one top-level folder.",
      );
    }
    const files = [];
    const payload = new Map();
    const warnings = [];
    for (const { entry, file } of entries) {
      const known = bundleFiles.includes(file);
      const { bytes, sha256, size } = await readEntry(
        entry,
        known,
        file !== blend,
      );
      files.push({
        file,
        entry: entry.filename,
        sha256,
        size,
        used: known ? "stored" : file === blend ? "metadata" : "ignored",
      });
      if (known) payload.set(file, bytes);
      else if (file !== blend)
        warnings.push(`Ignored unknown file: ${entry.filename}.`);
    }
    return { files, payload, warnings };
  } catch (error) {
    if (error instanceof InvalidBundleError) throw error;
    throw new InvalidBundleError(`Cannot read ZIP: ${error.message}`, {
      cause: error,
    });
  } finally {
    await reader?.close();
  }
}
