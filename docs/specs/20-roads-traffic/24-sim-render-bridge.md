# 24. Протокол Worker ↔ главный поток

## Главный → Worker (JSON, редко)
Команды мира ниже передаются внутри
`{ t: "world.command", worldId, command: <команда> }`, после подтверждения
`world.ready`. `worldId` — неотрицательное безопасное целое, возрастающее при
каждой инициализации в данном клиенте.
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
- `{ t: "chunk.data", worldId, cx, cz, kinds, buffers }` — transferable ArrayBuffer'ы для сборки мешей.
- `{ t: "world.delta", worldId, chunks: [[cx, cz, kinds]] }` — что пересобрать после изменения.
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

## Инициализация и доступ к миру (M1-09)
- После `system.ready` клиент отправляет
  `{ t: "world.init", worldId, bounds: { minX, minZ, maxX, maxZ }, source: { kind: "flat" } }`.
  Границы — включительные глобальные координаты тайлов `int32`. Ответ
  `{ t: "world.ready", worldId }` подтверждает готовность именно этого мира.
  До подтверждения команды мира не отправляются.
  Для процедурной конечной карты источник задаётся как
  `{ kind: "generated", seed: "<decimal u64>", preset: "plain" | "coast" | "islands" | "river-valley" | "mountains", seaLevelSteps: int16 }`.
  Неверные seed, пресет, границы или уровень моря дают `WORLD_INIT_FAILED`.
- Стартовая плоская сцена имеет границы `[-size/2, size/2 - 1]` по обеим
осям. Генерируемый источник восстанавливает нетронутые чанки через
`map-core` по seed, пресету, границам и уровню моря; изменённые чанки
остаются в памяти сессии. Импортированные источники пока отклоняются с
`WORLD_INIT_FAILED`; E-02 —
  импортированный. Формат `world.json` не меняется.
- `sim-core` хранит границы и данные по координатам чанков; чанк внутри карты
  загружается по запросу источника, в том числе вне зоны рендера. Выход за
  пределы даёт `CHUNK_OUTSIDE_WORLD`, сбой источника —
  `CHUNK_SOURCE_FAILED`, а не пустой чанк. `chunks.release` удаляет
  резидентную копию; изменённые данные остаются в памяти сессии, нетронутый
  плоский чанк воспроизводится. Доступ к отдельному тайлу проверяет его
  границы, включая частично попадающий на карту чанк.
- Неожиданная ошибка команды передаётся как `WORKER_COMMAND_FAILED`; это не
  подмена ошибки источника или успешного результата.
- Успешная повторная инициализация заменяет мир и историю. Команды старого
  `worldId` отклоняются с `WORLD_NOT_READY`; клиент игнорирует запоздавшие
  данные, дельты и ошибки старого мира. Неуспешная инициализация сообщает
  `WORLD_INIT_FAILED` и не выдаёт подтверждение готовности.
- Полноценное восстановление сессии не реализовано: после перезапуска или
  сбоя Worker клиент явно показывает потерю состояния и блокирует команды
  мира, пока новый мир не будет инициализирован. Сохранение между процессами
  появится только как один слот автосохранения (B-09, отдельное расширение
  протокола). Ошибки, относящиеся к миру, содержат `worldId`.
- `terrain.edit`, `undo` и `redo` выполняются в `sim-core` (M1-02) и не
  требуют резидентности области: склон распространяется через любые чанки
  внутри карты. Ответ — `chunk.data` только для резидентных у клиента
  изменённых чанков и один `world.delta` со всеми изменёнными чанками.
  Область вне карты даёт `CHUNK_OUTSIDE_WORLD`, сбой источника —
  `CHUNK_SOURCE_FAILED` без частичных изменений. Изменено: раньше область
  редактирования должна была быть резидентной, а история хранилась в Worker.
