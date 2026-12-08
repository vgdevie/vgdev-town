# Доска задач

> Генерируется командой `pnpm task board`; не править руками.

Статусы: `todo` → `in-progress` → `review` → `done`; `cancelled` — отменена.
Задачи берутся по зависимостям из front matter; `review` не блокирует следующую задачу.

## Задачи по этапам

### M0

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M0-05](A-engine/M0-05.md) | Пустая чанковая карта и стриминг-каркас | A | agent | M0-03, M0-04 | standard | done |
| [M0-07](A-engine/M0-07.md) | Playwright: визуальные тесты | A | agent | M0-03 | standard | done |
| [M0-09](A-engine/M0-09.md) | Проверка камеры в мобильном браузере | A | agent+human | M0-03, M0-04 | standard | done |
| [M0-10](A-engine/M0-10.md) | PWA, Azure Static Web Apps и обновление по кнопке | A | agent+human | M0-04, M0-07 | standard | done |
| [M0-11](A-engine/M0-11.md) | Технические настройки графики и сглаживание при вращении | A | agent+human | M0-03, M0-05 | standard | done |

### M1

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M1-01](A-engine/M1-01.md) | Модель данных мира | A | agent | M0-04, M0-05, B-02 | standard | done |
| [M1-02](A-engine/M1-02.md) | Операции рельефа | A | agent | M1-01, M1-09 | standard | done |
| [M1-03](A-engine/M1-03.md) | Меш рельефа | A | agent | M1-01, M0-07 | standard | done |
| [M1-04](A-engine/M1-04.md) | Материал рельефа и палитра | A | agent+human | M1-03 | standard | done |
| [M1-05](A-engine/M1-05.md) | Стены, обрывы, набережные | A | agent | M1-02, M1-03, M1-06, M1-11, M4-03, M1-12 | standard | done |
| [M1-06](A-engine/M1-06.md) | Тайловая модель воды | A | agent | M1-02 | standard | done |
| [M1-07](A-engine/M1-07.md) | Отрисовка воды | A | agent+human | M1-06, M1-04 | standard | done |
| [M1-08](A-engine/M1-08.md) | Отладочные инструменты рельефа и воды | A | agent+human | M1-02, M1-06 | standard | done |
| [M1-09](A-engine/M1-09.md) | Инициализация мира и доступ к чанкам в Sim Worker | A | agent | M0-05, M1-01, B-02 | standard | done |
| [M1-10](A-engine/M1-10.md) | LOD процедурных деревьев | A | agent | B-12, M0-03 | standard | review |
| [M1-11](A-engine/M1-11.md) | Контракт сохранения ручного типа стены | A | agent | B-02, M1-01, M1-09 | heavy | done |
| [M1-12](A-engine/M1-12.md) | Слой занятости зданий в мире | A | agent | B-02, M1-09, M4-02 | heavy | done |
| [M1-13](A-engine/M1-13.md) | Кольцо тумана: стриминг, блокировка, рендер, граница камеры | A | agent | B-20, M1-04 | heavy | done |

### M2

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [B-01](B-maps/B-01.md) | Нормализатор map-core | B | agent | M0-01, M0-02 | standard | done |
| [B-02](B-maps/B-02.md) | Формат мира | B | agent | M0-01 | standard | done |
| [B-03](B-maps/B-03.md) | Импорт PNG карты высот (CLI) | B | agent | B-01, B-02 | standard | done |
| [B-04](B-maps/B-04.md) | Генератор и пресеты | B | agent | B-01, B-02 | standard | done |
| [B-05](B-maps/B-05.md) | Генерация карты по seed в игре | B | agent+human | B-06, M1-07, M0-07 | standard | done |
| [B-06](B-maps/B-06.md) | Генератор под градострой | B | agent+human | B-04, M1-06 | standard | done |
| [B-07](B-maps/B-07.md) | Эрозия и реки конечных карт | B | agent | B-06, B-05, M1-06 | standard | done |
| [B-08](B-maps/B-08.md) | Простейшее меню новой игры | B | agent+human | B-05 | standard | review |
| [B-09](B-maps/B-09.md) | Автосохранение одного мира в браузере | B | agent+human | B-07, B-08 | standard | review |
| [B-10](B-maps/B-10.md) | Естественные формы рельефа и вариативность поверхности | B | agent | B-05, B-06, M1-04 | standard | done |
| [B-11](B-maps/B-11.md) | Гидрология конечных карт по накоплению стока | B | agent | B-07, B-10, M1-06 | standard | done |
| [B-12](B-maps/B-12.md) | Детерминированная растительность и деревья | B | agent | B-05, M1-03, M1-04 | standard | done |
| [B-13](B-maps/B-13.md) | Локальный масштаб рек и форм рельефа на больших картах | B | agent | B-06, B-10, B-11 | standard | done |
| [B-14](B-maps/B-14.md) | Горные хребты без разрывов, масштаб гор и снежные вершины | B | agent | B-06, B-10, B-11, B-13, M1-04 | standard | done |
| [B-15](B-maps/B-15.md) | Морское побережье и эстуарии | B | agent | B-06, B-10, B-11, B-13, B-14 | standard | done |
| [B-16](B-maps/B-16.md) | Визуальное сглаживание берегов | B | agent | M1-07, B-15 | standard | review |
| [B-17](B-maps/B-17.md) | Скругление границ поверхностей | B | agent | M1-04, B-14, B-16 | standard | review |
| [B-18](B-maps/B-18.md) | Плавный градиент глубины воды | B | agent | M1-07, B-16 | standard | review |
| [B-19](B-maps/B-19.md) | Магистрали на конечной карте | B | agent | B-06, M4-06, M4-17, M4-18, M4-21, M4-37, M4-38 | heavy | done |
| [B-20](B-maps/B-20.md) | Генерация кольца тумана | B | agent | B-06, B-19 | heavy | done |
| [B-21](B-maps/B-21.md) | Магистрали в обход возвышенностей | B | agent | B-19, B-20 | heavy | review |

### M3

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M3-01](A-engine/M3-01.md) | Нативная сборка Android через Capacitor | A | agent+human | — | standard | todo |
| [M3-02](A-engine/M3-02.md) | Проверка прототипа на Android-устройстве | A | agent+human | M3-01 | standard | todo |
| [M3-03](A-engine/M3-03.md) | Бенчмарк-оверлей и отчёты на устройстве | A | agent+human | M3-01 | standard | todo |
| [M3-04](A-engine/M3-04.md) | Тест большой карты на устройстве | A | agent+human | M3-03 | standard | todo |

### M4

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M4-01](A-engine/M4-01.md) | Каталог кусков дорог и разъёмов | A | agent | M0-02, M1-01 | heavy | done |
| [M4-02](A-engine/M4-02.md) | Контракт: секция roads v1 и команды дорог | A | agent | M4-01, B-02, M1-09 | standard | done |
| [M4-03](A-engine/M4-03.md) | Тайловый слой дорог и автостыковка | A | agent | M4-01, M4-02, M4-16 | heavy | done |
| [M4-04](A-engine/M4-04.md) | Протягивание дороги и предпросмотр | A | agent | M4-03, M4-15 | heavy | done |
| [M4-05](A-engine/M4-05.md) | Дороги на рельефе: уклон, выемки, насыпи | A | agent | M4-04, M1-05 | heavy | done |
| [M4-06](A-engine/M4-06.md) | Мосты: режимы высоты, опоры, зазоры | A | agent | M4-05 | heavy | done |
| [M4-07](A-engine/M4-07.md) | Меши дорог на земле | A | agent | M4-19, M4-17, M1-03 | standard | review |
| [M4-08](A-engine/M4-08.md) | Меши мостов, опор и устоев | A | agent | M4-06, M4-07 | standard | review |
| [M4-09](A-engine/M4-09.md) | Граф полос, перестроение в склейке, кластеры перекрёстков | A | agent | M4-18, M4-19, M4-15 | heavy | review |
| [M4-10](A-engine/M4-10.md) | Широкие дороги, переходы и улучшение на месте | A | agent | — | standard | cancelled |
| [M4-11](A-engine/M4-11.md) | Съезды и развязки на склейке | A | agent | M4-06, M4-18, M4-19 | heavy | review |
| [M4-12](A-engine/M4-12.md) | Чертежи и встроенные шаблоны развязок | A | agent | M4-11 | standard | review |
| [M4-13](A-engine/M4-13.md) | UI инструмента дорог | A | agent+human | M4-17, M4-18, M4-06 | standard | review |
| [M4-14](A-engine/M4-14.md) | Приёмка дорог на устройстве: S4, S4b, замеры | A | agent+human | M4-12, M4-13, M4-21, M3-03, M4-30 | standard | todo |
| [M4-15](A-engine/M4-15.md) | Резкие повороты вместо дуг: каталог и протокол | A | agent | M4-03 | standard | done |
| [M4-16](A-engine/M4-16.md) | Контракт выбора дороги на двух уровнях | A | agent | M4-02 | standard | done |
| [M4-17](A-engine/M4-17.md) | Диагонали 45°: куски, занятость, планировщик | A | agent | M4-04 | heavy | done |
| [M4-18](A-engine/M4-18.md) | Склейка параллельных односторонних дорог | A | agent | M4-04, M4-17 | heavy | done |
| [M4-19](A-engine/M4-19.md) | Перекрёстки разных типов и примыкания к шоссе | A | agent | M4-04, M4-18 | heavy | done |
| [M4-20](A-engine/M4-20.md) | Перекрёсток диагонали с прямой (T и X под 45°) | A | agent | M4-17, M4-19 | heavy | done |
| [M4-21](A-engine/M4-21.md) | Отбойник между встречными шоссе | A | agent | M4-18 | standard | review |
| [M4-22](A-engine/M4-22.md) | Панель инструментов и реестр | A | agent | M4-13 | standard | review |
| [M4-23](A-engine/M4-23.md) | Подменю инструмента, ✕ и общая отмена | A | agent | M4-22 | standard | done |
| [M4-24](A-engine/M4-24.md) | Инструменты рельефа в новой панели | A | agent | M4-23 | standard | review |
| [M4-25](A-engine/M4-25.md) | Ядро: уровни, постоянная высота, конечный уровень, линейки, стыковка | A | agent | M4-06, M4-11, M4-17 | heavy | review |
| [M4-26](A-engine/M4-26.md) | UI дорог: фазы подменю, линейки, завершение сегмента | A | agent | M4-23, M4-25 | standard | review |
| [M4-27](A-engine/M4-27.md) | Приглушение дорог других уровней | A | agent | M4-25, M4-07, M4-08 | standard | done |
| [M4-28](A-engine/M4-28.md) | Снос областью | A | agent | M4-23, M1-12, M4-33, M4-34, M4-29, B-19 | heavy | review |
| [M4-29](A-engine/M4-29.md) | Раздел «Отладка»: метки поездок и отладочные инструменты | A | agent | M4-23 | heavy | done |
| [M4-30](A-engine/M4-30.md) | Приёмка интерфейса инструментов на телефоне | A | agent+human | M4-24, M4-26, M4-27, M4-28, M4-29, M3-01 | standard | todo |
| [M4-31](A-engine/M4-31.md) | Состояние истории ядра в Worker-протоколе | A | agent | M4-23 | heavy | done |
| [M4-32](A-engine/M4-32.md) | Структурированные причины отказов Worker | A | agent | M4-23 | heavy | done |
| [M4-33](A-engine/M4-33.md) | Хранение снесённой процедурной растительности | A | agent | B-02, B-12, M1-11 | heavy | review |
| [M4-34](A-engine/M4-34.md) | Контракт сохранения ручных пропсов | A | agent | B-02 | heavy | done |
| [M4-35](A-engine/M4-35.md) | Перекрёстки: без разметки, пешеходные переходы, окно перекрёстка | A | agent | M4-19, M4-23 | heavy | done |
| [M4-36](A-engine/M4-36.md) | Анархия шоссе: пересечения в одном уровне | A | agent | M4-19, M4-20 | heavy | done |
| [M4-37](A-engine/M4-37.md) | Рампы и высота мостов | A | agent | M4-25, M4-06 | heavy | done |
| [M4-38](A-engine/M4-38.md) | Общий профиль высоты склеенных и парных проезжих частей | A | agent | M4-18, M4-25 | heavy | done |
| [M4-39](A-engine/M4-39.md) | Склейка съезда с шоссе и стык съезда на 90° | A | agent | M4-18, M4-11 | heavy | review |
| [M4-40](A-engine/M4-40.md) | Постройка поверх по рангам, без меню долгого тапа | A | agent | M4-26 | standard | done |
| [M4-41](A-engine/M4-41.md) | Снос: переключатель «Под мостом» | A | agent | M4-28 | heavy | done |
| [M4-42](A-engine/M4-42.md) | Текстуры дорог и бетонные опоры мостов | A | agent | M4-07, M4-08, M4-37 | heavy | review |
| [M4-43](A-engine/M4-43.md) | Баг: полоса разгона выглядит как отдельная дорога, нет сужения | A | agent | M4-39, M4-42 | heavy | review |
| [M4-44](A-engine/M4-44.md) | Баг: старая текстура обочин у шоссе, региональных и съездов | A | agent | M4-42 | standard | review |
| [M4-45](A-engine/M4-45.md) | Баг: сужение полосы разгона стоит на тайл раньше конца съезда | A | agent | M4-43 | heavy | review |
| [M4-46](A-engine/M4-46.md) | Улучшение: сглаживание острых углов на стыках дорог | A | agent | M4-43, M4-44 | heavy | review |

### M5

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M5-01](A-engine/M5-01.md) | Ядро агентов: SoA, IDM, движение по графу | A | agent | M4-09 | heavy | review |
| [M5-02](A-engine/M5-02.md) | Перекрёстки: конфликтные зоны, приоритет, кластеры | A | agent | M5-01 | heavy | review |
| [M5-03](A-engine/M5-03.md) | Выбор полосы, перестроение и слияние | A | agent | M5-01, M4-11 | heavy | review |
| [M5-04](A-engine/M5-04.md) | Маршрутизация по времени, иерархия и разброс водителей | A | agent | M4-09, M5-01 | heavy | todo |
| [M5-05](A-engine/M5-05.md) | Обратная связь загрузки и оверлей загруженности | A | agent | M5-04 | standard | todo |
| [M5-06](A-engine/M5-06.md) | Генерация поездок, часы пик и внешние связи | A | agent | M5-04, B-19, M4-29 | standard | todo |
| [M5-07](A-engine/M5-07.md) | Анти-застревание и закрытие полос | A | agent | M5-02, M5-03 | standard | todo |
| [M5-08](A-engine/M5-08.md) | Отрисовка машин | A | agent | M5-01, M0-03 | standard | todo |
| [M5-09](A-engine/M5-09.md) | Отладочные оверлеи трафика | A | agent+human | M5-05, M5-06, M5-08 | standard | todo |
| [M5-10](A-engine/M5-10.md) | Стресс-тест трафика на Android: S1, S2, S5, S4b | A | agent+human | M5-07, M5-08, M5-09, M4-14 | standard | todo |

### M7

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [C-01](C-buildings/C-01.md) | Схема описания здания и валидатор | C | agent | M0-01, M0-02 | heavy | done |
| [C-02](C-buildings/C-02.md) | Генератор: геометрия | C | agent | C-01 | standard | todo |
| [C-03](C-buildings/C-03.md) | Генератор: текстуры фасадов | C | agent | C-02 | standard | todo |
| [C-04](C-buildings/C-04.md) | Headless-рендер | C | agent | M0-07, C-02 | standard | todo |
| [C-05](C-buildings/C-05.md) | Тестовые описания зданий | C | agent+human | C-01, C-02, C-03 | standard | todo |
| [C-06](C-buildings/C-06.md) | Стартовая библиотека модулей фасадов | C | human | C-03 | standard | todo |
| [C-07](C-buildings/C-07.md) | MCP-сервер инструментов | C | agent | C-01, C-02, C-03, C-04 | standard | todo |
| [C-08](C-buildings/C-08.md) | Агентный флоу, критик, галерея | C | agent+human | C-07, C-05 | standard | todo |

### Поток E

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [E-01](E-extras/E-01.md) | Импорт ручного GeoTIFF (CLI) | E | agent+human | B-01, B-02 | standard | todo |
| [E-02](E-extras/E-02.md) | Открытие импортированных карт в игре | E | agent+human | B-03, B-08, E-01 | standard | todo |
| [E-03](E-extras/E-03.md) | Экспериментальный бесконечный мир | E | agent+human | B-05, B-09, B-11 | standard | todo |

### Поток T

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [T-01](T-tooling/T-01.md) | Задачи как данные: front matter, генерация BOARD, проверка | T | agent | — | heavy | review |
| [T-02](T-tooling/T-02.md) | CLI `pnpm task`: ready, show, start, review, done, accept, reject, new | T | agent | T-01 | standard | review |
| [T-03](T-tooling/T-03.md) | Команды пользователя: slash-команды и prompt-файлы | T | agent | T-02 | standard | review |
| [T-04](T-tooling/T-04.md) | Уровни проверок: области, теги, check:fast и test:affected | T | agent | — | heavy | review |
| [T-05](T-tooling/T-05.md) | Ускорение Playwright: параллельность, сервер, WASM, отчёт | T | agent | T-04 | standard | in-progress |
| [T-06](T-tooling/T-06.md) | `pnpm scene`: рендер одной сцены в PNG и реестр сцен | T | agent | T-05 | standard | in-progress |
| [T-07](T-tooling/T-07.md) | Геометрия дорог хэшами вместо части скриншотов | T | agent | T-04 | heavy | in-progress |
| [T-08](T-tooling/T-08.md) | Навигация: CODEMAP, глоссарий, якоря спек, AGENTS.md для apps/game | T | agent | T-06 | standard | review |
| [T-09](T-tooling/T-09.md) | Консолидация спек: только текущее состояние | T | agent+human | T-08 | heavy | review |
| [T-10](T-tooling/T-10.md) | Скилы-рецепты | T | agent | T-02, T-04, T-06 | standard | review |
| [T-11](T-tooling/T-11.md) | CI: быстрые проверки на push, визуальные по расписанию; хук Claude Code | T | agent | T-04, T-05 | standard | review |
| [T-12](T-tooling/T-12.md) | Пилот: доска и приёмка новой схемой | T | agent+human | T-03, T-10 | standard | review |

## Ворота этапов (закрывает человек)

| Этап | Условие |
|---|---|
| M0 | M0-01…M0-05, M0-07, M0-09, M0-10, M0-11 done; браузерная/CI-приёмка и PWA на Azure без нативной сборки |
| M1 | M1-01…M1-09 done; замеры на Android перенесены в M3 |
| M2 | B-01…B-13 done; генерация по seed в игре через меню, 5 пресетов × 3 seed без артефактов, естественные берега, равнины/горы/вода под градострой, реки по стоку, процедурные деревья, автосохранение одного мира |
| M3 | M3-01…M3-04 done; независимый этап нативной сборки и проверок на Android |
| M4 | M4-01…M4-09, M4-11…M4-44 и B-19, B-20, M1-13 done (M4-10 отменена); S4 и время S4b замерены на Android (M4-14) |
| M5 | M5-01…M5-10 done; S1, S2, S5 и трафик на ручной развязке S4b замерены на Android (M5-10) |
| M7 (старт) | C-01…C-08 done, метрики на 10 референсах |

## Крупно (расписать позже)

| Этап | Содержание |
|---|---|
| M6 | Стиль, пропсы, UI «инструменты градостроителя», режим следования за транспортом; ориентация экрана (Q11), сценарий `props_dense` |
| M7 (продолжение) | Схема и упаковка ассета по `41`, валидатор + негативные тесты и CI по `42`, каталог (поиск, дубликаты, добавление только после утверждения), подключение этих шагов в флоу C-08; пакетная очередь с лимитами/кэшем/журналами; S6 и S11 на 30 референсах |
| M8 | Здания в мире: цоколи, террасы, сокеты, поездки |
| M9 | Go/no-go: полный прогон S1–S12 (кроме S10, перенесённого в E), включая память, S7 (нагрев) и `soak`; S3 отложен до iOS-сборки (Q24) |

## Порядок старта

Начальный порядок: **M0-01** → **M0-02** и **B-02** → **M1-09** → **C-01**
(чанковый слой зданий). Актуальные зависимости остальных задач — в таблице выше.
