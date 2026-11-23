# 41. Формат ассета

## Здание
```
core.building.res_lowrise_03/
  description.json   # ИСТОЧНИК ИСТИНЫ (45)
  build/             # результат сборки, пересоздаётся
    model.glb        # LOD0..N
    albedo.png       # квантована к палитре
    emissive.png
    plinth.png
    preview.png
  asset.json         # метаданные для игры (генерируется сборкой + ручные поля)
```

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
  "modules_version": "0.3.0",
  "facades": ["n", "e", "s", "w", "roof"],
  "slope_shape": null,
  "tags": ["residential", "lowrise", "brick", "1960s"],
  "trip_profile": { "departures_per_hour": 20, "arrivals_per_hour": 5, "vehicle_types": ["car_a", "car_b"], "peaks": ["morning"] },
  "lods": [{ "node": "LOD0", "tris": 1800 }, { "node": "LOD1", "tris": 300 }, { "node": "LOD2", "tris": 12 }],
  "sockets": [{ "id": "roof_ac", "pos_px": [20, 48, 30], "tags": ["roof", "hvac"] }],
  "source": { "type": "own_photo", "author": "…", "rights": "owned" },
  "release_blocked": false,
  "palette": "core"
}
```
- Пропсы: тот же формат без `description.json` (или с упрощённым), с `subcategory` и `cull_distance_m`.
- Схемы: `packages/shared/schemas/{asset,building-description}.schema.json`.
- Если `description_hash` или версии генератора/модулей не совпадают с текущими → ассет помечается к пересборке.
