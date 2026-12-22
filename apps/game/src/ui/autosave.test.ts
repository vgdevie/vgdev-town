// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  AUTOSAVE_GENERATOR_FINGERPRINT,
  loadCitySlots,
  loadCurrentCityId,
  SAVE_DATABASE_NAME,
  saveAutosave,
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

  it("keeps autosaves isolated by city and restores the selected slot", async () => {
    await seedLegacyAutosave(makeMetadata());
    await loadCitySlots();
    await saveAutosave(makeMetadata(), {
      id: "new-city",
      name: "North Shore",
      camera: { x: 120, z: 90, alpha: 1.2, zoom: 64 },
      thumbnail: "data:image/png;base64,AA==",
    });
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
    expect(await loadCurrentCityId()).toBe("new-city");

    await selectCurrentCity("legacy-autosave");
    expect(await loadCurrentCityId()).toBe("legacy-autosave");
  });
});
