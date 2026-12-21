# 41. Формат ассета

## Здание
```
core.building.res_lowrise_03/
  description.json   # ИСТОЧНИК ИСТИНЫ (45)
  build/             # результат сборки, пересоздаётся
    model.glb        # LOD0..N
    albedo.png       # квантована к палитре
    emissive.png
    lod1_facade.png  # фасадная текстура LOD1, ¼ разрешения albedo.png
    facade_atlas.json
    plinth.png
    preview.png
  asset.json         # метаданные для игры (генерируется сборкой + ручные поля)
```
- В `model.glb` сцена по умолчанию содержит только LOD0; `LOD1`/`LOD2`
  связываются через `MSFT_lod`. Габариты и сокеты доступны в `extras` корневого
  узла для загрузчиков, которым нужны данные до появления полного `asset.json`.

## asset.json
```json
{
  "id": "core:building/res_lowrise_03",
  "version": 1,
  "category": "building",
  "footprint_tiles": [2, 2],
  "size_px": [64, 48, 64],
  "description_hash": "…",
  "generator_version": "0.3.0",
  "modules_version": "0.4.0",
  "facades": ["n", "e", "s", "w", "roof"],
  "slope_shape": null,
  "tags": ["residential", "lowrise", "brick", "1960s"],
  "trip_profile": { "residents": 40, "jobs": 0, "visitors": 0, "freight": 0, "vehicle_mix": { "car_a": 0.6, "car_b": 0.4 } },
  "lods": [
    { "node": "LOD0", "tris": 1800, "meshes": 9, "materials": 2, "textures": { "albedo": [512, 256], "emissive": [512, 256] } },
    { "node": "LOD1", "tris": 220, "meshes": 2, "materials": 2, "textures": { "facade": [128, 64] } },
    { "node": "LOD2", "tris": 36, "meshes": 1, "materials": 1, "textures": {} }
  ],
  "lot_props": [{ "prop": "core:prop/tree_birch", "far": "silhouette" }],
  "sockets": [{ "id": "roof_ac", "pos_px": [20, 48, 30], "tags": ["roof", "hvac"] }],
  "palette": "core"
}
```
- Пропсы: тот же формат без `description.json` (или с упрощённым), с `subcategory` и `cull_distance_m`.
- Схемы: `packages/shared/schemas/{asset,building-description}.schema.json`.
- `trip_profile` — [профиль источника поездок](../20-roads-traffic/25-trip-generation.md); источник — `gameplay.json` ([41a](41a-gameplay-data.md)), в `asset.json` копируется итоговое значение.
- Игровые свойства, категория, теги, имя и статус — в `gameplay.json` и справочниках `assets/registry/` ([41a](41a-gameplay-data.md)); правятся в [студии ассетов](41b-asset-studio.md).
- `footprint_tiles` — только прямоугольник `[w, d]` (Q63), от 1 до 20 целых тайлов на сторону; экземпляр в мире — `../10-world/16-buildings-layer.md`.
- Если `description_hash` или версии генератора/модулей не совпадают с текущими → ассет помечается к пересборке.

## Уровни детализации в `asset.json`
- `lods` пишет сборка (`46`): для каждого уровня — треугольники, меши, материалы и размеры текстур. Значения считаются по фактическому содержимому `model.glb`, а не оцениваются.
- `lod1_facade.png` — уменьшенный вчетверо фасадный атлас, квантованный к core-палитре; крыши и плиты LOD1 используют цвет вершин без текстуры.
- `lot_props` — пропсы участка из `lot_props.json` с видом их дальнего представления по каталогу (`silhouette` для пропсов и деревьев, `lod1_instances` для машин на парковке; `null`, если его нет).
- Здание из маршрута «модель» (`49`) имеет тот же состав файлов и `asset.json`; поле `geometry_source: "model" | "description"` в `asset.json` указывает происхождение геометрии.
