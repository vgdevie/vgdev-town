# Прототип v0.4: мир на тайлах и чанках, дороги, трафик, пайплайны

Каталог спецификаций для реализации агентами. Агент читает `README.md`, весь `00-project/` и файлы своей задачи.

## История решений

- [ADR 0021: инструменты агентов](../decisions/0021-agent-tooling.md).
- [ADR 0020: кольцо тумана](../decisions/0020-fog-ring.md).
- Дороги: [ADR 0019](../decisions/0019-road-logic-revisions.md),
  [ADR 0017](../decisions/0017-one-tile-roads-glue-diagonals.md),
  [ADR 0016](../decisions/0016-sharp-road-turns.md).
- [ADR 0018: интерфейс инструментов](../decisions/0018-build-tools-ui.md).
- [Все ADR](../decisions/README.md) и [журнал изменений](../../CHANGELOG.md).

## Цель прототипа

1. **Дороги и трафик:** на среднем Android строятся дороги и развязки пальцем, ездят 10–20 тыс. машин при ≥30 FPS.
2. **Мир:** рельеф, склоны, стены, вода строятся предсказуемо и выглядят цельно; архитектура чанковая.
3. **Пайплайны:** здания по картинке собираются агентом в стиле игры с высокой долей принятых без правок; карты генерируются по seed пригодными для города без ручной доводки (импорт реальных карт — дополнительные задачи E).

## Каталог

| Файл                                           | Содержание                                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `00-project/00-scope.md`                       | Критерии успеха, границы                                                                     |
| `00-project/01-conventions.md`                 | Единицы, сетка, чанки, высоты                                                                |
| `00-project/02-architecture.md`                | Стек, потоки, репозиторий                                                                    |
| `00-project/03-milestones.md`                  | Этапы и приёмка                                                                              |
| `00-project/08-agent-tooling.md`               | Инструменты агентов: задачи как данные, CLI, уровни проверок, навигация, скилы               |
| `GLOSSARY.md`                                  | Термины проекта, их имена в коде и связанные спеки                                           |
| `00-project/04-agent-workflow.md`              | Правила для агентов-разработчиков                                                            |
| `00-project/05-vision-sandbox.md`              | Видение песочницы                                                                            |
| `00-project/06-agentic-tooling.md`             | Инструменты, MCP, скилы, агентные флоу                                                       |
| `00-project/07-web-distribution.md`            | PWA, Azure Static Web Apps, версии, кэш и обновление по кнопке                               |
| `10-world/10-terrain-grid.md`                  | Тайлы, высоты, формы склонов                                                                 |
| `10-world/11-slopes-walls.md`                  | Обрывы, стены, набережные, здания и дороги на склонах                                        |
| `10-world/12-water.md`                         | Вода по тайлам и локальные визуальные эффекты                                                |
| `10-world/13-map-generation.md`                | Генерация, нормализатор, формат мира                                                         |
| `10-world/13a-map-generation.md`               | Нормализатор, пресеты, рельеф и растительность                                               |
| `10-world/13b-world-format.md`                 | Контракт `world.json` и секции чанк-файла                                                    |
| `10-world/13c-map-hydrology.md`                | Эрозия, речная сеть и морские устья                                                         |
| `10-world/14-chunks-streaming.md`              | Чанки, загрузка/выгрузка, плавающее начало координат                                         |
| `10-world/15-current-world-generation.md`      | Текущие принципы генерации мира и ограничения                                                |
| `10-world/16-buildings-layer.md`               | Слой зданий в мире: экземпляр, занятость, секция `buildings` v1                              |
| `10-world/17-zones-growth.md` | Зоны, автозастройка по каталогу, украшения остатков |
| `10-world/18-population.md` | Население, работа, довольство, рост плотности, спрос по зонам |
| `10-world/19-education.md` | Образование: уровни, места, влияние на работу и доход |
| `20-roads-traffic/20-road-network-model.md`    | Модель дорог: 8 типов, куски, разъёмы, склейка, пересечения, диагонали, мосты, формат секции |
| `20-roads-traffic/20a-road-pieces.md`           | Типы, куски, диагонали и перестройка поверх                                                  |
| `20-roads-traffic/20b-road-connections.md`      | Склейка, переходы и правила пересечений                                                      |
| `20-roads-traffic/20c-road-elevation.md`        | Высоты, мосты и рампы                                                                        |
| `20-roads-traffic/20d-road-storage.md`          | Секция `roads` и регионы графа полос                                                         |
| `20-roads-traffic/21-road-tool-ux.md`          | Инструмент дорог                                                                             |
| `20-roads-traffic/22-road-mesh.md`             | Меши дорог                                                                                   |
| `20-roads-traffic/23-traffic-sim-core.md`      | Ядро трафика: движение, полосы, перекрёстки, маршрут                                         |
| `20-roads-traffic/24-sim-render-bridge.md`     | Протокол Worker ↔ рендер                                                                     |
| `20-roads-traffic/25-trip-generation.md`       | Генерация поездок: источники, часы пик, выбор цели                                           |
| `20-roads-traffic/26-regional-highways.md`     | Магистрали, ворота, транзит                                                                  |
| `30-rendering/30-art-style.md`                 | Стиль                                                                                        |
| `30-rendering/31-render-pipeline.md`           | Babylon.js                                                                                   |
| `30-rendering/32-camera.md`                    | Камера                                                                                       |
| `30-rendering/33-ui-style.md`                  | Интерфейс                                                                                    |
| `30-rendering/34-vehicles-render.md`           | Машины                                                                                       |
| `30-rendering/36-build-tools-ui.md`            | Инструменты строительства: панель, подменю, дороги, рельеф, снос, отладка                    |
| `30-rendering/37-main-menu-planet.md` | Главное меню: планета с городами, загрузка, пролёт сквозь облака |
| `30-rendering/38-info-layers.md` | Информационные слои: белый мир, способы показа данных, список, интерфейс |
| `30-rendering/39-building-card.md` | Карточка здания: открытие, состав, связь со слоями |
| `30-rendering/35-props-system.md`              | Пропсы                                                                                       |
| `40-asset-pipeline/40-pipeline-overview.md`    | Обзор пайплайна зданий и правила источников                                                  |
| `40-asset-pipeline/41-asset-format.md`         | Формат собранного ассета                                                                     |
| `40-asset-pipeline/42-validator.md`            | Валидатор                                                                                    |
| `40-asset-pipeline/43-prop-catalog.md`         | Каталог пропсов и зданий                                                                     |
| `40-asset-pipeline/44-map-import.md`           | Импорт карт                                                                                  |
| `40-asset-pipeline/45-building-description.md` | Схема описания здания                                                                        |
| `40-asset-pipeline/46-building-generator.md`   | Процедурная сборка геометрии и текстур                                                       |
| `40-asset-pipeline/47-facade-modules.md`       | Библиотека модулей фасадов                                                                   |
| `40-asset-pipeline/48-reconstruction-flow.md`  | Агентный флоу «картинка → здание»                                                            |
| `40-asset-pipeline/49-blender-tooling.md` | Blender в пайплайне: CLI, маршрут «модель», запечённые фасады |
| `50-quality/50-perf-budgets.md`                | Бюджеты, бенчмарки                                                                           |
| `50-quality/51-testing.md`                     | Тесты и метрики пайплайнов                                                                   |
| `50-quality/52-open-questions.md`              | Открытые вопросы и решения                                                                   |
| `60-roadmap/60-infinite-world.md`              | Бесконечный мир и открытие участков (после прототипа)                                        |
| `60-roadmap/61-post-prototype.md`              | Прочее после прототипа                                                                       |
| `70-city/70-electricity.md` | Электричество: станции, линии, подстанции, нагрузка и аварии |
| `70-city/71-water-waste.md` | Вода, канализация, отходы: баланс и влияние на город |

## Справка: ориентир по масштабу

TheoTown: максимум в меню — 512×512 тайлов («гигантский» город), через консоль — до 4096; на телефоне игроки сообщают о стабильной работе около 1024×1024. Наша цель — 1024×1024 на фиксированной карте, далее — бесконечный мир с пределом по железу.
