# Маршрут «по картинкам»

Сначала прочитать [SKILL.md](SKILL.md): жёсткие правила, планы участка и крыши.

Пакета нет — строитель делает его сам по роли
[blender-reference](../../../docs/agents/blender-reference.md) и затем
проводит через [маршрут «модель»](route-model.md) ([49](../../../docs/specs/40-asset-pipeline/49-blender-tooling.md#маршрут-по-картинкам)).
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
   Проверь пакет на планы участка и крыши и перенеси их в манифест по разделу
   [SKILL.md](SKILL.md#планы-участка-и-крыши-в-zip);
   дальше — как в маршруте «модель», с `--route images`:
   ```
   pnpm --silent building reconstruct step <id> --desc W/desc_v1.json --route images --model <имя-модели> --json
   pnpm --silent building gallery <id> --json
   ```
   Правятся только участок и сокеты в манифесте; провал `blender check` не обходить.
