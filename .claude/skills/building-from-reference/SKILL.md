---
name: building-from-reference
description: Рецепт сборки здания по референсу (MVP спеки 48) — строитель, отдельный критик, бюджеты LOD, галерея.
---

Флоу: [48](../../../docs/specs/40-asset-pipeline/48-reconstruction-flow.md#минимальный-пайплайн-mvp-2026-12-15).
Роль: [builder](../../../docs/agents/builder.md). Схема описания: [45](../../../docs/specs/40-asset-pipeline/45-building-description.md).
Уровни детализации: [ADR 0026](../../../docs/decisions/0026-building-three-lods.md).

## Жёсткие правила

- Менять **только** `workspace/buildings/<id>/desc_vN.json` и evidence
  (`evidence*.json`, только семплером шага 3, вручную не писать). Код, схему,
  генератор, библиотеку модулей (`47`) и палитру — **никогда**, даже если
  кажется, что исправление в одну строку.
- Чего нельзя выразить описанием — записать `schema_gap` с обходным решением
  (шаг 8) и собирать дальше с обходом.
- Не читать готовые описания этого же здания в `assets/buildings/` и его
  пример в `examples/<id>.md`: реконструкция идёт только по референсу.
- Источник и права не запрашивать, не проверять и не требовать.
- Цвета — только образцы шага 3 или индекс палитры; RGB вручную не
  писать. Размеры — подсчётом этажей и пролётов, скрытые стороны — `inferred`.
- Все команды — `pnpm --silent building … --json`: в stdout ровно один JSON;
  при `ok: false` читать `errors[].code`/`path`, не stderr.

## Шаги

### Планы участка и крыши в ZIP

При каждом импорте ZIP до первой сборки проверь содержимое самого архива и
`bundle.files` / `bundle.warnings` из `init` и переданные отдельно файлы.
Планы могут называться `lot.json`, `lot_top.png`, `roof-props.json` или иначе.
Если импортёр пометил файл как `ignored`, это не означает, что плана нет:
прочитай его непосредственно из архива или отдельно переданного файла, а
изображение плана открой. При наличии плана обязательно перенеси участок и
крышные пропсы в `desc_vN.json` до `step`, даже если валидатор принимает
описание без них. Сверь назначения дополнительных файлов с handoff автора;
неизвестный файл не считай автоматически импортированным.

По [схеме участка](../../../docs/specs/40-asset-pipeline/45-building-description.md#участок-lot)
сопоставь покрытие и прямоугольники с `lot.ground`, `lot.surfaces` и `colors`,
парковки и другие объекты — с `lot.props`, входы — с поддерживаемыми сокетами.
Не копируй `lot.json` целиком: его поля и цвета могут отличаться от схемы
описания. Сохраняй координаты, ориентацию и размеры в пределах footprint,
проверяй пересечения и доступность въездов; цвета — образцы или индексы
палитры. Если элемент нельзя выразить, зафиксируй `schema_gap` и действуй по
правилам его приоритета. До передачи человеку сравни рендер участка и выходные
данные пропсов с планом; успешная проверка LOD не доказывает наличие участка.
Для `roof-props.json` перенеси каждый объект в `sockets[]`: `id`, `mass`,
`on: "roof"`, обязательный `tags` (например, `[]`) и `prop` с `asset`,
`at_px`, а также `heading` и `height_px`, если указаны в плане. Например, запись плана
`{"id":"ac1","mass":"main","asset":"core:prop/roof_ac_compact","at_px":[16,24]}`
становится сокетом
`{"id":"ac1","mass":"main","on":"roof","tags":[],"prop":{"asset":"core:prop/roof_ac_compact","at_px":[16,24]}}`.
Проверь соответствие имён масс модели, положение на крыше,
пересечения и доступность дальнего представления. После сборки сравни
`build/vN/lot_props.json` и рендер крыши с планом, чтобы убедиться, что все
пропсы присутствуют и не дублируют геометрию модели. Если плана нет, не
выдумывай его наличие.

### Маршрут «модель»

Для проверенного пакета Blender используйте `reconstruct init <id> --bundle
<zip> --route model --json`; без `--route` инструмент выбирает модель после
успешного `blender check`. Если в пакете есть `visual.glb`, маршрут «модель»
выбирается и без `--route`; провал `check` останавливает импорт со статусом
`stopped`, а не переключает маршрут.
Не пересказывайте модель массами и фасадами: правьте только участок, его
цвета и сокеты в созданном манифесте.
Соберите `reconstruct step <id> --desc <desc_v1.json> --route model --model
<имя-модели> --json`, затем `gallery <id> --json`. Сравните «До стилизации»
и «После стилизации» и проверьте бюджеты LOD; критик здесь необязателен.
Если `check` остановил импорт, сообщите все коды и передайте автору модели
инструкцию исправить пакет по разделам [бюджет треугольников](../../../docs/agents/blender-reference.md#бюджет-треугольников--обязательно)
и [заметки](../../../docs/agents/blender-reference.md#notesjson--строго-по-схеме).
Не исправляйте пакет самостоятельно и не подменяйте маршрут описанием без
указания пользователя. Несколько оттенков одной роли в `notes.json` и
материалы с суффиксами Blender (например `roof.001`) импортёр обрабатывает
сам. Необязательные высоты `null` и неизвестный `details[].side` импортёр
отбрасывает с предупреждением.

### Маршрут «по картинкам»

Пакета нет — строитель делает его сам по роли
[blender-reference](../../../docs/agents/blender-reference.md) и затем
проводит через маршрут «модель» ([49](../../../docs/specs/40-asset-pipeline/49-blender-tooling.md#маршрут-по-картинкам)).
`W = workspace/buildings/<id>`.

1. `reconstruct init <id> --image <ref.png> [--hint …] --json` — папка и
   референсы. Имена картинок без пробелов (переименуй копию).
2. Скрипт модели — только `W/blender/*.py`: строит SHAPE (коробки + крыши
   по правилам роли) и DETAILS, материалы по ролям, экспортирует в
   `W/blender/bundle/` `shape.obj`, `visual.glb`, `building_ref.blend`,
   `iso.png` и пишет `notes.json`. Цвета ролей снимай с референса семплером
   (средним по области без тени), не на глаз. Запуск:
   `pnpm --silent blender run W/blender/model.py [-- аргументы]`; журнал —
   `W/blender/runs.jsonl`.
3. `pnpm --silent blender check W/blender/bundle` — все коды исправить в
   скрипте (это та же итерация). `pnpm --silent blender views
   W/blender/bundle/visual.glb --out W/blender/views/iN`.
4. Критик — отдельный субагент `critic`: передать **только** пути к
   референсам, `iso.png` и кадрам `n/e/s/w/top` итерации и список полей
   `notes.json` без значений (`footprint_tiles`, `masses[].floors`,
   `masses[].roof`, `facades.<side>.bays`, `materials[].role`,
   `details[].kind`). Ответ — `building-critic/1`; сохранить в
   `W/blender/critic/iN.json`.
5. Находки `high`/`medium` — правка скрипта и новая итерация (шаги 2–4), не
   больше 3 итераций (`imagesModelingMaxIterations`). Что не исправлено —
   в `notes.json.approximations`.
6. Упаковать `W/blender/bundle/*` в `W/blender/building_ref.zip` и
   подать в «модель»:
   ```
   pnpm --silent building reconstruct bundle <id> --bundle W/blender/building_ref.zip --route images --modeling-iterations <n> --json
   ```
   Проверь пакет на планы участка и крыши и перенеси их в манифест по разделу выше;
   дальше — как в маршруте «модель», с `--route images`:
   ```
   pnpm --silent building reconstruct step <id> --desc W/desc_v1.json --route images --model <имя-модели> --json
   pnpm --silent building gallery <id> --json
   ```
   Правятся только участок и сокеты в манифесте; провал `blender check` не обходить.

### Маршрут «описание»

Ниже `W = workspace/buildings/<id>`, `N` — номер следующей версии
(`result.json.iterations + 1`).

1. **Init.** Перед повтором после `reject` прочитать `W/rejection.json`.
   ```
   pnpm --silent building reconstruct init <id> --image <ref.png> [--image …] \
     [--hint '{"class":"school","footprint_tiles":[5,3]}'] \
     [--shape <sketch.obj> [--shape-scale 1] [--shape-anchor center|origin]] --json
   ```
   Набросок формы (OBJ, Y вверх, −Z север, метры) даёт только человек; его
   можно добавить и позже: `pnpm --silent building reconstruct shape <id> --shape <sketch.obj> --json`.
   Для ZIP используй `pnpm --silent building reconstruct init <id> --bundle <zip> [--image <оригинал.png>] --json`.
   Если заметки валидны, `W/notes-hints.json` подсказывает фасады и детали,
   `W/notes-colors.json` — ближайшие цвета палитры по ролям, включая
   `alternates` для нескольких оттенков. При расхождении
   верь исходному изображению, а по форме — OBJ; подсказки цвета не заменяют семплер.
2. **Описание и bbox.** Открыть референс, посчитать этажи и пролёты по каждому
   видимому фасаду, первый этаж и детали. Без наброска формы также определить
   массы и крышу; записать `W/desc_v1.json` по `45` с `confidence`; поле
   `source` не требуется. Если есть `W/shape.json`: открыть `W/shape-top.png`
   (север вверху, светлее — выше) и использовать созданный инструментом
   `desc_v1.json`. Массы и геометрические поля крыш (`type`, `pitch`,
   `ridge_axis`, `slope_dir`) должны точно соответствовать `shape.json`;
   строитель их не меняет. Высоты этажей из заметок пакета можно уточнить
   по исходному референсу. По референсу заполняются фасады, материалы/цвета,
   первый этаж и детали.
   Для стены с нетипичной раскладкой окон/деталей выбирай запечённую сторону
   только если в проверенном пакете есть `visual.glb`: задай
   `masses[].facades.<side> = { "source": "baked" }`. Используй модули для
   регулярного повторяемого рисунка или когда `visual.glb` отсутствует;
   стороны и массы можно смешивать. Не добавляй к запечённой стороне
   модульные поля (`pattern`, `window_module`, `ground_floor`, `copy_of`,
   `mirror_of`). `step` сам запускает `bake-facades`.
   Отметить bbox здания на основном референсе в пикселях
   `[x, y, w, h]` без участка (нужен для проверки пропорций).
   Отметить на основном референсе области чистого материала (без тени и
   блика) для каждого ключа `colors`.
3. **Цвета** — до `step`, все области одним вызовом (каждый вызов
   перезаписывает evidence); имя области = ключ материала в `colors`.
   - **v1** (ещё нет сборки; `building colors` до первого рендера отвечает
     `COLOR_SAMPLE_ERROR`). Из корня репозитория вызвать тот же семплер, что и
     команда, — код не меняется:
     ```
     node --input-type=module -e "import {parseRegions,sampleReferenceColors} from './tools/building-description/color-sampling.mjs'; const r=await sampleReferenceColors({folder:'workspace/buildings/<id>',regions:parseRegions(process.argv.slice(1)),palettePath:'assets/palette/core.png',evidenceVersion:'v1'}); console.log(JSON.stringify(r.samples))" brick:120,340,40,30 roof:200,60,30,12
     ```
     Он пишет `evidence_v1.json` + `evidence.json`; в `desc_v1.json` указать
     `"colors": { "brick": { "sample": "brick" }, … }`.
   - **v2+** (новые или переснятые области): сначала
     ```
     pnpm --silent building colors <id> --region brick:120,340,40,30 --region roof:200,60,30,12 --json
     ```
     Команда ставит `{ "sample": … }` в `desc_vN.json` последней версии и
     пишет `evidence_vN.json` + `evidence.json`; затем `desc_v(N+1).json`
     начинать с копии `desc_vN.json`. `step` новой версии возьмёт `evidence.json`.
   Если `deltaE` области заметно выше, чем у остальных, она захватила тень,
   блик или соседний материал: переснять меньшей областью. Вместо образца
   можно указать индекс палитры `{ "palette": <i> }`, если материала на
   референсе не видно.
4. **Step** (проверка, сборка, рендер, валидатор с бюджетами LOD):
   ```
   pnpm --silent building reconstruct step <id> --desc W/desc_vN.json --bbox '{"<ref.png>":[x,y,w,h]}' --model <имя-модели> --json
   ```
   `bbox` нужен только при первом вызове или для уточнения. Ответ `ok: false`
   с `retry: true` и ошибками описания — исправить тот же `desc_vN.json` и
   повторить (до 2 повторов). `SHAPE_LOCKED` означает, что инструментально
   заданные поля формы изменены: восстановить их по `shape.json` (путь указан
   в ошибке); `PROPORTION_MISMATCH` — пересчитать этажи, высоту этажа, ширину
   масс или bbox; ошибки `/lods/…` и `/lot_props` — раздел «Ошибки бюджетов
   LOD». Передавать `--model` с фактическим именем модели строителя, чтобы
   `result.json.models.builder` было заполнено. Результат — `W/renders/vN/`,
   отчёт — `W/validate/vN.json`.
5. **Контактный лист** (на первой версии или если ракурс `ref` не похож):
   ```
   pnpm --silent building camera-sheet <id> --json
   ```
   Лист `W/renders/vN/camera-sheet.png` (8 пресетов) отдаётся критику.
6. **Критик — отдельный субагент `critic`** (Copilot: custom agent `critic`;
   Claude Code: субагент `critic`). Пакет:
   ```
   pnpm --silent building critic-input <id> --json
   ```
   Передать субагенту **только** этот JSON (пути к референсам и рендерам,
   bbox, имена полей) и при наличии путь к контактному листу. Не передавать
   описание, журнал, свои рассуждения и ожидания. В `mode: shape` поля формы
   уже исключены из пакета; находки критика по ним нельзя сохранять. Ответ
   субагента записать в файл и сохранить:
   ```
   pnpm --silent building critic-save <id> W/critic/vN.response.json --model <имя-модели> --json
   ```
   Невалидный ответ — вернуть критику ошибки (до 2 повторов). Если
   `camera_preset` не `null` и отличается от текущего —
   `pnpm --silent building camera-select <id> <номер> --json`.
   Передавать фактическое имя модели критика в `--model`; оно попадёт в
   `result.json.models.critic`, галерею и сводку `pnpm building eval`.
7. **Правки.** Каждую находку `field` перенести в `desc_v(N+1).json`
   (копия `desc_vN.json` после `colors`). Не спорить с критиком; находки
   `low` — по возможности.
8. **`schema_gap`** — если находку нельзя выразить схемой, генератором или
   библиотекой модулей:
   ```
   pnpm --silent building gap <id> --field "masses[].facades" --observed "белая масса с ленточным остеклением" \
     --workaround "кирпичная масса" --impact high|medium|low [--task C-29] --json
   ```
   Перед созданием задачи найди существующую по полю пробела, например
   `rg -n --fixed-strings "masses[].facades" docs/tasks`. Если задача уже
   открыта — передай её ID в `--task`, не создавай дубль.
   `medium`/`low` — собрать с обходом и продолжить. `high` переводит прогон в
   `waiting_decision`: **не задавай вопрос в сессии, не продолжай сборку и не
   жди ответа**. Заверши прогон кратким итогом и выведи для каждого high-пробела
   готовые команды решения:
   ```
   pnpm --silent building gap-decide <id> --field "masses[].facades" --workaround --json
   pnpm --silent building gap-decide <id> --field "masses[].facades" --wait-for C-29 --json
   ```
   Вариант `--wait-for` печатай с найденным ID существующей задачи; если задачи
   нет, не подставляй выдуманный ID. Если человек выбирает `--workaround`,
   пробел понижается до `medium`, и следующая версия продолжает прогон. При
   `--wait-for` статус становится `waiting_schema`; продолжай новой версией
   только после закрытия связанной задачи.
9. **Повтор** шагов 3–8, пока критик не вернёт `verdict: good_enough` без
   находок `high`/`medium`, или до 5 версий. `step` сам отказывает кодами
   `ITERATION_GOOD_ENOUGH`, `ITERATION_LIMIT`, `WAITING_DECISION`,
   `WAITING_SCHEMA`, `RETRY_LIMIT` — не обходи блокировку; для двух статусов
   `waiting_*` завершай прогон и сообщай решение/связанную задачу.
10. **Бюджеты LOD.** В `W/validate/vN.json` финальной версии: нет ошибок, в
    `lod.lods` / `lod.budgets` все уровни в норме, у всех `lod.lot_props`
    есть `far`. Просмотреть `W/renders/vN/lod1.png`, `lod2.png`, `far.png`:
    LOD1 читается как то же здание, LOD2 — коробки в цвет без дыр. Критик LOD
    не оценивает.
11. **Галерея** для человека:
    ```
    pnpm --silent building gallery <id> --json
    ```
    Открыть `workspace/gallery/index.html` через `file://`. Решает человек:
    `pnpm building accept <id>` или `pnpm building reject <id> "<замечание>"`.
    `catalog.add` строитель не вызывает.

## Ошибки бюджетов LOD

Бюджеты — константы `BUILDING_LOD_BUDGETS` (`packages/shared`), правила —
[42](../../../docs/specs/40-asset-pipeline/42-validator.md). Ошибка бюджета
останавливает версию (`status: stopped`); исправление подаётся следующей
версией и тратит итерацию. Если рендеры есть, сначала прогнать критика, чтобы
следующая версия исправила и бюджет, и находки. Упрощать от наименее заметного
для узнаваемости; после каждой правки — новый `step`.

| Код | Что делать в описании |
|---|---|
| `LOD0_TRIANGLE_BUDGET` (> 3000) | 1) убрать мелкие `details` (`roof_unit`, лишние козырьки), балконы на части этажей; 2) сократить парковки и разметку участка, `lot.surfaces`; 3) `cyl12` → `cyl8`, меньше `count` у `sawtooth`; 4) слить соседние массы одной высоты и крыши в одну |
| `LOD1_TRIANGLE_BUDGET` (> 300; для модели — по контурам масс, ≤ 600) | детали в LOD1 не входят — считаются оболочки масс, крыши и плита участка: 1) слить соседние массы одной высоты; 2) `cyl12` → `cyl8`, меньше `count` у `sawtooth`, `mansard` → `hip`; 3) меньше `lot.surfaces` (каждая масса и покрытие режут плиту); 4) убрать `setback_px` у малых масс |
| `LOD1_MESH_BUDGET`, `LOD1_MATERIAL_BUDGET`, `LOD1_TEXTURE_BUDGET`, `LOD1_SURFACE_TEXTURE` | описанием не исправляется (это свойства генератора) — `schema_gap` с `--field lods.LOD1`, `--impact high`, код ошибки в `--observed` |
| `LOD2_*` (треугольники > 12 на массу + 2 на участок, меши, материал, текстуры, `VERTEX_COLORS_MISSING`) | бюджет LOD2 растёт с числом масс, поэтому превышение — дефект генератора: `schema_gap` `--field lods.LOD2`, `--impact high` |
| `LOT_PROP_FAR_MISSING` | заменить пропс на пропс встроенного каталога с силуэтом ([43](../../../docs/specs/40-asset-pipeline/43-prop-catalog.md#встроенный-каталог-участка)) или убрать; если без него здание не узнаётся — `schema_gap` `--field lot.props`, `--impact medium` |
| `LOD_METADATA_MISMATCH`, `INVALID_LOD_GLB`, `INVALID_LOD_DATA`, `INVALID_LOT_PROP_DATA` | сбой сборки, не описания: не править `build/` и `asset.json`, не повторять; остановиться и сообщить человеку код и `W/validate/vN.json` |

Если упрощение, достаточное для бюджета, ломает узнаваемость (критик
возвращает `high` по упрощённому полю) — откатить упрощение и записать
`schema_gap` с `--impact high`: решение за человеком.

## Примеры

`examples/<id>.md` — диффы правок человека к утверждённым описаниям; полезны
как образцы типичных ошибок (кроме примера того же здания).
