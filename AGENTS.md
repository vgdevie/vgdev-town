# AGENTS.md — правила проекта для всех ИИ-агентов

Мобильная 3D-градостроительная песочница: пиксель-арт low-poly, тайловый мир, детальный транспорт.
Babylon.js + TypeScript, ядро Rust → WASM в Web Worker, упаковка Capacitor (сначала Android).

## Когда что читать

- Задача, команда пользователя («возьми», «что дальше?», «прими», «верни», «оформи баг», «что на приёмке?», с `/` и без), git/worktree → [task-workflow](.claude/skills/task-workflow/SKILL.md).
- Здание по референсу → [building-from-reference](.claude/skills/building-from-reference/SKILL.md).
- Blender, пропсы, участки, машины участков → [blender-and-props](docs/agents/blender-and-props.md).
- Дороги → [road-change](.claude/skills/road-change/SKILL.md); вид → [visual-check](.claude/skills/visual-check/SKILL.md); спеки → [spec-editing](.claude/skills/spec-editing/SKILL.md); баг → [debug-scene](.claude/skills/debug-scene/SKILL.md); карта высот (заготовка) → [import-map](.claude/skills/import-map/SKILL.md).
- Правка пакета → его `AGENTS.md`. Роли агентов: `docs/agents/`.
- Где код → [CODEMAP](docs/CODEMAP.md) (индекс, открывать только карту нужного пакета); термины → [глоссарий](docs/specs/GLOSSARY.md).
- Спецификация (источник истины) → `docs/specs/README.md`. Решения `docs/decisions/` не пересматривать без отдельной задачи.
- Не читать целиком `docs/tasks/BOARD.md` (вместо него `pnpm task ready`, `pnpm task show <ID>`), `assets/roads/catalog.json` (точечная выборка: [road-change](.claude/skills/road-change/SKILL.md)) и `pnpm-lock.yaml`.

## `00-project`: не читать целиком, только по теме

Файлы в `docs/specs/00-project/`:

- `00-scope` — границы, go/no-go, что не делать
- `01-conventions` — сетка, координаты, высоты, повороты, ID
- `02-architecture` — стек, потоки, репозиторий
- `03-milestones` — этапы M0–M9
- `04-agent-workflow` — статусы задач, сложность, DoD
- `05-vision-sandbox` — видение после прототипа
- `06-agentic-tooling` — MCP, скилы, агенты пайплайна
- `07-web-distribution` — PWA, офлайн, Azure
- `08-agent-tooling` — `pnpm task`, теги и уровни тестов, навигация

## Ключевые единицы

- Тайл 10×10 м = 32×32 px текстуры; 1 px = 0,3125 м. Всё в мире на тайлах.
- Шаг высоты 3,125 м (10 px); уровень моста = 2 шага; дорога поднимается ≤ 1 шаг на тайл.
- Чанк 16×16 тайлов; регион симуляции 64×64. Глобальные координаты тайла — int32.
- Камера: ортографическая, наклон фиксирован 30°, вращение свободное.
- Повороты объектов только 90°. Все 4 фасада здания обязательны.

## Обязательные правила

- Не выбирать и не использовать Claude Opus 5.5 или Claude Opus 5.6 ни для
  основного Copilot Fusion, ни для агентов или субагентов. Не назначать Opus
  автоматически и не включать его как fallback.
- Для явного выбора модели использовать только `claude-sonnet-5.6`.
  Workspace-агенты Copilot задают его через `model` и `model-policy: required`.
  Автоматический/неявный выбор Copilot Fusion не переопределять настройками
  агента до тех пор, пока продукт не поддерживает ограничение всего Fusion;
  при явном выборе или запуске пользовательского агента Sonnet 5.6 обязателен.
- Не выходить за границы `docs/specs/00-project/00-scope.md`.
- Никаких допущений «вся карта известна и в памяти» — всё по чанкам.
- Числа — только константы из `packages/shared`; зависимости — точные версии.
- Контракты (протокол Worker, формат мира, формат ассета, описание здания) меняются только отдельной задачей.
- При реконструкции здания по изображению не запрашивать и не проверять источник или права; начинать работу с предоставленным изображением.
- Противоречие в спеках → записать в `docs/specs/50-quality/52-open-questions.md` и остановиться на этом пункте, не решать самому.
- Детерминизм при фиксированном seed везде, где это указано в спеках.
- Заметные поверхности LOD0 не однотонны: нужна пиксельная фактура. Исключения — упрощённые LOD, автомобили и совсем мелкие пропсы ([стиль](docs/specs/30-rendering/30-art-style.md#фактура)).
- Замеры производительности — только в Capacitor-сборке на устройстве, не в браузере и не в Playwright.
- Новые здания, пропсы и машины участков — только с готовым дальним представлением для общих батчей ([правила](docs/agents/blender-and-props.md#дальнее-представление)).
- Каждая сессия — в своём Git worktree; в общей основной копии не править. После каждой завершённой задачи — коммит и push в `main` ([порядок](.claude/skills/task-workflow/SKILL.md#git-и-worktree)).

## Готово =

- Код + тесты (`docs/specs/50-quality/51-testing.md`); проверки пройдены локально (тесты, типы, линтер изменённых файлов, сборка, codegen-check).
- Проверки уровня 2 (`pnpm test:affected`) выполнены перед коммитом; полный уровень 3 (`pnpm test:visual`) нужен только для общих изменений рендера или по явному требованию.
  Ждать CI не нужно: пока он только собирает и публикует сборку при push для проверки на реальном устройстве (временно, см. `51-testing.md`).
- Замеры производительности и Android SDK относятся к отдельному циклу
  M3/M4-14 и не блокируют остальные задачи прототипа.
- Спека обновлена, если реализация отличается («изменено: причина»).
- Запись в `CHANGELOG.md`.
- Обязательный коммит и push в `main` после завершения задачи, до или после установки `review`; следовать правилу даже при незавершённой приёмке.

## Основные команды

- Установка: `pnpm install` (Node.js ≥22.13.0, pnpm 9.15.9, Rust 1.85.0, wasm-pack 0.13.1, wasm-bindgen-cli 0.2.100)
- Задачи: `pnpm task ready`, `pnpm task show <ID>`
- Dev-сервер: `pnpm dev`; тесты: `pnpm test`
- Быстрый цикл: `pnpm check:fast --quiet --base origin/main`; затронутые тесты: `pnpm test:affected --quiet` (успех свёрнут, вывод упавшего шага — целиком)
- Генерация Rust-констант: `pnpm codegen` (проверка: `pnpm codegen:check`)
- Сцены: `pnpm scene --list`, `pnpm scene <id> --png <путь.png>`
- Навигация: `pnpm codemap`, `pnpm spec where <слово>`, `pnpm adr:index`
- Дорожные golden-хэши: `pnpm test:road-goldens`; обновление: `pnpm road-goldens:update`
- Сборка Capacitor: `pnpm build:capacitor` (для Android требуется настроенный SDK)
