# 45. Схема описания здания

Этот контракт описывает схему v1 и её валидацию. [Размещение в мире](../10-world/16-buildings-layer.md) — отдельный контракт.

Описание — небольшой JSON, понятный человеку и моддеру. Модель заполняет его, выбирая из перечислений; свободных геометрических параметров минимум.

## Структура

```json
{
  "schema": "building-description/1",
  "id": "core:building/res_lowrise_03",
  "class": {
    "type": "residential",
    "subtype": "walkup",
    "era": "1960s",
    "region_style": "eastern_europe"
  },
  "footprint_tiles": [2, 2],
  "masses": [
    {
      "id": "main",
      "rect_px": [0, 0, 64, 40],
      "floors": 5,
      "floor_height_px": 10,
      "ground_floor_height_px": 12,
      "setback_px": 0,
      "roof": {
        "type": "gable",
        "ridge_axis": "x",
        "pitch": "medium",
        "overhang_px": 2,
        "material": "roof_tile_red"
      }
    }
  ],
  "facades": {
    "s": {
      "material": "brick_red",
      "bay_width_px": 10,
      "pattern": "W W D W W W",
      "ground_floor": { "kind": "entrance", "pattern": "W W D W W W" },
      "window_module": "win_1960_double",
      "door_module": "door_entrance_metal",
      "cornice": "cornice_simple",
      "balconies": {
        "module": "balcony_concrete",
        "floors": [2, 3, 4, 5],
        "bays": [1, 4]
      },
      "inferred": false
    },
    "n": { "copy_of": "s", "simplify": true, "inferred": true },
    "e": { "material": "brick_red", "pattern": "W W W W", "inferred": true },
    "w": { "mirror_of": "e", "inferred": true }
  },
  "details": [
    {
      "kind": "sign",
      "facade": "s",
      "bay": 2,
      "floor": 1,
      "texture_request": "small grocery sign, fictional name"
    }
  ],
  "colors": {
    "brick_red": { "sample": "s1" },
    "roof_tile_red": { "palette": 37 }
  },
  "sockets": [
    { "id": "roof_ac", "mass": "main", "on": "roof", "tags": ["hvac"] }
  ],
  "confidence": { "floors": 0.95, "roof.type": 0.7, "facades.e": 0.4 }
}
```

## Перечисления (расширяемые данными)

- `roof.type`: `flat`, `gable`, `hip`, `shed`, `mansard`, `pyramid`, `sawtooth`.
- `pitch`: `low`, `medium`, `steep`; отношения подъёма к горизонтальному пробегу
  — 1:4, 1:2 и 1:1. Подъём округляется до ближайшего px, минимум 1 px (ADR 0025).
- `masses[].shape` (опц.): `box` (по умолчанию), `cyl8` (восьмигранник), `cyl12` — для башен.
- `ground_floor.kind`: `plain`, `entrance`, `shopfront`, `garage`, `arcade`.
- Модули и материалы — ID из библиотеки (`47`).

## Правила (проверяет `building.validate_description`)

- Все размеры кратны 1 px; footprint — целые тайлы; массы внутри footprint.
- `floor_height_px ∈ {10, 12, 14}`; `bay_width_px ∈ [8, 12]`.
- Длина фасада = сумма пролётов в `pattern` (± допуск на простенки по краям — заполняется генератором).
- Все 4 фасада заданы (напрямую, `copy_of` или `mirror_of`).
- `colors` — только из `img.sample_colors` или палитры, не придуманные.
- `confidence` < 0,5 → поле подсвечивается в галерее.

## Правила v1 (C-01)

### Общее

- Неизвестное поле верхнего уровня или внутри известного объекта — ошибка (`additionalProperties: false`), кроме `x_*` (расширения модов, игнорируются).
- `id` — грамматика `01` (Q53).
- Ссылки на модули и материалы (`window_module`, `material`, …) в C-01 проверяются **только синтаксически** (`[a-z0-9_]+`, допускается `namespace:`); существование в библиотеке — валидатор `42` в M7 (Q54).

### Массы (Q57)

- `rect_px = [x, z, ширина, глубина]` в пикселях от минимального угла footprint при `rotation = 0`; X — на восток, Z — на север. Масса целиком внутри footprint (`footprint_tiles × 32`), ширина и глубина ≥ 8.
- `floors` 1…60; `floor_height_px` ∈ {10, 12, 14}; `ground_floor_height_px` ∈ {10, 12, 14, 16} (по умолчанию = `floor_height_px`); `setback_px` 0…min(ширина, глубина)/2.
- `id` массы уникален, `[a-z0-9_]+`.
- Крыша — обязательные поля по типу:
  | `roof.type`                 | обязательно                                     | допустимо         |
  | --------------------------- | ----------------------------------------------- | ----------------- |
  | `flat`                      | `material`                                      | `parapet_px` 0…4  |
  | `gable`                     | `material`, `ridge_axis` (`x`/`z`), `pitch`     | `overhang_px` 0…4 |
  | `shed`                      | `material`, `slope_dir` (`n/e/s/w`), `pitch`    | `overhang_px`     |
  | `hip`, `pyramid`, `mansard` | `material`, `pitch`                             | `overhang_px`     |
  | `sawtooth`                  | `material`, `ridge_axis`, `pitch`, `count` 2…12 | —                 |
- Для `sawtooth` нужен минимум 1 px ширины на зубец: `count` не больше глубины
  массы при `ridge_axis: "x"` и ширины при `ridge_axis: "z"`. Нарушение —
  `INVALID_ROOF` на поле `count`.
- `setback_px` симметрично уменьшает контур верха массы; значение 0 сохраняет
  вертикальные стены (ADR 0025).

### Фасады (Q46, Q58)

- Ключи `n/e/s/w` — стороны здания при `rotation = 0`. Фасад описывает **все наружные стены масс с этой ориентацией**, кроме масс, переопределивших эту сторону; раскладку по массам делает генератор (C-02), валидатор проверяет длину по самой длинной такой стене.
- `masses[].facades` (необязательно, хотя бы одна сторона) переопределяет фасад отдельной массы. Те же поля и правила; длина проверяется по стене этой массы (`n/s` — ширина, `e/w` — глубина). `copy_of`/`mirror_of` внутри массы ссылаются на сторону этой массы, а если масса её не задала — на фасад здания; цель должна быть задана напрямую.
- `pattern` — токены через пробел: `W` окно, `D` дверь, `S` витрина, `G` ворота гаража, `B` глухой пролёт, `A` арка; повтор `TOKEN*N` (N 1…64); ширина пролёта `TOKEN@px` (1…64, по умолчанию `bay_width_px`), вместе — `TOKEN@px*N`. Пример: `"B@4 C*5 B@4"`.
- `modules` — словарь «заглавная буква → ID модуля». Буквы из него можно использовать в `pattern`; для `W/D/S/G/A` он имеет приоритет над `window_module`/`door_module` и модулями по умолчанию.
- `bay_width_px` — 8…12, необязателен (по умолчанию 10).
- **Правило длины:** `Σw ≤ L` и `L − Σw < bay_width`, где `Σw` — сумма ширин пролётов, `L` — длина стены в px. Остаток делится на простенки по краям генератором.
- `ground_floor.pattern` — та же грамматика и то же правило длины; по умолчанию = `pattern`.
- `ground_floor.recess_px` (1…8) смещает плоскость первого этажа внутрь от
  основного фасада. `belt_height_px` (1…8) оставляет верхнюю полосу первого
  этажа в исходной плоскости; её фасадная фактура остаётся из описания фасада.
- `ground_floor.pilasters` задаёт отдельные повторяющиеся опоры: `material`
  ссылается на ключ в `colors`, `width_px` и `projection_px` — целые 1…8 px
  (выступ за основную плоскость фасада), `spacing_px` — целый шаг между
  опорами. Первый пилон начинается от края фасада; ширина должна быть меньше
  шага. Пояс требует `recess_px`; пилоны требуют также `belt_height_px`.
- `balconies.floors` — номера этажей 2…`floors`; `bays` — номера пролётов 1…n.
- Стена короче самой длинной стены своей стороны показывает центральную часть `pattern`: столько пролётов, сколько помещается, взятых симметрично от середины.
- `copy_of` и `mirror_of` — взаимоисключающие; ссылаются только на фасад, заданный напрямую (без `copy_of`/`mirror_of`) — цепочек и циклов нет. `simplify` (bool) допустим только вместе с `copy_of`. `inferred` (bool) — у любого фасада. Все 4 фасада обязательны.

### Детали, сокеты, confidence (Q59–Q61)

- `details[].kind` v1: `sign` (`facade`, `bay`, `floor`, `texture_request` ≤ 200 символов), `awning` (`facade`, `bays[]`, `floor`, `material`, необязательно `mass` — только эта масса), `roof_unit` (`mass`, `rect_px = [x, z, ширина, глубина]` в px участка, `height_px` 1…8; масса с плоской крышей, прямоугольник внутри массы). Номера: `bay` с 1 (при `awning.mass` — пролёты фасада этой массы), `floor` 1 = первый этаж. Соседние пролёты козырька образуют один сплошной козырёк. Другие `kind` — ошибка; остальные детали — через сокеты.
- `sockets[].on` ∈ {`roof`, `facade_n`, `facade_e`, `facade_s`, `facade_w`, `ground`}; `id` уникален; `mass` существует; `tags` — `[a-z0-9_]+`, ≤ 8 штук.
- `confidence` — объект «путь → число 0…1»; путь — точечная нотация по полям описания (`roof.type`, `facades.e`, `masses.main.floors`). Путь к несуществующему полю — **предупреждение**, не ошибка.

### Участок (lot)

Необязательная секция `lot` описывает территорию внутри footprint: покрытия и пропсы. Без `lot` здание собирается как раньше.

```json
"lot": {
  "ground": "grass",
  "surfaces": [
    { "material": "paving", "rect_px": [8, 0, 120, 96] },
    { "material": "asphalt", "rect_px": [32, 0, 96, 32] }
  ],
  "props": [
    { "id": "front_cars", "kind": "parking", "cells": [5, 2, 11, 2], "vehicle_class": "car", "aisle": "s", "occupancy": 0.7 },
    { "id": "alley_1", "kind": "tree", "cell": [1, 14] },
    { "id": "bench_1", "kind": "prop", "asset": "core:prop/bench_wood", "cell": [2, 14], "heading": "s" }
  ]
}
```

- `ground` — материал всей плиты участка; `surfaces[]` (≤ 32) накладываются по порядку, последний сверху. `rect_px` — в координатах масс, целиком внутри footprint. Материалы `ground` и `surfaces[].material` обязаны иметь запись в `colors`.
- Плита участка высотой 1 px (`building.lotPadHeightPixels`) есть во всех LOD; под массами она вырезается.
- `props[]` (≤ 64) стоят на подсетке 4×4 клетки на тайл (клетка 8 px, `building.lotCellsPerTile`). `id` уникален. Пропсы не пересекают массы и друг друга и лежат внутри footprint.
- `kind: "tree"`: `cell = [x, z]`. Прежнее процедурное дерево, без ссылки на каталог.
- `kind: "prop"`: `asset` — ID из [встроенного каталога](43-prop-catalog.md#встроенный-каталог-участка);
  `heading` ∈ {`n`, `e`, `s`, `w`} (по умолчанию `n`). `cell = [x, z]` —
  минимальный угол прямоугольника на подсетке после поворота. При `e` и `w`
  ширина и глубина меняются местами. Модель ставится по центру прямоугольника.
- `kind: "parking"` — плейсхолдер парковки: `cells = [x, z, ширина, глубина]`, `vehicle_class` ∈ {`car`, `truck`, `bus`}, `aisle` ∈ {`n`, `e`, `s`, `w`} — сторона проезда, `occupancy` 0…1 (по умолчанию `building.defaultParkingOccupancy`). Место занимает `parkingCarStallCells` / `parkingTruckStallCells` / `parkingBusStallCells` клеток (ширина × длина). Длина прямоугольника поперёк проезда равна длине места, ширина кратна ширине места. Машины стоят носом от проезда. Разметка мест (`parkingMarkingWidthPixels`, цвет палитры `parkingMarkingPaletteIndex`) рисуется в плите.
- Въезд на парковку: сторона `aisle` прямоугольника парковки лежит на границе footprint, либо полоса шириной в одну клетку вдоль этой стороны целиком проезжая и по проезжим пикселям связана с границей footprint (4-связность). Проезжий пиксель — верхний материал участка (`ground`, затем `surfaces` по порядку) с видом покрытия «асфальт» (не `grass`/`lawn`/`turf` и не `pav`/`tile`/`stone`/`brick`/`plaza` в id), не под массой и не под пропсом; сама парковка и другие парковки проезд не продолжают.
- Нарушения — `INVALID_LOT`.
- Сборка пишет `lot_props.json`: деревья (`pos_px`), парковки с местами (`pos_px`, `heading`) и, если есть, `props` (`id`, `asset`, `pos_px`, `heading`). Пропсы не запекаются в GLB. Машины на местах выбирает `fillParking(parking, seed)`: занятость и модель зависят только от seed. Seed размещённого здания — `parkingSeed(worldSeed, origin)`, где `worldSeed` — младшие 32 бита u64 seed мира. CLI: `building fill-parking <lot_props.json> --seed <uint32>`; превью — `pnpm render views … --seed <uint32>` (по умолчанию 1).

### Источник

Источник изображения не является обязательным метаданным флоу импорта.
Поле `source` в описании необязательное и не валидируется. Если оно передано,
значение сохраняется без проверки происхождения, прав или формата.

### Цвета и доказательства (Q47)

- В описании цвет **не записывается числом**: `{ "sample": "<id>" }` (образец с фото) или `{ "palette": <индекс> }`.
- Образцы — в отдельном файле `<asset>/evidence.json`:
  ```json
  {
    "schema": "building-evidence/1",
    "images": { "ref1": { "path": "refs/front.jpg", "sha256": "…" } },
    "samples": {
      "s1": {
        "image": "ref1",
        "px": [412, 233],
        "radius": 3,
        "rgb": [143, 76, 62]
      }
    }
  }
  ```
- Валидатор: каждый `sample` существует; каждая палитра-ссылка — валидный индекс палитры; если изображение доступно и `sha256` совпадает — пересчитывает среднее по кругу `radius` и сравнивает с `rgb` (допуск ±2 на канал). Изображения нет — предупреждение, не ошибка (изображения могут не храниться в репозитории по правам).
- В core-палитре индексы 112–119 образуют рампу кирпича, 120–127 — рампу
  стекла; существующие индексы 0–111 остаются стабильными.

### CLI (Q56)

- `building validate-description <файл…|->`; `-` — stdin.
- По умолчанию — текст для человека; `--json` — `[{ "file", "ok", "errors": [{ "code", "path", "message" }], "warnings": [...] }]`, `path` — JSON Pointer.
- Коды выхода: `0` — все валидны (предупреждения допустимы), `1` — есть ошибки в описаниях, `2` — ошибка аргументов или чтения.
- Коды ошибок — перечисление в `packages/shared` (стабильные строки).

### Источник геометрии и запечённые фасады (ADR 0029)
- Необязательное поле верхнего уровня `geometry`:
  - отсутствует или `{ "source": "description" }` — как раньше: массы, крыши и фасады из описания;
  - `{ "source": "model", "model": "input/visual.glb" }` — маршрут «модель» (`49`): `masses`, `facades`, `details` не указываются (их наличие — ошибка `GEOMETRY_SOURCE_CONFLICT`); `lot`, `sockets`, `trip_profile`, `colors` для участка и `source` — как обычно; footprint — из пакета.
- Фасад массы может быть `{ "source": "baked" }` вместо раскладки модулей (`49`, «Запечённые фасады»); допустим только в режиме по форме при наличии `visual.glb` в пакете. Поля `pattern`, `window_module`, `ground_floor` у такого фасада запрещены; `copy_of`/`mirror_of` на запечённый фасад запрещены.
