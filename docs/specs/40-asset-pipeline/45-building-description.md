# 45. Схема описания здания

Описание — небольшой JSON, понятный человеку и моддеру. Модель заполняет его, выбирая из перечислений; свободных геометрических параметров минимум.

## Структура
```json
{
  "schema": "building-description/1",
  "id": "core:building/res_lowrise_03",
  "class": { "type": "residential", "subtype": "walkup", "era": "1960s", "region_style": "eastern_europe" },
  "footprint_tiles": [2, 2],
  "masses": [
    {
      "id": "main",
      "rect_px": [0, 0, 64, 40],
      "floors": 5,
      "floor_height_px": 10,
      "ground_floor_height_px": 12,
      "setback_px": 0,
      "roof": { "type": "gable", "ridge_axis": "x", "pitch": "medium", "overhang_px": 2, "material": "roof_tile_red" }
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
      "balconies": { "module": "balcony_concrete", "floors": [2, 3, 4, 5], "bays": [1, 4] },
      "inferred": false
    },
    "n": { "copy_of": "s", "simplify": true, "inferred": true },
    "e": { "material": "brick_red", "pattern": "W W W W", "inferred": true },
    "w": { "mirror_of": "e", "inferred": true }
  },
  "details": [
    { "kind": "sign", "facade": "s", "bay": 2, "floor": 1, "texture_request": "small grocery sign, fictional name" }
  ],
  "colors": { "brick_red": [143, 76, 62] },
  "sockets": [{ "id": "roof_ac", "mass": "main", "on": "roof", "tags": ["hvac"] }],
  "confidence": { "floors": 0.95, "roof.type": 0.7, "facades.e": 0.4 },
  "source": { "type": "own_photo", "author": "…", "rights": "owned" }
}
```

## Перечисления (расширяемые данными)
- `roof.type`: `flat`, `gable`, `hip`, `shed`, `mansard`, `pyramid`, `sawtooth`.
- `pitch`: `low`, `medium`, `steep` (фиксированные уклоны, дающие высоты кратно px).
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
