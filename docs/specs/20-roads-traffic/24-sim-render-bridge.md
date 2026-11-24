# 24. Протокол Worker ↔ главный поток

## Главный → Worker (JSON, редко)
```ts
{ t: "terrain.edit", op, area, amount }
{ t: "water.paint", tiles, add }
{ t: "edge.override", tile, edge, wallType }
{ t: "road.build", path, profile, level, radius }
{ t: "road.remove", tiles }
{ t: "template.place", id, origin, rotation }
{ t: "building.place", assetId, origin, rotation, terrace }
{ t: "sim.speed", value }
{ t: "view.update", frustum: Float32Array(24), cameraChunk: [cx, cz], cameraLocal: [x, y, z] }  // ≤ 10 раз/с
{ t: "origin.set", chunk: [cx, cz] }
{ t: "chunks.want", list: [[cx, cz, priority]] }       // запрос данных/генерации
{ t: "chunks.release", list: [[cx, cz]] }
{ t: "undo" } { t: "redo" }
```

## Worker → главный
- `{ t: "chunk.data", cx, cz, kinds, buffers }` — transferable ArrayBuffer'ы для сборки мешей.
- `{ t: "world.delta", chunks: [[cx, cz, kinds]] }` — что пересобрать после изменения.
- `{ t: "preview", result }` — ответ инструменту (зелёный/жёлтый/красный + причины).
- Кадры машин: двойная буферизация, `[tick, count] + count × [x,y,z,yaw,type]` относительно `origin`.
- `{ t: "error", code, message }`; паника WASM → перезапуск с последним состоянием.

## Опционально
- SharedArrayBuffer за флагом.

## Инициализация Worker
- `{ t: "system.ready", coreVersion }` отправляется после загрузки WASM.
- `{ t: "system.ping", requestId }` → `{ t: "system.pong", requestId, coreVersion, timestampMs }`; `timestampMs` — время ответа по часам Worker, не длительность ping-pong.
- `{ t: "system.transfer-test", requestId, buffer }` → `{ t: "system.transfer-result", requestId, buffer }` — диагностический обмен для проверки transferable `ArrayBuffer`.
- Ошибка WASM передаётся как `{ t: "error", code, message }`; после `WASM_PANIC` главный поток перезапускает Worker.
