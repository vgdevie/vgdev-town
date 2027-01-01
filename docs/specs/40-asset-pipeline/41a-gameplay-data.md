# 41a. Игровые свойства ассетов: gameplay.json, справочники, наследование

ADR 0033. Баланс и свойства зданий хранятся отдельно от формы и результатов сборки; их правит студия ассетов (`41b`) и агенты.

## Три слоя ассета
| Слой | Файлы | Пишет | Студия |
|---|---|---|---|
| Форма | `description.json`, `input/` | флоу реконструкции (`48`) | читает |
| Игровые свойства | `gameplay.json`, `assets/registry/*.json` | человек в студии, агенты | правит |
| Сборка | `asset.json`, `build/`, `assets/buildings/catalog.json` | `pnpm building …` | читает |

- Изменение `gameplay.json` не меняет `description_hash` и не требует пересборки модели; пересобирается только каталог.
- Сгенерированные файлы вручную не правятся.

## Раскладка
```
assets/
  registry/
    categories.json      # дерево категорий, названия, цвет, значения по умолчанию
    tags.json            # разрешённые теги с описанием
    id-aliases.json      # старый id → новый
  buildings/<slug>/
    description.json
    input/
    gameplay.json
    asset.json           # генерируется
    build/               # генерируется
  buildings/catalog.json # генерируется: итоговые значения
packages/shared/schemas/gameplay/
  building.schema.json
  categories.schema.json
  tags.schema.json
  id-aliases.schema.json
  defs.schema.json       # общие типы: деньги, радиус, ёмкость, локализованное имя
```

## gameplay.json
```json
{
  "schema": "building-gameplay/1",
  "id": "core:building/school_large",
  "name": { "en": "Large School", "uk": "Велика школа" },
  "status": "approved",
  "category": "civic/education/school",
  "tags": ["school", "1970s"],
  "capacity": { "students": 900 },
  "workers": { "low": 10, "medium": 45, "high": 5 },
  "trip_profile": { "residents": 0, "visitors": 0, "freight": 2 },
  "influence": [
    { "kind": "service", "service": "education_school", "radius_tiles": 24, "capacity": 900 },
    { "kind": "noise", "radius_tiles": 4, "strength": 0.3 }
  ]
}
```
- `id` совпадает с `asset.json`; `<slug>` папки = часть id после `core:building/`.
- `name` — локализованные строки, обязателен `en`.
- `status`: `draft` (не в меню строительства, видно в студии), `approved`, `hidden` (не в меню, загружается в старых картах).
- `growable` — может ли здание вырасти в зоне само (`../10-world/17-zones-growth.md`), по умолчанию `true`; ручная установка доступна всегда. `income` — непустой список подходящих уровней дохода (`low`, `medium`, `high`), по умолчанию все.
- `floors` — число надземных этажей самой высокой массы.
- `residents` и `workers` — жители и работники по уровням дохода (классы жителей = уровни дохода): `{ "low": 40, "medium": 60 }`. Если `trip_profile.residents` / `jobs` не заданы в самом здании, `resolveGameplay` берёт их как сумму по уровням.
- `capacity` — места услуг (`students`, `beds`, `seats`); работники задаются в `workers`, не в `capacity`. В категориях `civic/education/school|college|university` места задаёт `capacity.students`, не `influence` и не `trip_profile.visitors` (см. [19](../10-world/19-education.md)).
- `utilities` — потребление здания при полной занятости: `power_kw`, `water_m3_day`, `waste_kg_day`. Обязательно у каждого здания напрямую или от категории. Значения категорий по умолчанию:

| Категория | кВт | Вода, м³/день | Отходы, кг/день |
|---|---:|---:|---:|
| `residential/low` (частный дом) | 10 | 1 | 10 |
| `residential/medium` | 60 | 15 | 150 |
| `residential/high` | 100 | 30 | 300 |
| `commercial/low`, `commercial/high` | 60, 500 | 5, 40 | 200, 1500 |
| `office/low`, `office/high` | 80, 600 | 5, 40 | 80, 600 |
| `industrial/light`, `industrial/heavy` | 300, 2000 | 20, 200 | 500, 3000 |
| `logistics`, `agro` | 150, 50 | 5, 60 | 400, 100 |

  Крупные здания задают своё: ориентир для жилья — 1 кВт, 0,15 м³ и 1,2 кг на жителя, но не меньше значений частного дома. У `filler/*` и `field/*` — нули.
- `supply` — что здание даёт городу: `power_kw`, `voltage` (`low`, `high`), `profile` (`constant`, `solar`, `wind`, `peak`), `storage_kwh`, `transform_kw` (подстанция), `water_m3_day`, `water_source` (`ground`, `shore`), `sewage_m3_day`, `waste_kg_day`, `landfill_t`. Правила — `../70-city/70-electricity.md` и `../70-city/71-water-waste.md`.
- `economy` — `build_cost`, `upkeep_per_day`. До появления бюджета только данные.
- `category` — ключ из `categories.json`; `tags` — только из `tags.json`.
- Хранятся только отличия от категории (см. «Наследование»). Поля, которых нет в схеме, — ошибка `GAMEPLAY_UNKNOWN_FIELD`.
- `trip_profile` — [профиль источника поездок](../20-roads-traffic/25-trip-generation.md); переехал из `description.json`, там он больше не допускается.
- `capacity`, `influence` и остальные игровые блоки v1 — только данные; механики, которые их используют, описываются в своих спеках. Новые необязательные поля добавляются без смены версии, несовместимые изменения повышают версию (изменено: старые файлы остаются валидными и миграция им не нужна).
- Порядок ключей при записи — порядок свойств схемы, отступ 2 пробела, перевод строки в конце.

## Подсказки внешнего агента
Агент с Blender предлагает параметры в необязательном блоке `gameplay` файла `notes.json` (`building-ref-notes/1`): `name`, `category`, `tags`, `floors`, `growable`, `income`, `residents`, `workers`, `visitors`, `freight`, `capacity`, `reasoning`.

- `reconstruct init` и `bundle` переносят их в черновой `gameplay.json` (`tools/catalog/suggestion.mjs`); без подсказки категория выбирается по классу здания и этажности. Утверждает значения человек.
- Неверный блок `gameplay` отбрасывается с предупреждением, остальные заметки используются.
- Неизвестные категория и теги пропускаются с предупреждением.

## categories.json
```json
{
  "schema": "building-categories/1",
  "categories": {
    "residential":      { "name": { "en": "Residential" }, "palette": 22 },
    "residential/high": { "name": { "en": "High-rise" } },
    "civic":            { "name": { "en": "Civic" }, "palette": 41 },
    "civic/education":  { "name": { "en": "Education" } },
    "civic/education/school": { "name": { "en": "School" },
                          "defaults": { "influence": [{ "kind": "service", "service": "education_school", "radius_tiles": 20 }] } }
  }
}
```
- Ключ — путь через `/`, родитель обязан существовать. Цвет — индекс палитры.
- `defaults` — частичный `gameplay.json` (без `schema`, `id`, `name`, `category`).
- Удалить категорию с зданиями нельзя (`CATEGORY_IN_USE`); переименование ключа переписывает `category` во всех `gameplay.json`.

## Наследование
- Итог = корень категории → … → категория здания → `gameplay.json`; каждый уровень — глубокое слияние.
- Объекты сливаются по ключам; скаляры заменяются; массивы `influence` сливаются по ключу (`kind`, `service`), остальные массивы заменяются целиком.
- `null` в здании удаляет унаследованное значение.
- Слияние — одна библиотека `tools/catalog/gameplay.mjs` (`resolveGameplay`), её используют сборка каталога, валидатор и студия.

## Сборка каталога
- `pnpm building:game-assets` пишет в `catalog.json` для каждого здания итоговые значения: `id`, `name`, `status`, `category`, `tags`, `footprint`, `size_px`, блоки свойств и путь превью.
- Игра наследование не вычисляет. TypeScript-типы итогового каталога генерируются из схемы.

## Id и переименование
- Отображаемое имя меняется свободно.
- Смена id: перенос папки, запись `old → new` в `id-aliases.json`, обновление ссылок в тестовых картах и шаблонах. Цепочки алиасов сворачиваются при записи.
- Загрузчики карт и сейвов разрешают id через алиасы.

## Валидация
- `asset-validator` проверяет `gameplay.json` и справочники по схемам, существование категорий и тегов, совпадение id с папкой и `asset.json`, отсутствие циклов в алиасах; коды ошибок в `42`.
- Неизвестная более новая версия `schema` — ошибка `GAMEPLAY_SCHEMA_NEWER`; миграции — `tools/catalog/migrations/<from>-<to>.mjs`.

## Подсказки для интерфейса в схеме
- `x-unit`: `tiles`, `px`, `money`, `per_month`, `people`, `ratio`.
- `x-ui`: `{ "widget": … }` — `number`, `slider` (`min`, `max`, `step` из схемы), `enum`, `tags`, `category`, `radius-on-map`, `localized-text`; без `x-ui` — виджет по типу.
- `x-group` — группа полей в форме; `x-order` — порядок при отличии от порядка свойств.
- Студия строит форму только по схеме; новое поле не требует изменения кода студии, кроме нового виджета.
