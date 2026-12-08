# 24. Протокол Worker ↔ главный поток

Изменено 2026-11-29: команды дорог, предпросмотра, чертежей и отладочных оверлеев (M4-02).

Изменено 2026-12-01 (ADR 0017): `road.aux` и `road.upgrade` удалены (склейка и смена типа повторным протягиванием); `profile` — один из `dirt | street | street_oneway | regional | transit | transit_oneway | highway | ramp`; `path` — последовательность тайлов, соседних по стороне или по диагонали (диагональный шаг = участок 45°). Команды зданий `building.place`/`building.remove` уточнены (M1-12).

## Главный → Worker (JSON, редко)

Команды мира ниже передаются внутри
`{ t: "world.command", worldId, command: <команда> }`, после подтверждения
`world.ready`. `worldId` — неотрицательное безопасное целое, возрастающее при
каждой инициализации в данном клиенте.

```ts
{ t: "terrain.edit", op, area, amount }
{ t: "water.paint", tiles, add }
{ t: "edge.override", tile, edge, wallType }
{ t: "road.preview", path, profile, startLevel, endLevel, constantHeight, join }   // ответ: preview
{ t: "road.build", path, profile, startLevel, endLevel, constantHeight, join }
{ t: "road.rulers", requestId, start, profile, startLevel, endLevel, constantHeight, join }   // ответ: road.rulers.result
{ t: "demolish.area", min, max, layer? }            // layer: upper | lower; ответ: demolish.result
{ t: "debug.marker.place", tile, kind, size }       // kind: home | work | shop | depot; size 1…4
{ t: "debug.marker.remove", tile }
{ t: "road.remove", tiles, underBridge? }
{ t: "road.setOneway", tiles, reversed, underBridge? }
{ t: "blueprint.save", area, name }                 // ответ: blueprint.saved
{ t: "template.place", id, origin, rotation }
{ t: "debug.lanes", enabled, area }                 // оверлей полос
{ t: "debug.traffic", layers }                      // загрузка, маршрут выбранной машины, счётчики
{ t: "building.place", assetId, size: [w, d], origin, rotation, terrace: "none" }   // M1-12
{ t: "building.remove", tile }                                                       // M1-12
{ t: "sim.speed", value }
{ t: "view.update", frustum: Float32Array(24), cameraChunk: [cx, cz], cameraLocal: [x, y, z] }  // ≤ 10 раз/с
{ t: "origin.set", chunk: [cx, cz] }
{ t: "chunks.want", list: [[cx, cz, priority]] }       // запрос данных/генерации
{ t: "chunks.release", list: [[cx, cz]] }
{ t: "undo" } { t: "redo" }
```

`edge.override.edge` — `north | east | south | west`; `wallType` —
`auto | retaining_wall | cliff | quay`. `auto` удаляет ручную запись, после
чего тип вновь выбирается по контексту. Общую грань адресуют с любой стороны;
ядро сохраняет её по единственному каноническому владельцу (спека 13).

`building.place.rotation` — индекс четверти оборота `0…3`, как в спеке 16;
значения в градусах не принимаются.

Изменено 2026-12-05 (ADR 0018, M4-25): `heightMode` и `level` в `road.preview`/`road.build`
заменены на `startLevel` и `endLevel` (целые 0…`ROAD_MAX_LEVEL`), `constantHeight`
(bool; при `true` требуется `endLevel = startLevel`) и `join` (bool, стыковка
концов). Семантика — `21`, «Уровни…» и «Стыковка». Старые поля принимаются
одну версию протокола и переводятся: `follow` → уровень 0 без постоянной высоты,
`hold` → постоянная высота, `fixed`+`level` → уровень без постоянной высоты.
`road.rulers` возвращает `{ t: "road.rulers.result", requestId, startOk, reason?,
directions: [{ dx, dz, tiles: [{ tile, class: "flat" | "changed" | "blocked",
reason? }] }] }` — 8 направлений до `ROAD_RULER_MAX_TILES`; `changed` —
участок до тайла содержит склон, рампу, насыпь, выемку или мост; список
направления обрывается на первом непроходимом тайле. `demolish.area` —
одна атомарная операция отмены; ответ `{ t: "demolish.result", removed:
{ roadPieces, buildings, props, markers, edgeOverrides } }` или `error` с
кодом. `debug.marker.*` — метки поездок (`25`), операции отмены.
Новые коды причин: `start_level_mismatch`, `ramp_too_short`,
`ramp_not_straight`, `level_out_of_range`; сноса: `demolish_area_too_large`,
`demolish_regional_gate`, `demolish_last_connection`, `chunk_not_loaded`.

В текущей версии `road.preview` и `road.build` используют `path`, `profile`,
`startLevel`, `endLevel`, `constantHeight` и `join`; профиль берётся из каталога
`ROAD_PROFILES`. Старые `heightMode` и `level` принимаются только для
совместимости с предыдущей версией согласно преобразованиям выше. Изменено
2026-11-29 (ADR 0016, M4-15): поле `radius` удалено —
повороты только резкие 90° (диагонали 45° — ADR 0017). Область чертежа и
отладочного слоя использует формат `TerrainEditArea`. `debug.traffic.layers`
содержит `load`, `selected_vehicle_route` и/или `counters`.

Изменено 2026-11-30 (Q43, M4-16): необязательное булево `underBridge` в
`road.remove` и `road.setOneway` выбирает нижнюю дорогу на каждом тайле;
отсутствие поля или `false` выбирает верхнюю. Если дорога одна, оба режима
выбирают её. Многотайловый кусок обрабатывается целиком.
Изменено 2026-12-01 (ADR 0017): если на тайле на одной высоте две половины
диагоналей, `road.remove`/`road.setOneway` принимают необязательное поле
`triangle: n | e | s | w` (треугольник тайла под пальцем); без него
действие применяется к обеим половинам.

Коды причин `preview` — `ROAD_PREVIEW_REASON_CODES` в `packages/shared`:
`outside_world`, `footprint_occupied`, `connector_mismatch`,
`height_mismatch`, `grade_too_steep`, `intersection_not_allowed`,
`terrain_not_supported_yet`, `terrain_above_road`,
`insufficient_bridge_clearance`, `bridge_span_too_long`,
`highway_crossing_not_allowed` (изменено 2026-12-07: больше не выдаётся, заменён жёлтым `highway_at_grade`),
`diagonal_requires_flat`, `diagonal_intersection_not_allowed`,
`merge_left_not_allowed`, `short_merge_lane`, `unsupported_piece`
(`short_merge_lane` — жёлтое); `auxiliary_lane_no_space`
и `invalid_profile_transition` удалены в ADR 0017.
UI показывает локализованный текст по коду причины; Worker передаёт только код.
Изменено для M1-13: `highway_opposite_join` и `fog_ring_locked` принимаются
валидатором как в предпросмотре, так и в линейках; недопустимое направление
не должно превращать весь корректный ответ WASM в `WORKER_COMMAND_FAILED`.

## Worker → главный

- `{ t: "chunk.data", worldId, cx, cz, kinds, buffers }` — transferable ArrayBuffer'ы для сборки мешей.
- Изменено для M1-12: `buffers[0]` содержит закодированный чанк,
  `buffers[1]` — 256-битную маску занятости зданиями (бит `z * 16 + x`,
  младший бит первым). Если версия секции зданий неизвестна, чанк всё равно
  передаётся и сохраняется, но маска отсутствует, `buildingMaskError` равен
  `unsupported_buildings_version`, а Worker сообщает одноимённую ошибку;
  меш с неизвестной занятостью не строится.
- `{ t: "world.delta", worldId, chunks: [[cx, cz, kinds]] }` — что пересобрать после изменения.
- Изменено 2026-12-05 (M4-31, Q80): `{ t: "world.history", worldId,
history: { canUndo, canRedo } }` сообщает доступность по фактическим стекам
  ядра после её изменения, в том числе при пустом списке изменённых чанков.
  Сообщение отправляется до данных и дельты; если состояние не изменилось,
  дополнительного сообщения нет. Отклонённая ядром команда и пустая операция
  не добавляют шагов.
  Клиент игнорирует состояние старого мира и отключает историю, пока мир не готов.
- `kinds` включает `buildings` для каждого чанка, затронутого постановкой,
  удалением и undo/redo здания; соседние меши пересобирает очередь рендера.
- Изменено 2026-12-06 (M4-33): маска подавления деревьев входит в кодированный
  чанк v3 и считывается Mesh Worker; изменения маски и их undo/redo требуют
  пересборки затронутого чанка с видом `terrain`. Отдельной команды Worker
  для маски нет: область сноса объединит её с остальными правками в M4-28.
- Изменено 2026-12-06 (M4-34): ручные пропсы хранятся в секции чанка v4;
  изменения и undo/redo передают вид `props` для затронутых чанков. Отдельной
  команды удаления нет: M4-28 объединит подготовку с остальными правками.
- `{ t: "preview", result }` — ответ инструменту: `{ status: green|yellow|red, reasons: [{ code, tiles }], pieces, terrainChanges, bridges }`; коды причин — перечисление в `packages/shared` (тексты — в UI).
- Изменено 2026-12-05 (M4-32, Q81): ожидаемый отказ операции ядра приходит
  как `{ t: "error", worldId, code: "COMMAND_REJECTED", message,
reason: { code, tiles? } }`. Допустимые коды — `COMMAND_REJECTION_CODES` в
  `packages/shared`; `tiles` при наличии содержит глобальные координаты тайлов
  `int32`. Причина отклонённого `road.build` совпадает с первой причиной
  красного `road.preview` при одинаковых параметрах и неизменном мире.
  Проверяемые Worker отказы `CHUNK_OUTSIDE_WORLD`, `unsupported_terrace`,
  `unsupported_buildings_version` и `not_implemented` также содержат `reason`.
  UI локализует известный код, не разбирая `message`. Неизвестные ошибки и
  некорректные причины сохраняют исходную диагностику; сбой источника остаётся
  `CHUNK_SOURCE_FAILED`, паника — `WASM_PANIC`.
- Изменено 2026-11-30 (M4-04): `road.preview` и `road.build` используют один
  детерминированный планировщик. При неизменном мире и одинаковой команде
  постройка применяет показанные куски, включая пересчитанные примыкания;
  при постройке план проверяется заново по текущему состоянию. Элементы
  `pieces` содержат `id`, глобальные тайлы `x`/`z`, `rotMirror`, `baseHeight`,
  `flags`, `regionalId`, `overridesIndex`. До M4-05/M4-06 рельеф не меняется,
  вода и неровная площадка дают `terrain_not_supported_yet`, а
  `terrainChanges` и `bridges` пусты.
- `{ t: "blueprint.saved", id }`.
- `{ t: "debug.lanes.data", buffers }`, `{ t: "debug.traffic.data", data }` — отладочные данные (transferable).
- Ещё не реализованные дорожные команды проверяются Worker и отвечают ошибкой
  `code: "not_implemented"`; некорректные поля — `UNSUPPORTED_MESSAGE`.
- Кадры машин: двойная буферизация, `[tick, count] + count × [x,y,z,yaw,type]` относительно `origin`.
- M5-01 экспортирует WASM-класс `WasmTrafficSimulation`: конструктор принимает
  сериализованный `LaneGraph` и seed, `advance` выполняет фиксированные тики,
  `setActiveRegions` задаёт регионы активной зоны, `frame(alpha)` возвращает
  интерполированный `Float64Array` в формате кадра выше. Для отправки через
  Worker подходит существующий контракт `vehicles.frame`; его формат не меняется.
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
  `{ t: "world.ready", worldId, history: { canUndo, canRedo } }` подтверждает
  готовность именно этого мира и сообщает начальное состояние его истории.
  До подтверждения команды мира не отправляются.
  Для процедурной конечной карты источник задаётся как
  `{ kind: "generated", seed: "<decimal u64>", preset: "plain" | "coast" | "islands" | "river-valley" | "mountains", seaLevelSteps: int16 }`.
  `islands` сохраняется для загрузки существующих миров; приложение не
  предлагает и не запускает новые карты с ним (Q86). При наличии
  `savedChunks` исходная магистраль восстанавливается из этих чанков, а не
  генерируется повторно. Неверные seed, пресет, границы или уровень моря дают
  `WORLD_INIT_FAILED`.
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
- Полноценное восстановление сессии реализовано для одного браузерного слота
  (B-09): при `world.init` сгенерированный источник принимает сохранённые
  чанки B-02; при запросе `world.export` возвращает только изменённые чанки.
  Сбой Worker сохраняет явную потерю состояния. Ошибки, относящиеся к миру,
  содержат `worldId`.
- `terrain.edit`, `undo` и `redo` выполняются в `sim-core` (M1-02) и не
  требуют резидентности области: склон распространяется через любые чанки
  внутри карты. Ответ — `chunk.data` только для резидентных у клиента
  изменённых чанков и один `world.delta` со всеми изменёнными чанками.
  Область вне карты даёт `CHUNK_OUTSIDE_WORLD`, сбой источника —
  `CHUNK_SOURCE_FAILED` без частичных изменений. Изменено: раньше область
  редактирования должна была быть резидентной, а история хранилась в Worker.

## Изменено 2026-12-07 (ADR 0019)
- `demolish.area { min, max, layer? }`: `layer` — `upper` (по умолчанию) или `lower`. На тайлах с двумя ярусами дорог `upper` сносит верхний (мост), `lower` — нижнюю дорогу; на тайлах с одним ярусом сносится он. Здания, пропсы, метки и стены — как раньше. Правило ярусов общее для будущих ЛЭП, ЖД-мостов, монорельса.
  - Уточнено (M4-41): ярус выбирается отдельно на каждом тайле области; верхний ярус — объекты с наибольшей верхней отметкой, нижний — с наименьшей нижней. Общий механизм — `sim-core/src/layers.rs` (`TileLayer`), его же используют `road.remove`/`road.setOneway` с `underBridge`. `removed.roadPieces` считает только снесённые куски выбранного яруса.
- `intersection.set { tile, crosswalks }` — включить/выключить пешеходные переходы перекрёстка, занимающего тайл (для кластера — всего кластера); одна операция отмены. Ответ — `world.delta`; тайл без перекрёстка — ошибка `not_an_intersection`.
- `intersection.get { tile, requestId }` → `intersection.info { requestId, crosswalks, default }` — для окна перекрёстка.
- Новые коды: `highway_at_grade` (жёлтое), `not_an_intersection`. `ROAD_RULER_MAX_TILES` = 30.
- `road.setOneway` из интерфейса не вызывается (разворот — постройкой поверх); команда остаётся в протоколе для тестов.
