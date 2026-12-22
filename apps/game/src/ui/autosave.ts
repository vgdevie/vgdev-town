import {
  GAME_CONSTANTS,
  type SavedChunk,
  type TripMarker,
} from "@vgdev/shared";

export interface SavedWorldMetadata {
  generatorFingerprint: string;
  worldJson: {
    version: 1;
    type: "finite";
    bounds: {
      min_x: number;
      min_z: number;
      max_x: number;
      max_z: number;
    };
    sea_level: number;
    source: {
      kind: "generated";
      seed: string;
      preset: string;
    };
    regional_locked?: boolean;
    debug?: {
      trip_markers: readonly TripMarker[];
    };
  };
  chunks: readonly SavedChunk[];
  traffic?: ArrayBuffer;
}

interface SavedSlotRecord {
  version: 1;
  metadata: SavedWorldMetadata;
}

const DATABASE_NAME = "vgdev-town";
const STORE_NAME = "world-slot";
const SLOT_KEY = "autosave";
export const AUTOSAVE_GENERATOR_FINGERPRINT =
  "vgdev-town-generator-b21-2026-12-08";
const LEGACY_GENERATOR_FINGERPRINT = "vgdev-town-generator-b14-2026-11-28";

export function isAutosaveGeneratorCompatible(
  metadata: SavedWorldMetadata,
): boolean {
  return (
    metadata.generatorFingerprint === AUTOSAVE_GENERATOR_FINGERPRINT ||
    (metadata.generatorFingerprint === LEGACY_GENERATOR_FINGERPRINT &&
      metadata.worldJson?.source?.preset === "islands")
  );
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) {
      reject(new Error("IndexedDB is unavailable."));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Unable to open autosave storage."));
    request.onblocked = () =>
      reject(new Error("Autosave storage is blocked by another connection."));
    request.onsuccess = () => resolve(request.result);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Autosave write failed."));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Autosave write was aborted."));
  });
}

function validateSlot(record: unknown): record is SavedSlotRecord {
  if (typeof record !== "object" || record === null) return false;
  const slot = record as Partial<SavedSlotRecord>;
  if (slot.version !== 1 || !slot.metadata) return false;
  const metadata = slot.metadata;
  if (!isAutosaveGeneratorCompatible(metadata)) {
    return true;
  }
  const world = metadata.worldJson;
  if (
    !world ||
    world.version !== 1 ||
    world.type !== "finite" ||
    world.source?.kind !== "generated" ||
    typeof world.source.seed !== "string" ||
    typeof world.source.preset !== "string" ||
    (world.regional_locked !== undefined &&
      typeof world.regional_locked !== "boolean") ||
    !world.bounds ||
    typeof world.sea_level !== "number" ||
    !Array.isArray(metadata.chunks)
  ) {
    return false;
  }
  if (
    world.debug !== undefined &&
    (!world.debug ||
      !Array.isArray(world.debug.trip_markers) ||
      world.debug.trip_markers.length >
        GAME_CONSTANTS.worldFormat.maxTripMarkers ||
      world.debug.trip_markers.some(
        (marker) =>
          !marker ||
          !Number.isSafeInteger(marker.x) ||
          !Number.isSafeInteger(marker.z) ||
          !["home", "work", "shop", "depot"].includes(marker.kind) ||
          !Number.isSafeInteger(marker.size) ||
          marker.size < GAME_CONSTANTS.worldFormat.minTripMarkerSize ||
          marker.size > GAME_CONSTANTS.worldFormat.maxTripMarkerSize,
      ))
  ) {
    return false;
  }
  return metadata.chunks.every(
    (chunk) =>
      Number.isInteger(chunk.cx) &&
      Number.isInteger(chunk.cz) &&
      chunk.buffer instanceof ArrayBuffer,
  ) &&
    (metadata.traffic === undefined ||
      (metadata.traffic instanceof ArrayBuffer &&
        metadata.traffic.byteLength <=
          GAME_CONSTANTS.autosave.trafficSaveMaxBytes));
}

export async function loadAutosave(): Promise<SavedWorldMetadata | undefined> {
  let database: IDBDatabase;
  try {
    database = await openDatabase();
  } catch (error) {
    throw error instanceof Error
      ? error
      : new Error("Unable to open autosave storage.");
  }
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(SLOT_KEY);
    request.onerror = () => {
      database.close();
      reject(request.error ?? new Error("Unable to read autosave."));
    };
    request.onsuccess = () => {
      database.close();
      if (request.result === undefined) {
        resolve(undefined);
        return;
      }
      if (!validateSlot(request.result)) {
        reject(
          new Error(
            "The autosave is damaged or incomplete. Start a new map; the existing slot will not be deleted.",
          ),
        );
        return;
      }
      resolve(request.result.metadata);
    };
  });
}

export async function saveAutosave(
  metadata: SavedWorldMetadata,
): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(transaction);
    try {
      transaction
        .objectStore(STORE_NAME)
        .put({ version: 1, metadata } satisfies SavedSlotRecord, SLOT_KEY);
    } catch (error) {
      throw error instanceof Error
        ? error
        : new Error("Unable to write autosave.");
    }
    await done;
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "QuotaExceededError" ||
        error.name === "NS_ERROR_DOM_QUOTA_REACHED")
    ) {
      throw new Error("Autosave storage quota is exhausted.");
    }
    throw error instanceof Error
      ? error
      : new Error("Unable to write autosave.");
  } finally {
    database.close();
  }
}
