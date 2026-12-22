# 43. Каталог пропсов и зданий

- Индекс `assets/catalog.json`: ID, категория, теги, путь, эмбеддинг превью.
- **Пропсы:** перед генерацией — поиск по тегам и эмбеддингам, при совпадении переиспользовать; в здании выносить в сокеты.
- **Здания:** перед добавлением — поиск похожих; если похожее есть → предложить **вариант** существующего (другие материалы/цвета/этажность в описании), а не новый ассет.
- Дубликат выше порога → отклонить с указанием похожего ID.
- Пороги подбираются в M7 (`52`).
- ID с пространствами имён; конфликт при загрузке — ошибка.
- `catalog.add` вызывается только после ручного утверждения в галерее.

## Встроенный каталог участка

- [Модели пропсов](../../../assets/props/catalog.mts) имеют стабильные ID
  `core:prop/<имя>`, группу (`nature` или `yard`), категорию и габариты
  на подсетке 4×4. Группа `nature` включает деревья, кусты, травы, цветы и
  валуны; `yard` — дворовый декор, оборудование площадок, крыш и промзон.
- Оба LOD задаются в пикселях относительно одного центра основания.
  В LOD1 каждый проп сохраняет характерную форму и использует меньше
  треугольников. Цвета — из core-палитры. Из LOD1 игра запекает
  [силуэт LOD2](../30-rendering/35-props-system.md#дальние-силуэты) в общий
  атлас; новая модель обязана давать непустой силуэт и проходить тест атласа,
  иначе она нарушает [бюджет дальнего зума](../50-quality/50-perf-budgets.md#дальний-зум).
- [Описание участка](45-building-description.md#участок-lot) и
  [сокеты крыши](45-building-description.md#детали-сокеты-confidence-q59q61)
  ссылаются на ID.
  Фильтрация природных моделей по группе и категории не зависит от зданий.
  Кисть, случайное и одиночное размещение на карте не реализованы.

### Декоративные модели Blender

К имени из таблицы добавляется префикс `core:prop/`.

| Набор | Имена |
|---|---|
| Кондиционеры | `roof_ac_compact`, `roof_ac_twin`, `roof_ac_tower` |
| Антенны | `roof_antenna_yagi`, `roof_antenna_dish`, `roof_antenna_cellular` |
| Шпили с красным ночным огнём | `roof_spire_needle`, `roof_spire_lattice` |
| Бассейны | `pool_rectangular`, `pool_round`, `pool_lap` |
| Ограждения | `fence_concrete`, `fence_mesh`, `fence_hedge` |
| Чёрный дым (только точки выброса, без труб) | `industrial_smoke_low`, `industrial_smoke_medium`, `industrial_smoke_high` |
| Пар | `industrial_steam_low`, `industrial_steam_medium`, `industrial_steam_high` |
| Чиллеры | `industrial_chiller_twin`, `industrial_chiller_quad` |
| Мусорные контейнеры | `industrial_dumpster_lidded`, `industrial_dumpster_skip` |
| Морские контейнеры | `shipping_container_red`, `shipping_container_blue`, `shipping_container_green`, `shipping_container_sand` |
| Топливные бочки | `fuel_barrel`, `fuel_barrel_pallet` |

К крышам можно крепить кондиционеры, антенны, шпили, чиллеры и точки дыма
и пара. Остальные модели предназначены для участка. Все модели доступны
в [витрине описания](../../../tools/building-description/fixtures/decorative-props.json).

В [decorations.blend](../../../assets/props/decorations.blend) модели LOD0
и точки выброса дыма помечены как коллекции-ассеты; рядом разложены LOD1
моделей с геометрией. Источник геометрии —
[скрипт Blender](../../../tools/blender/scripts/decorative_props.py).
`pnpm blender props` обновляет игровую геометрию, а
`pnpm blender props --blend` также пересобирает редактируемую сцену.
