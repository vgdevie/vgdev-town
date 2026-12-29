// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  AUTOSAVE_GENERATOR_FINGERPRINT,
  loadCitySlots,
  loadCurrentCityId,
  SAVE_DATABASE_NAME,
  saveAutosave,
  saveCityLocation,
  savedCityState,
  selectCurrentCity,
  type SavedWorldMetadata,
} from "./autosave";

const storeName = "world-slot";
const legacyKey = "autosave";

function makeMetadata(): SavedWorldMetadata {
  return {
    generatorFingerprint: AUTOSAVE_GENERATOR_FINGERPRINT,
    worldJson: {
      version: 1,
      type: "finite",
      bounds: { min_x: 0, min_z: 0, max_x: 127, max_z: 127 },
      sea_level: 0,
      source: { kind: "generated", seed: "42", preset: "coast" },
    },
    chunks: [{ cx: 0, cz: 0, buffer: new Uint8Array([1, 2, 3]).buffer }],
  };
}

async function seedLegacyAutosave(metadata: SavedWorldMetadata) {
  const factory = new IDBFactory();
  vi.stubGlobal("indexedDB", factory);
  await new Promise<void>((resolve, reject) => {
    const request = factory.open(SAVE_DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(storeName, "readwrite");
      transaction
        .objectStore(storeName)
        .put({ version: 1, metadata }, legacyKey);
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("city save slots", () => {
  it("migrates the autosave without changing or deleting its world data", async () => {
    const legacy = makeMetadata();
    await seedLegacyAutosave(legacy);

    const slots = await loadCitySlots();
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      id: "legacy-autosave",
      name: "City 1",
      metadata: legacy,
    });
    expect(slots[0].metadata.chunks[0].buffer).toEqual(
      new Uint8Array([1, 2, 3]).buffer,
    );
    expect(await loadCurrentCityId()).toBe("legacy-autosave");

    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(SAVE_DATABASE_NAME, 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(storeName, "readonly");
    const original = await new Promise((resolve, reject) => {
      const request = transaction.objectStore(storeName).get(legacyKey);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    expect(original).toMatchObject({ version: 1, metadata: legacy });
  });

  it("opens a save made before the population file and keeps the file after", async () => {
    await seedLegacyAutosave(makeMetadata());
    const [old] = await loadCitySlots();
    expect(old.metadata.city).toBeUndefined();
    expect(savedCityState(old.metadata.city)).toBeUndefined();

    const city = new Uint8Array([4, 5, 6]).buffer;
    await saveAutosave({ ...old.metadata, city }, old);
    const [saved] = await loadCitySlots();
    expect(savedCityState(saved.metadata.city)).toEqual(city);
  });

  it("opens a city with an unusable population file instead of dropping it", async () => {
    await seedLegacyAutosave({
      ...makeMetadata(),
      city: "broken" as unknown as ArrayBuffer,
    });
    const slots = await loadCitySlots();
    expect(slots).toHaveLength(1);
    expect(savedCityState(slots[0].metadata.city)?.byteLength).toBe(0);
  });

  it("keeps autosaves isolated by city and restores the selected slot", async () => {
    await seedLegacyAutosave(makeMetadata());
    await loadCitySlots();
    await saveAutosave(
      makeMetadata(),
      {
        id: "new-city",
        name: "North Shore",
        camera: { x: 120, z: 90, alpha: 1.2, zoom: 64 },
        thumbnail: "data:image/png;base64,AA==",
      },
      true,
    );
    expect(await loadCurrentCityId()).toBe("new-city");
    await selectCurrentCity("legacy-autosave");
    await saveAutosave(makeMetadata(), {
      id: "new-city",
      name: "North Shore",
    });

    const cities = await loadCitySlots();
    expect(cities).toHaveLength(2);
    expect(
      cities.find(({ id }) => id === "legacy-autosave")?.metadata.worldJson
        .source.seed,
    ).toBe("42");
    expect(cities.find(({ id }) => id === "new-city")).toMatchObject({
      name: "North Shore",
      camera: { x: 120, z: 90, alpha: 1.2, zoom: 64 },
      thumbnail: "data:image/png;base64,AA==",
    });
    expect(await loadCurrentCityId()).toBe("legacy-autosave");
  });

  it("keeps readable cities when another stored record is damaged", async () => {
    await seedLegacyAutosave(makeMetadata());
    const [legacy] = await loadCitySlots();
    const damaged = { version: 2, id: "damaged" };
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(SAVE_DATABASE_NAME, 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      store.put(damaged, "city:damaged");
      store.put("damaged", "current-city");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    const report = vi.fn();
    const planet = { lat: 10, lon: 12 };
    await saveCityLocation(legacy.id, planet);
    const [restored] = await loadCitySlots(report);
    expect(restored.metadata.worldJson.planet).toEqual(planet);
    expect(restored.updatedAt).toBe(legacy.updatedAt);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("city:damaged"),
      }),
    );
    const remaining = await new Promise((resolve, reject) => {
      const get = database
        .transaction(storeName)
        .objectStore(storeName)
        .get("city:damaged");
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    database.close();
    expect(remaining).toEqual(damaged);
    expect(await loadCurrentCityId()).toBe("damaged");
  });
});
