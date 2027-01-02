# 24. Протокол Worker ↔ главный поток

## Главный → Worker (JSON, редко)

Команды мира ниже передаются внутри
`{ t: "world.command", worldId, command: <команда> }`, после подтверждения
`world.ready`. `worldId` — неотрицательное безопасное целое, возрастающее при
каждой инициализации в данном клиенте.

```ts
{ t: "terrain.edit", op, area, amount }
{ t: "surface.paint", rect, surface }
{ t: "water.paint", tiles, add }
{ t: "edge.override", tile, edge, wallType }
{ t: "road.preview", path, profile, startLevel, endLevel, constantHeight, join }   // ответ: preview
{ t: "road.build", path, profile, startLevel, endLevel, constantHeight, join }
{ t: "road.rulers", requestId, start, profile, startLevel, endLevel, constantHeight, join }   // ответ: road.rulers.result
{ t: "demolish.area", min, max, layer? }            // layer: upper | lower; ответ: demolish.result
{ t: "debug.marker.place", tile, kind, size }       // kind: home | work | shop | depot; size 1…4
{ t: "debug.marker.remove", tile }
{ t: "road.remove", tiles, underBridge?, triangle? }
{ t: "road.setOneway", tiles, reversed, underBridge?, triangle? }
{ t: "intersection.get", tile, requestId }         // ответ: intersection.info
{ t: "intersection.set", tile, crosswalks }        // ответ: world.delta
{ t: "blueprint.save", area, name }                 // ответ: blueprint.saved
{ t: "template.place", id, origin, rotation }
{ t: "debug.lanes", enabled, area }                 // оверлей полос
{ t: "debug.traffic", layers }                      // загрузка, маршрут выбранной машины, счётчики
{ t: "building.place", assetId, size: [w, d], origin, rotation, terrace: "none" }   // M1-12
{ t: "building.preview" | "building.commit", requestId, assetId, size: [w, d], origin, rotation, terrace: "none" }
{ t: "building.remove", tile }                                                       // M1-12
{ t: "placement.forecast", assetId, origin, rotation, requestId } // ответ: placement.forecast.result
{ t: "building.get", tile, requestId }             // ответ: building.info
{ t: "zone.set", rect: { min, max }, zone, density }                                  // C-59
{ t: "zone.clear", rect: { min, max } }                                                // C-59
{ t: "sim.speed", value }
{ t: "sim.intensity", value }
{ t: "view.update", frustum: Float32Array(24), cameraChunk: [cx, cz], cameraLocal: [x, y, z] }  // ≤ 10 раз/с
{ t: "vehicles.request" }                           // только до M5-39; затем кадры приходят сами (раздел «Воркеры»)
{ t: "origin.set", chunk: [cx, cz] }
{ t: "chunks.want", list: [[cx, cz, priority]] }       // запрос данных/генерации
{ t: "chunks.release", list: [[cx, cz]] }
{ t: "undo" } { t: "redo" }
```

`edge.override.edge` — `north | east | south | west`; `wallType` —
`auto | retaining_wall | cliff | quay`. `auto` удаляет ручную запись, после
чего тип вновь выбирается по контексту. Общую грань адресуют с любой стороны;
ядро сохраняет её по единственному каноническому владельцу ([формат чанка](../10-world/13b-world-format.md)).

`building.place`, `building.preview` и `building.commit` принимают `rotation`
как индекс четверти оборота `0…3`, как в спеке 16;
значения в градусах не принимаются.

`building.preview` проверяет размещение без изменений мира и истории;
`building.commit` повторно проверяет актуальное состояние и при успехе
создаёт здание одной операцией истории. Ответ обоих запросов —
`{ t: "building.result", worldId, requestId, action: "preview" | "commit",
result: { valid: true, baseHeight } | { valid: false, reason } }`.
При успешном подтверждении также отправляется `world.delta`. Технический
сбой сообщается через `error` с тем же `requestId`.

После 200 мс без перемещения допустимого силуэта клиент отправляет `placement.forecast`.
Ответ: `{ t: "placement.forecast.result", worldId, requestId, forecast }`.
Прогноз — `null` (нет данных), `{kind:"noRoad"}`, `{kind:"job",minutes,estimated}`,
`{kind:"workers",workers,estimated}` или `{kind:"study",students,homes,estimated}`.
Время до ближайшей вакансии — в минутах; работники и учащиеся учитываются в пределах
15 минут. `homes` — начала участков домов для подсветки; `estimated` отмечает оценку
без готового маршрута. Запрос не изменяет мир и историю. Одновременно выполняется один
запрос; смена мира, инструмента, места или поворота делает старый ответ неактуальным.

`building.get` возвращает `{ t: "building.info", worldId, requestId,
building }`. `building` — `null` на тайле без здания и вне мира (это не
ошибка), иначе `{ origin: [x, z], assetId, size: [w, d], rotation, baseHeight,
auto }`: `origin` — минимальный тайл отпечатка, `size` — размер при повороте 0,
`auto` — здание выросло в зоне. Сведения каталога Worker не повторяет.

`road.preview` и `road.build` принимают `path` из последовательных тайлов,
соседних по стороне или диагонали, и `profile` из каталога `ROAD_PROFILES`.
`startLevel` и `endLevel` — целые 0…`ROAD_MAX_LEVEL`; `constantHeight`
(bool; при `true` требуется `endLevel = startLevel`) и `join` (bool, стыковка
концов). Семантика — `21`, «Уровни…» и «Стыковка». Для совместимости
`heightMode` и `level` преобразуются так: `follow` → уровень 0 без постоянной
высоты, `hold` → постоянная высота на уровне 0, `fixed` + `level` → оба конца
на заданном уровне без постоянной высоты. Во всех трёх случаях `join: true`.

`road.rulers` возвращает `{ t: "road.rulers.result", requestId, startOk, reason?,
directions: [{ dx, dz, tiles: [{ tile, class: "flat" | "changed" | "blocked",
reason? }] }] }` — 8 направлений до `ROAD_RULER_MAX_TILES` (30 тайлов); `changed` —
участок до тайла содержит склон, рампу, насыпь, выемку, мост или
предупреждение. Недоступный конец возвращается как `blocked` и не
прерывает проверку остальных концов в границах карты.

`demolish.area` — одна атомарная операция отмены; ответ `{ t: "demolish.result",
removed: { roadPieces, buildings, props, markers, edgeOverrides } }` или
`error` с кодом. Для каждого тайла `layer: "upper"` (по умолчанию) выбирает
объекты с наибольшей верхней отметкой; `"lower"` — с наименьшей нижней.
Дорога на единственном ярусе сносится в обоих режимах. `removed.roadPieces`
считает только снесённые куски выбранного яруса. Правило ядра `TileLayer`
общее с `underBridge`, в будущем — и для ЛЭП, ЖД-мостов и монорельса.

`debug.marker.*` — метки поездок (`25`), поддерживают отмену. Область
чертежа и отладочного слоя имеет формат `TerrainEditArea`.
`debug.traffic.layers` содержит `load`, `selected_vehicle_route` и/или `counters`.

`sim.speed.value` — 0 (пауза), 1, 2 или 4. Пауза останавливает движение
и игровые часы, не накапливая время для последующего догоняющего прогона.
`sim.intensity.value` — конечный коэффициент 0…5 для городского спроса и
транзита. Ноль прекращает новые поездки, но не удаляет уже едущие машины.
Оба параметра применяются без перестройки сети и сохраняются при её
пересоздании после дорожных правок; формат сохранений не меняется.

Необязательное булево `underBridge` в
`road.remove` и `road.setOneway` выбирает нижнюю дорогу на каждом тайле;
отсутствие поля или `false` выбирает верхнюю. Если дорога одна, оба режима
выбирают её. Многотайловый кусок обрабатывается целиком.
Если на тайле на одной высоте две половины
диагоналей, `road.remove`/`road.setOneway` принимают необязательное поле
`triangle: n | e | s | w` (треугольник тайла под пальцем); без него
действие применяется к обеим половинам. `road.setOneway` не вызывается
из интерфейса: игрок разворачивает дорогу постройкой поверх.

`intersection.get` возвращает `{ t: "intersection.info", requestId,
crosswalks, default }`. `intersection.set` меняет переходы всего
перекрёстка или кластера за одну операцию отмены; тайл без перекрёстка
даёт `not_an_intersection`.

Источник кодов `preview` — `ROAD_PREVIEW_REASON_CODES` в `packages/shared`.
`short_merge_lane` и `highway_at_grade` — предупреждения, не отказы.
`highway_opposite_join` и `fog_ring_locked` валидны и для предпросмотра,
и для линейки. Worker передаёт код, UI локализует текст.

`layer.subscribe { layerId, requestId, source? }` подписывает один
информационный слой ([38](../30-rendering/38-info-layers.md)) и заменяет
прежнюю подписку; `source` — тайл `origin` выделенного здания.
`layer.unsubscribe` прекращает расчёт. Неизвестный `layerId` —
`UNSUPPORTED_MESSAGE`.

## Worker → главный

- `{ t: "layer.data", worldId, requestId, layerId, version, chunks, removed, summary }`.
  `requestId` — из подписки, `version` растёт с каждым сообщением подписки.
  Первое сообщение содержит все загруженные чанки, далее — только изменения,
  не чаще `infoLayers.updateMs`; `removed` — пары `[cx, cz]` выгруженных чанков.
  Без изменений сообщение не отправляется. Поля элемента `chunks`
  `{ cx, cz, field?, buildings?, lines? }` — transferable `ArrayBuffer`:
  `field` — `u8` на тайл построчно вдоль Z (0 — нет данных); `buildings` —
  тройки `Int32` `originX, originZ, value`; `lines` — наборы `Float32`
  `x0, y0, z0, x1, y1, z1, value`, X и Z в метрах от минимального угла чанка.
  `summary` — числа по городу для легенды, смысл задаёт слой. Главный поток
  отбрасывает ответы на заменённую подписку, старую версию и другой мир.

- `{ t: "chunk.data", worldId, cx, cz, kinds, buffers }` — transferable ArrayBuffer'ы для сборки мешей.
- `buffers[0]` содержит закодированный чанк,
  `buffers[1]` — 256-битную маску занятости зданиями (бит `z * 16 + x`,
  младший бит первым). Если версия секции зданий неизвестна, чанк всё равно
  передаётся и сохраняется, но маска отсутствует, `buildingMaskError` равен
  `unsupported_buildings_version`, а Worker сообщает одноимённую ошибку;
  меш с неизвестной занятостью не строится.
- `{ t: "world.delta", worldId, chunks: [[cx, cz, kinds]] }` — что пересобрать после изменения.
- `{ t: "world.history", worldId,
history: { canUndo, canRedo } }` сообщает доступность по фактическим стекам
  ядра после её изменения, в том числе при пустом списке изменённых чанков.
  Сообщение отправляется до данных и дельты; если состояние не изменилось,
  дополнительного сообщения нет. Отклонённая ядром команда и пустая операция
  не добавляют шагов.
  Клиент игнорирует состояние старого мира и отключает историю, пока мир не готов.
- `kinds` включает `buildings` для каждого чанка, затронутого постановкой,
  удалением и undo/redo здания; соседние меши пересобирает очередь рендера.
- `kinds` включает `zones` для каждого чанка, изменённого `zone.set`,
  `zone.clear`, постройкой дороги/появлением воды и undo/redo зон.
- Маска подавления деревьев входит в кодированный чанк (v3+) и считывается
  Mesh Worker. Изменение маски при сносе и undo/redo пересобирает `terrain`.
  Ручные пропсы хранятся в секции чанка v4; их изменения передают `props`
  для затронутых чанков. Отдельных команд удаления нет.
- `{ t: "preview", result }` — ответ инструменту: `{ status: green|yellow|red, reasons: [{ code, tiles }], pieces, terrainChanges, bridges }`; коды причин — перечисление в `packages/shared` (тексты — в UI).
- Ожидаемый отказ операции ядра приходит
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
- `road.preview` и `road.build` используют один
  детерминированный планировщик. При неизменном мире и одинаковой команде
  постройка применяет показанные куски, включая пересчитанные примыкания;
  при постройке план проверяется заново по текущему состоянию. Элементы
  `pieces` содержат `id`, глобальные тайлы `x`/`z`, `rotMirror`, `baseHeight`,
  `flags`, `regionalId`, `overridesIndex`. План включает правки рельефа
  (`terrainChanges`) и мосты (`bridges`), если они нужны.
- `{ t: "blueprint.saved", id }`.
- `{ t: "debug.lanes.data", buffers }`, `{ t: "debug.traffic.data", data }` — отладочные данные.
  `debug.traffic.data.data` типизирован: загрузка полос, счётчики ядра,
  источники/цели/ворота, `unlinkedBuildings` (центры зданий без связи с сетью,
  в тайлах) и данные выбранной машины. Запрос
  `{ t: "debug.traffic", layers, vehicleId? }` принимает десятичную строку
  стабильного ID для выбора маршрута; устаревший или неизвестный ID даёт
  `selectedVehicle: null` или `route: null`.
- Ещё не реализованные дорожные команды проверяются Worker и отвечают ошибкой
  `code: "not_implemented"`; некорректные поля — `UNSUPPORTED_MESSAGE`.
- Кадры машин: двойная буферизация, `[tick, count] + count ×
[x,y,z,yaw,pitch,type]` относительно `origin`. Размер одной записи задан
  `GAME_CONSTANTS.traffic.vehicleFrameComponents`.
- Сообщение `vehicles.frame` содержит `tick`, `count`, `buffer`, `vehicleIds` и
  `gameTimeSeconds` — авторитетные часы ядра в диапазоне
  `[0, GAME_DAY_SECONDS)`. Бинарный `buffer` содержит только
  `count × [x,y,z,yaw,pitch,type]`; часы не вычисляются по времени браузера.
  `vehicleIds` — отдельный transferable `BigUint64Array`, индексно выровненный
  с записями `buffer`; ID создаётся при появлении машины и сохраняется до её удаления.
- M5-01 экспортирует WASM-класс `WasmTrafficSimulation`: конструктор принимает
  сериализованный `LaneGraph` и seed, `advance` выполняет фиксированные тики,
  `setActiveRegions` задаёт регионы активной зоны, `frame(alpha)` возвращает
  интерполированный `Float64Array` в формате кадра выше. Для отправки через
  Worker подходит существующий контракт `vehicles.frame`.
- На сгенерированной карте `view.update` задаёт активную зону транзита,
  но не запрашивает кадр. `vehicles.request` возвращает один интерполированный
  `vehicles.frame` для последней области вида; первый запрос идёт после
  `view.update`. Запросы следуют циклу рендера, не чаще одного на отрисованный
  кадр и не более одного в полёте: медленный Worker не накапливает очередь.
  Плоский мир без трафика возвращает пустой кадр. Плоскости вида
  передаются относительно последнего `origin.set` в порядке near, far,
  left, right, top, bottom; `cameraLocal` содержит точку фокуса относительно
  `cameraChunk` по X/Z и её высоту по Y. Worker берёт регионы под
  ортографическим видом плюс одно кольцо и выполняет накопившиеся
  фиксированные тики при запросе кадра; между тиками выдаёт интерполяцию
  по остатку аккумулятора времени. После сдвига origin клиент использует
  `system.ping` как барьер: до pong не запрашивает и не принимает кадры.
- На дальнем зуме (`traffic.vehicleRender.sparseUpdateViewHeightMeters`,
  560 м высоты вида, у предела отдаления) клиент обновляет матрицы, GPU-буферы и границы групп
  машин из полученных кадров не чаще раза в 100 мс. Выбор машины использует
  тот же кадр, что и рендер. При приближении частота восстанавливается
  с гистерезисом 10%; первый кадр после сдвига origin применяется сразу.
  Частота запросов к Worker, шаг ядра и обновление игровых часов не меняются.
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
  чанки B-02; необязательное поле `trafficState` передаётся вместе с источником
  и содержит `traffic.bin` как `ArrayBuffer`. При запросе `world.export`
  ответ включает `trafficState` рядом с изменёнными чанками.
  Совпадение magic, версии и хэша сети восстанавливает микро и мезо;
  несовпадение либо неизвестная версия записывает причину в лог и stats,
  после чего выполняется тёплый старт M5-49.
  Сбой Worker сохраняет явную потерю состояния. Ошибки, относящиеся к миру,
  содержат `worldId`.
- Население (`18`) включается вместе с ростом зон: `source.growth` принимает
  необязательный `cityState` — `city.bin` (`13b`) как `ArrayBuffer`. Если файл
  неизвестен или повреждён, `world.ready` содержит `cityFileRejected: true`.
  Ответ `world.export` включает `city`. Изменившиеся итоги города воркер
  присылает сам: `{ t: "city.summary", worldId, population,
  freeHousing: [low, medium, high], demand? }`, числа целые. В `demand` — оценка
  `rating`, безработные `unemployed`, вакансии `freeJobs` и пригодные для заселения
  места `eligible` по доходу, сглаженный спрос `values`, потребность `needed`
  и предложение `supplied` для пяти типов зон в порядке из `18`. Расчёт идёт после кадра
  транспорта порциями в пределах `POPULATION_BUDGET_MS`.
- `surface.paint`: `rect: { min: [x,z], max: [x,z] }` включительно, размер по каждой оси не больше максимальной кисти рельефа; `surface` — целый код 0…5 из 10. Дороги, здания и вода пропускаются. Один тап с изменениями — один шаг истории. Дельта `terrain` включает соседей для переходов, в том числе по диагонали.
- `terrain.edit`, `undo` и `redo` выполняются в `sim-core` (M1-02) и не
  требуют резидентности области: склон распространяется через любые чанки
  внутри карты. Ответ — `chunk.data` только для резидентных у клиента
  изменённых чанков и один `world.delta` со всеми изменёнными чанками.
  Область вне карты даёт `CHUNK_OUTSIDE_WORLD`, сбой источника —
  `CHUNK_SOURCE_FAILED` без частичных изменений.

## Воркеры (ADR 0031)
| Воркер | Отвечает за | Не делает |
|---|---|---|
| **Мир** (`sim-worker`) | чанки, правки, отмена, валидация, построение графа полос по регионам | не тикает трафик |
| **Трафик** (`traffic-worker`) | симуляция на собственном таймере (`23`), поездки, маршруты, кадры машин, диагностика трафика | не генерирует чанки и не читает мир напрямую |
- **Граф — изменениями.** После любого изменения сети воркер мира отправляет воркеру трафика `graph.delta { revision, regions: [{ region, lanes, nextLanes, lateralLanes, maneuvers, portals, conflictZones }], removedRegions }` — бинарные массивы (SoA), transferable, только изменившиеся регионы. Полосы имеют стабильные id; воркер трафика применяет изменение атомарно между тиками, **сохраняет машины** на уцелевших полосах, перестраивает маршруты затронутых машин, а машины на удалённых полосах снимает со счётчиком `removed_lane_agents`. Пересоздавать симуляцию при изменении сети запрещено.
- **Метки, ворота, участки и активная область** приходят в воркер трафика отдельными сообщениями: `trips.sites`, `trips.gates`, `traffic.view { microRegions, loadedRegions }`, `traffic.controls { scale, intensity }`.
- **Кадры машин** воркер трафика отправляет сам: `vehicles.frame { tick, count, gameTimeSeconds, buffer, vehicleIds, stats }` (контракт кадра прежний, плюс `stats`). Главный поток больше не запрашивает кадры.
- **Связь воркеров** — через `MessageChannel`, переданный главным потоком при инициализации; главный поток не пересылает граф через себя.
- **События** обоих воркеров (`worker.event { worker, kind, startedAt, durationMs, details }`): пачка чанков, пересборка графа региона, применение изменения графа, смена микрозоны, `traffic.lag`. Главный поток пишет их в запись производительности.
- После `world.ready` обычного сгенерированного мира воркер публикует диагностические события `worker.event` вида `load_phase`: общее время `world_create` и вложенные фазы `world_source`, `world_regional_highways`, а по мере применимости — `world_saved_chunks`, `world_trip_markers`, `world_growth_catalog`, `world_population`. События не управляют готовностью и не изменяют мир.
- При `world.init` с `profileTrafficLoad: true` воркер мира публикует `worker.event { kind: "load_phase", worker: "world", atMs, phase, durationMs }`. Клиент сообщает `load.commands-complete` после команд тестового города (воркер публикует итоговый список меток) и `load.mesh-applied { durationMs }` после стартовых чанков. До первого запроса машин нужны только видимые чанки и их ореол данных для воды. Кольца предзагрузки и фоновое сканирование мини-карты запускаются после первого `vehicles.frame`.
  - До `load.commands-complete` воркер мира копит команды `road.build` тестового города и строит их одним пакетом: общий контекст планировщика, одна выдача изменённых чанков и одна отметка «сеть изменилась». Каждая дорога остаётся отдельной записью истории. Отклонённая дорога прерывает оставшийся пакет с `COMMAND_REJECTED`. Формат команд не меняется.
  - Сеть трафика строится сразу после выдачи первой порции чанков (`setTimeout(0)` после `chunks.want`), пока клиент строит их меши; первый `vehicles.request` пересобирает сеть, только если она снова изменилась. Пересборка при загрузке — одна.
  - Клиент запускает воркер мешей до создания мира, чтобы модуль и WASM загрузились во время команд. За экраном загрузки следующий чанк отправляется в воркер мешей сразу по готовности предыдущего, до применения его меша, а не раз в кадр.
