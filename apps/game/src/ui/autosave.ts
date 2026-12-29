/** IndexedDB city save slots: load, save, select, legacy slot and generator compatibility. */
import {
  GAME_CONSTANTS,
  type SavedChunk,
  type TripMarker,
} from "@vgdev/shared";
import type { PlanetLocation } from "./menu-planet/city-location";

export interface SavedCameraState {
  x: number;
  z: number;
  alpha: number;
  zoom: number;
}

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
    planet?: PlanetLocation;
    regional_locked?: boolean;
    /** Growth catalog of the last session; absent in saves made before C-62. */
    building_catalog_hash?: string;
    debug?: {
      trip_markers: readonly TripMarker[];
    };
  };
  chunks: readonly SavedChunk[];
  traffic?: ArrayBuffer;
  /** `city.bin` of the population; absent in saves made before C-69. */
  city?: ArrayBuffer;
}

/**
 * Population file to open the city with. An unusable record becomes an empty file,
 * which the simulation rejects with a warning instead of losing the whole city.
 */
export function savedCityState(city: unknown): ArrayBuffer | undefined {
  if (city === undefined) return undefined;
  return city instanceof ArrayBuffer &&
    city.byteLength <= GAME_CONSTANTS.population.saveMaxBytes
    ? city
    : new ArrayBuffer(0);
}

export interface SavedCitySlot {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  thumbnail?: string;
  camera?: SavedCameraState;
  metadata: SavedWorldMetadata;
}

interface LegacySlotRecord {
  version: 1;
  metadata: SavedWorldMetadata;
}

interface CitySlotRecord extends SavedCitySlot {
  version: 2;
}

export interface NewCitySlot {
  id: string;
  name: string;
  camera?: SavedCameraState;
  thumbnail?: string;
}

export const SAVE_DATABASE_NAME = "vgdev-town";
const DATABASE_VERSION = 2;
const STORE_NAME = "world-slot";
const LEGACY_SLOT_KEY = "autosave";
const CURRENT_CITY_KEY = "current-city";
const CITY_SLOT_PREFIX = "city:";
const LEGACY_CITY_ID = "legacy-autosave";
export const AUTOSAVE_GENERATOR_FINGERPRINT =
  "vgdev-town-generator-b21-2026-12-08";
const LEGACY_GENERATOR_FINGERPRINT = "vgdev-town-generator-b14-2026-11-28";

export function createCityId(): string {
  return crypto.randomUUID();
}

export function isAutosaveGeneratorCompatible(
  metadata: SavedWorldMetadata,
): boolean {
  return (
    metadata.generatorFingerprint === AUTOSAVE_GENERATOR_FINGERPRINT ||
    (metadata.generatorFingerprint === LEGACY_GENERATOR_FINGERPRINT &&
      metadata.worldJson?.source?.preset === "islands")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function validateLegacySlot(record: unknown): record is LegacySlotRecord {
  if (!isRecord(record) || record.version !== 1 || !isRecord(record.metadata))
    return false;
  const metadata = record.metadata as unknown as SavedWorldMetadata;
  if (!isAutosaveGeneratorCompatible(metadata)) return true;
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
    (world.building_catalog_hash !== undefined &&
      typeof world.building_catalog_hash !== "string") ||
    (world.planet !== undefined &&
      (!Number.isFinite(world.planet.lat) ||
        Math.abs(world.planet.lat) > 90 ||
        !Number.isFinite(world.planet.lon) ||
        Math.abs(world.planet.lon) > 180)) ||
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
  return (
    metadata.chunks.every(
      (chunk) =>
        Number.isInteger(chunk.cx) &&
        Number.isInteger(chunk.cz) &&
        chunk.buffer instanceof ArrayBuffer,
    ) &&
    (metadata.traffic === undefined ||
      (metadata.traffic instanceof ArrayBuffer &&
        metadata.traffic.byteLength <=
          GAME_CONSTANTS.autosave.trafficSaveMaxBytes))
  );
}

function validateCitySlot(record: unknown): record is CitySlotRecord {
  if (
    !isRecord(record) ||
    record.version !== 2 ||
    typeof record.id !== "string" ||
    typeof record.name !== "string" ||
    typeof record.createdAt !== "string" ||
    typeof record.updatedAt !== "string" ||
    !validateLegacySlot({ version: 1, metadata: record.metadata })
  ) {
    return false;
  }
  const camera = record.camera;
  if (
    camera !== undefined &&
    (!isRecord(camera) ||
      !Number.isFinite(camera.x) ||
      !Number.isFinite(camera.z) ||
      !Number.isFinite(camera.alpha) ||
      !Number.isFinite(camera.zoom))
  ) {
    return false;
  }
  return record.thumbnail === undefined || typeof record.thumbnail === "string";
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) {
      reject(new Error("IndexedDB is unavailable."));
      return;
    }
    const request = indexedDB.open(SAVE_DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
      if (event.oldVersion === 0 || event.oldVersion >= DATABASE_VERSION)
        return;
      const store = request.transaction?.objectStore(STORE_NAME);
      if (!store) {
        request.transaction?.abort();
        return;
      }
      const legacy = store.get(LEGACY_SLOT_KEY);
      legacy.onsuccess = () => {
        if (!validateLegacySlot(legacy.result)) return;
        const now = new Date().toISOString();
        const city: CitySlotRecord = {
          version: 2,
          id: LEGACY_CITY_ID,
          name: "City 1",
          createdAt: now,
          updatedAt: now,
          metadata: legacy.result.metadata,
        };
        store.put(city, `${CITY_SLOT_PREFIX}${city.id}`);
        store.put(city.id, CURRENT_CITY_KEY);
      };
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Unable to open save storage."));
    request.onblocked = () =>
      reject(new Error("Save storage is blocked by another connection."));
    request.onsuccess = () => resolve(request.result);
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Save storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(
        transaction.error ?? new Error("Save storage transaction failed."),
      );
    transaction.onabort = () =>
      reject(
        transaction.error ?? new Error("Save storage transaction was aborted."),
      );
  });
}

async function readCityRecords(
  database: IDBDatabase,
  onDamaged?: (error: Error) => void,
): Promise<{ slots: SavedCitySlot[]; hasCityRecords: boolean }> {
  const transaction = database.transaction(STORE_NAME, "readonly");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(STORE_NAME);
  const [keys, records] = await Promise.all([
    requestResult(store.getAllKeys()),
    requestResult(store.getAll()),
  ]);
  await done;
  const slots: SavedCitySlot[] = [];
  let hasCityRecords = false;
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    if (typeof key !== "string" || !key.startsWith(CITY_SLOT_PREFIX)) continue;
    hasCityRecords = true;
    const record = records[index];
    if (
      !validateCitySlot(record) ||
      key !== `${CITY_SLOT_PREFIX}${record.id}`
    ) {
      const error = new Error(
        `City save "${key}" is damaged or incomplete. It has not been deleted.`,
      );
      if (!onDamaged) throw error;
      onDamaged(error);
      continue;
    }
    slots.push({
      id: record.id,
      name: record.name,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.thumbnail ? { thumbnail: record.thumbnail } : {}),
      ...(record.camera ? { camera: record.camera } : {}),
      metadata: record.metadata,
    });
  }
  slots.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { slots, hasCityRecords };
}

export async function loadCitySlots(
  onDamaged?: (error: Error) => void,
): Promise<SavedCitySlot[]> {
  const database = await openDatabase();
  try {
    const { slots, hasCityRecords } = await readCityRecords(
      database,
      onDamaged,
    );
    if (hasCityRecords) return slots;
    const transaction = database.transaction(STORE_NAME, "readonly");
    const done = transactionDone(transaction);
    const legacy = await requestResult(
      transaction.objectStore(STORE_NAME).get(LEGACY_SLOT_KEY),
    );
    await done;
    if (legacy === undefined) return [];
    if (!validateLegacySlot(legacy)) {
      throw new Error(
        "The autosave is damaged or incomplete. The existing save has not been deleted.",
      );
    }
    throw new Error("The autosave migration did not complete.");
  } finally {
    database.close();
  }
}

export async function loadCurrentCityId(): Promise<string | undefined> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const done = transactionDone(transaction);
    const id = await requestResult(
      transaction.objectStore(STORE_NAME).get(CURRENT_CITY_KEY),
    );
    await done;
    return typeof id === "string" ? id : undefined;
  } finally {
    database.close();
  }
}

export async function selectCurrentCity(id: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(STORE_NAME).put(id, CURRENT_CITY_KEY);
    await done;
  } finally {
    database.close();
  }
}

export async function saveCityLocation(
  id: string,
  planet: PlanetLocation,
): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(STORE_NAME);
    const key = `${CITY_SLOT_PREFIX}${id}`;
    const previousRequest = store.get(key);
    previousRequest.onsuccess = () => {
      const previous = previousRequest.result;
      if (
        !validateCitySlot(previous) ||
        previous.id !== id ||
        !isAutosaveGeneratorCompatible(previous.metadata)
      ) {
        transaction.abort();
        return;
      }
      if (previous.metadata.worldJson.planet) return;
      store.put(
        {
          ...previous,
          metadata: {
            ...previous.metadata,
            worldJson: { ...previous.metadata.worldJson, planet },
          },
        } satisfies CitySlotRecord,
        key,
      );
    };
    previousRequest.onerror = () => transaction.abort();
    await done;
  } finally {
    database.close();
  }
}

export async function loadAutosave(): Promise<SavedWorldMetadata | undefined> {
  const [slot] = await loadCitySlots();
  return slot?.metadata;
}

export async function saveAutosave(
  metadata: SavedWorldMetadata,
  city: NewCitySlot,
  markCurrent = false,
): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(STORE_NAME);
    const key = `${CITY_SLOT_PREFIX}${city.id}`;
    const previousRequest = store.get(key);
    previousRequest.onsuccess = () => {
      const now = new Date().toISOString();
      const previous = validateCitySlot(previousRequest.result)
        ? previousRequest.result
        : undefined;
      const record: CitySlotRecord = {
        version: 2,
        id: city.id,
        name: city.name.trim() || city.id,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
        ...(city.thumbnail
          ? { thumbnail: city.thumbnail }
          : previous?.thumbnail
            ? { thumbnail: previous.thumbnail }
            : {}),
        ...(city.camera
          ? { camera: city.camera }
          : previous?.camera
            ? { camera: previous.camera }
            : {}),
        metadata,
      };
      store.put(record, key);
      if (markCurrent) store.put(city.id, CURRENT_CITY_KEY);
    };
    previousRequest.onerror = () => transaction.abort();
    await done;
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "QuotaExceededError" ||
        error.name === "NS_ERROR_DOM_QUOTA_REACHED")
    ) {
      throw new Error("Save storage quota is exhausted.");
    }
    throw error instanceof Error ? error : new Error("Unable to save city.");
  } finally {
    database.close();
  }
}
