# Доска задач

> Генерируется командой `pnpm task board`; не править руками.

Статусы: `todo` → `in-progress` → `review` → `done`; `cancelled` — отменена.
Задачи берутся по зависимостям из front matter; `review` не блокирует следующую задачу.

## Задачи по этапам

### M1

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M1-10](A-engine/M1-10.md) | LOD процедурных деревьев | A | agent | B-12, M0-03 | standard | review |

### M2

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [B-08](B-maps/B-08.md) | Простейшее меню новой игры | B | agent+human | B-05 | standard | review |
| [B-09](B-maps/B-09.md) | Автосохранение одного мира в браузере | B | agent+human | B-07, B-08 | standard | review |
| [B-16](B-maps/B-16.md) | Визуальное сглаживание берегов | B | agent | M1-07, B-15 | standard | review |
| [B-17](B-maps/B-17.md) | Скругление границ поверхностей | B | agent | M1-04, B-14, B-16 | standard | review |
| [B-18](B-maps/B-18.md) | Плавный градиент глубины воды | B | agent | M1-07, B-16 | standard | review |
| [B-21](B-maps/B-21.md) | Магистрали в обход возвышенностей | B | agent | B-19, B-20 | heavy | review |
| [B-22](B-maps/B-22.md) | Биомы природных пропсов при генерации мира | B | agent | B-12, C-18 | standard | review |
| [B-23](B-maps/B-23.md) | Удаление природных пропсов под зданием при постройке | B | agent | B-22 | standard | review |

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
| [M4-07](A-engine/M4-07.md) | Меши дорог на земле | A | agent | M4-19, M4-17, M1-03 | standard | review |
| [M4-08](A-engine/M4-08.md) | Меши мостов, опор и устоев | A | agent | M4-06, M4-07 | standard | review |
| [M4-09](A-engine/M4-09.md) | Граф полос, перестроение в склейке, кластеры перекрёстков | A | agent | M4-18, M4-19, M4-15 | heavy | review |
| [M4-11](A-engine/M4-11.md) | Съезды и развязки на склейке | A | agent | M4-06, M4-18, M4-19 | heavy | review |
| [M4-12](A-engine/M4-12.md) | Чертежи и встроенные шаблоны развязок | A | agent | M4-11 | standard | review |
| [M4-13](A-engine/M4-13.md) | UI инструмента дорог | A | agent+human | M4-17, M4-18, M4-06 | standard | review |
| [M4-14](A-engine/M4-14.md) | Приёмка дорог на устройстве: S4, S4b, замеры | A | agent+human | M4-12, M4-13, M4-21, M3-03, M4-30 | standard | todo |
| [M4-21](A-engine/M4-21.md) | Отбойник между встречными шоссе | A | agent | M4-18 | standard | review |
| [M4-22](A-engine/M4-22.md) | Панель инструментов и реестр | A | agent | M4-13 | standard | review |
| [M4-24](A-engine/M4-24.md) | Инструменты рельефа в новой панели | A | agent | M4-23 | standard | review |
| [M4-25](A-engine/M4-25.md) | Ядро: уровни, постоянная высота, конечный уровень, линейки, стыковка | A | agent | M4-06, M4-11, M4-17 | heavy | review |
| [M4-26](A-engine/M4-26.md) | UI дорог: фазы подменю, линейки, завершение сегмента | A | agent | M4-23, M4-25 | standard | review |
| [M4-28](A-engine/M4-28.md) | Снос областью | A | agent | M4-23, M1-12, M4-33, M4-34, M4-29, B-19 | heavy | review |
| [M4-30](A-engine/M4-30.md) | Приёмка интерфейса инструментов на телефоне | A | agent+human | M4-24, M4-26, M4-27, M4-28, M4-29, M3-01 | standard | todo |
| [M4-33](A-engine/M4-33.md) | Хранение снесённой процедурной растительности | A | agent | B-02, B-12, M1-11 | heavy | review |
| [M4-39](A-engine/M4-39.md) | Склейка съезда с шоссе и стык съезда на 90° | A | agent | M4-18, M4-11 | heavy | review |
| [M4-42](A-engine/M4-42.md) | Текстуры дорог и бетонные опоры мостов | A | agent | M4-07, M4-08, M4-37 | heavy | review |
| [M4-43](A-engine/M4-43.md) | Баг: полоса разгона выглядит как отдельная дорога, нет сужения | A | agent | M4-39, M4-42 | heavy | review |
| [M4-44](A-engine/M4-44.md) | Баг: старая текстура обочин у шоссе, региональных и съездов | A | agent | M4-42 | standard | review |
| [M4-45](A-engine/M4-45.md) | Баг: сужение полосы разгона стоит на тайл раньше конца съезда | A | agent | M4-43 | heavy | review |
| [M4-46](A-engine/M4-46.md) | Улучшение: сглаживание острых углов на стыках дорог | A | agent | M4-43, M4-44 | heavy | review |
| [M4-47](A-engine/M4-47.md) | Постановка шаблонов развязок в панели | A | agent | M4-12, M4-22, M4-23 | standard | todo |

### M5

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M5-01](A-engine/M5-01.md) | Ядро агентов: SoA, IDM, движение по графу | A | agent | M4-09 | heavy | review |
| [M5-02](A-engine/M5-02.md) | Перекрёстки: конфликтные зоны, приоритет, кластеры | A | agent | M5-01 | heavy | review |
| [M5-03](A-engine/M5-03.md) | Выбор полосы, перестроение и слияние | A | agent | M5-01, M4-11 | heavy | review |
| [M5-04](A-engine/M5-04.md) | Маршрутизация по времени, иерархия и разброс водителей | A | agent | M4-09, M5-01 | heavy | review |
| [M5-05](A-engine/M5-05.md) | Обратная связь загрузки и оверлей загруженности | A | agent | M5-04 | standard | review |
| [M5-06](A-engine/M5-06.md) | Генерация поездок, часы пик и внешние связи | A | agent | M5-04, B-19, M4-29 | standard | in-progress |
| [M5-07](A-engine/M5-07.md) | Анти-застревание и закрытие полос | A | agent | M5-02, M5-03 | standard | review |
| [M5-08](A-engine/M5-08.md) | Отрисовка машин | A | agent | M5-01, M0-03 | standard | review |
| [M5-09](A-engine/M5-09.md) | Отладочные оверлеи трафика | A | agent+human | M5-05, M5-06, M5-08, M5-25 | standard | review |
| [M5-10](A-engine/M5-10.md) | Стресс-тест трафика на Android: S1, S2, S5, S4b | A | agent+human | M5-07, M5-08, M5-09, M4-14, M5-37, M5-41, M5-40 | standard | todo |
| [M5-11](A-engine/M5-11.md) | Баг: у рампы-моста на повороте 90° нет ограждения с одной стороны | A | agent | M4-37, M4-42 | standard | review |
| [M5-12](A-engine/M5-12.md) | Баг: диагонали рампы уровня ≥ 1 доступны не всегда | A | agent | M4-37, M4-39 | heavy | review |
| [M5-13](A-engine/M5-13.md) | Баг: опоры диагонали рампы-моста не похожи на опоры моста | A | agent | M4-37, M4-42 | standard | review |
| [M5-14](A-engine/M5-14.md) | Баг: текстура верхнего моста поворачивается при пересечении мостов | A | agent | M4-42 | standard | review |
| [M5-15](A-engine/M5-15.md) | Баг: съезд не склеивается с региональной магистралью | A | agent | M4-39 | standard | review |
| [M5-16](A-engine/M5-16.md) | Баг: пешеходные переходы выглядят сеткой поверх перекрёстка | A | agent | M4-35 | standard | review |
| [M5-17](A-engine/M5-17.md) | Баг: постройка поверх рушит стыки; стыковка недоступна в фазе 2 | A | agent | M4-40, M4-26 | heavy | review |
| [M5-18](A-engine/M5-18.md) | Плавные кадры трафика и видимые метки поездок | A | agent | — | heavy | review |
| [M5-19](A-engine/M5-19.md) | Перекрёстки на мостах и примыкание съезда к углу | A | agent | — | heavy | review |
| [M5-20](A-engine/M5-20.md) | Контракт интенсивности, паузы и часов симуляции | A | agent | — | heavy | review |
| [M5-21](A-engine/M5-21.md) | Плотность трафика, часы и заполнение маршрутов при загрузке | A | agent | M5-20 | heavy | review |
| [M5-22](A-engine/M5-22.md) | Наклон транспорта на склонах и рампах | A | agent | M5-08 | standard | review |
| [M5-23](A-engine/M5-23.md) | Баг: мигание машин при изменении маркеров и лишнее торможение на шоссе | A | agent | — | heavy | review |
| [M5-24](A-engine/M5-24.md) | Баг: подвисание игры при показе линеек дороги | A | agent | — | heavy | review |
| [M5-25](A-engine/M5-25.md) | Контракт отладки трафика Worker и стабильные ID машин | A | agent | M5-05, M5-06, M5-08 | standard | review |
| [M5-26](A-engine/M5-26.md) | Баг: односторонняя дорога у угла двусторонней — все допустимые повороты | A | agent | — | standard | review |
| [M5-27](A-engine/M5-27.md) | Баг: рампы-мосты над шоссе склеиваются под мостом | A | agent | — | standard | review |
| [M5-28](A-engine/M5-28.md) | Баг: транспорт сторонится угла примыкания рампы к шоссе | A | agent | — | standard | in-progress |
| [M5-29](A-engine/M5-29.md) | Кастомный тайл раздвоения шоссе (2 полосы на 2 рампы) | A | agent | — | standard | review |
| [M5-30](A-engine/M5-30.md) | Плавные развилки и слияния шоссе | A | agent | — | heavy | review |
| [M5-31](A-engine/M5-31.md) | Плавная развилка и слияние шоссе на две рампы | A | agent | M5-29 | standard | review |
| [M5-32](A-engine/M5-32.md) | Батч дальних силуэтов пропсов участков | A | agent | — | heavy | review |
| [M5-33](A-engine/M5-33.md) | Батч машин на участках вдали | A | agent | — | standard | review |
| [M5-34](A-engine/M5-34.md) | Объединение частей LOD1 зданий | A | agent | — | heavy | review |
| [M5-35](A-engine/M5-35.md) | Стриминг чанков на дальнем зуме без лишних мешей | A | agent | — | standard | review |
| [M5-36](A-engine/M5-36.md) | Здания в игре: запечённый LOD1 и батч коробок LOD2 по чанку | A | agent | C-26, M5-34, M5-35 | heavy | review |
| [M5-37](A-engine/M5-37.md) | Тестовый город для замеров трафика: плато, сеть дорог, источники поездок | A | agent | M5-06, M4-12, M4-28, M4-29 | heavy | review |
| [M5-38](A-engine/M5-38.md) | Диагностика трафика: разбивка тика, причины остановок, события воркеров | A | agent | M5-37 | heavy | review |
| [M5-39](A-engine/M5-39.md) | Отдельный воркер трафика: свой таймер, кадры без запроса, граф изменениями | A | agent | M5-41, M5-40 | heavy | todo |
| [M5-40](A-engine/M5-40.md) | Уровни детализации симуляции: мезо-очереди и переходы микро ↔ мезо | A | agent | M5-45, M5-49 | heavy | review |
| [M5-41](A-engine/M5-41.md) | Маршрут по графу дорог: кэш пар, бюджет по времени, полоса на месте | A | agent | M5-43 | heavy | review |
| [M5-42](A-engine/M5-42.md) | Исследование: многопоточная симуляция трафика | A | agent+human | M5-40, M5-44 | heavy | todo |
| [M5-43](A-engine/M5-43.md) | Диагностика трафика: максимум за интервал, причины остановок, колонки маршрутизации | A | agent | M5-38 | standard | review |
| [M5-44](A-engine/M5-44.md) | Оптимизации движения: списки по полосам, пропуск свободных машин | A | agent | M5-41 | standard | todo |
| [M5-45](A-engine/M5-45.md) | Кэш маршрутов по ячейкам назначения для 4096 маркеров | A | agent | M5-41 | heavy | review |
| [M5-46](A-engine/M5-46.md) | Загрузка карт с большой сетью дорог: этапы по времени и ускорение | A | agent | M5-37 | standard | review |
| [M5-47](A-engine/M5-47.md) | Тестовый город: цель — машины одновременно в пик | A | agent | M5-37 | standard | review |
| [M5-48](A-engine/M5-48.md) | Очередь маршрутов: локальный граф ячейки, без потери поездок | A | agent | M5-45 | standard | review |
| [M5-49](A-engine/M5-49.md) | Тёплый старт трафика: машины на улицах сразу после загрузки | A | agent | M5-48 | standard | review |
| [M5-50](A-engine/M5-50.md) | Сохранение трафика: версионированная секция в сейве | A | agent | M5-40 | standard | review |

### M6

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [M6-01](A-engine/M6-01.md) | Планета главного меню: материки, облака, атмосфера, космос | A | agent | — | heavy | review |
| [M6-02](A-engine/M6-02.md) | Несколько городов: слоты сохранений, камера, точка на планете | A | agent | M6-01 | heavy | review |
| [M6-03](A-engine/M6-03.md) | Фоновая загрузка города из меню и плашка прогресса | A | agent | M6-02 | standard | review |
| [M6-04](A-engine/M6-04.md) | Пролёт сквозь облака в город и обратно | A | agent | M6-10 | heavy | review |
| [M6-05](A-engine/M6-05.md) | Демо главного меню: полировка и приёмка на телефоне | A | agent+human | M6-04, M6-11 | standard | review |
| [M6-06](A-engine/M6-06.md) | Контракт проверки и подтверждения размещения зданий | A | agent | — | heavy | done |
| [M6-07](A-engine/M6-07.md) | Дизеринг LOD и интерактивное строительство зданий | A | agent | M6-06 | heavy | review |
| [M6-08](A-engine/M6-08.md) | Адаптивная композиция и пиксельные указатели главного меню | A | agent | M6-02 | heavy | review |
| [M6-09](A-engine/M6-09.md) | Единый выбор города и наведение планеты на маркер | A | agent | M6-02 | heavy | review |
| [M6-10](A-engine/M6-10.md) | Интеграция выбора города с фоновой загрузкой | A | agent | M6-03, M6-08, M6-09 | heavy | review |
| [M6-11](A-engine/M6-11.md) | Явная загрузка города, точка нового города и прогресс на планете | A | agent | M6-04, M6-10 | heavy | review |
| [M6-12](A-engine/M6-12.md) | UI v4: общая тема, ассеты и элементы управления | A | agent | M6-05 | standard | review |
| [M6-13](A-engine/M6-13.md) | UI v4: новый город и настройки на общих компонентах | A | agent | M6-12 | standard | review |
| [M6-14](A-engine/M6-14.md) | UI v4: звуки действий и интеграция с пролётом | A | agent | M6-12, M6-11 | standard | review |
| [M6-15](A-engine/M6-15.md) | UI v4: автотесты, визуальная и мобильная приёмка | A | agent | M6-12, M6-13, M6-14 | standard | review |
| [M6-16](A-engine/M6-16.md) | Обновление меню инструментов строительства | A | agent | C-61 | standard | review |
| [M6-17](A-engine/M6-17.md) | Показ данных: поле, окраска зданий, столбики и линии | A | agent | M6-20 | heavy | review |
| [M6-18](A-engine/M6-18.md) | Кнопка и список слоёв; слои зон и пробок | A | agent | M6-17, C-61 | standard | review |
| [M6-19](A-engine/M6-19.md) | Карточка здания | A | agent | C-60, C-64 | standard | review |
| [M6-20](A-engine/M6-20.md) | Белый мир: режим рендера для информационных слоёв | A | agent | — | heavy | review |
| [M6-21](A-engine/M6-21.md) | Диагностические фазы создания обычного мира в Worker и Rec | A | agent | — | standard | review |
| [M6-22](A-engine/M6-22.md) | Производительность мобильного рендера: инстансинг, загрузка, диагностика | A | agent | — | heavy | done |
| [M6-23](A-engine/M6-23.md) | Визуальная стройка зданий: рост фасада, плита, леса и башенный кран | A | agent | M6-07 | heavy | review |
| [M6-24](A-engine/M6-24.md) | Восемь групп панели инструментов | A | agent | — | standard | review |
| [M6-25](A-engine/M6-25.md) | Панель разработчика внизу экрана | A | agent | M6-24 | standard | review |
| [M6-26](A-engine/M6-26.md) | Покрытия: земля, песок, камень, трава, мощение, плитка | A | agent | M6-24 | standard | review |
| [M6-27](A-engine/M6-27.md) | Посадка растений | A | agent | M6-24 | standard | todo |
| [M6-28](A-engine/M6-28.md) | Информация о здании при выборе места | A | agent | C-75 | standard | review |

### M7

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [C-02](C-buildings/C-02.md) | Генератор: геометрия | C | agent | C-01 | standard | review |
| [C-03](C-buildings/C-03.md) | Генератор: текстуры фасадов | C | agent | C-02 | standard | review |
| [C-04](C-buildings/C-04.md) | Headless-рендер | C | agent | M0-07, C-02 | standard | review |
| [C-05](C-buildings/C-05.md) | Тестовый набор референсов и метрики пайплайна | C | agent+human | C-20, C-21, C-22, C-23, C-25 | standard | todo |
| [C-06](C-buildings/C-06.md) | Стартовая библиотека модулей фасадов | C | human | C-03 | standard | todo |
| [C-07](C-buildings/C-07.md) | MCP-сервер: тонкая обёртка над CLI пайплайна | C | agent | C-20, C-21, C-22, C-23, C-24, C-25 | standard | todo |
| [C-08](C-buildings/C-08.md) | Скил строителя и пилотный прогон пайплайна | C | agent+human | C-05, C-24 | heavy | in-progress |
| [C-09](C-buildings/C-09.md) | Необязательная атрибуция своих и CC0-референсов | C | agent | C-01 | standard | review |
| [C-10](C-buildings/C-10.md) | Территория участка здания: покрытия и деревья | C | agent | C-04 | standard | review |
| [C-11](C-buildings/C-11.md) | Плейсхолдер парковки со случайным заполнением по типу транспорта | C | agent | C-10 | standard | review |
| [C-12](C-buildings/C-12.md) | Школа 4×4 тайла по референсу | C | agent | C-10, C-11 | standard | review |
| [C-13](C-buildings/C-13.md) | Debug-размещение зданий и их рендер на карте | C | agent | C-12 | standard | review |
| [C-14](C-buildings/C-14.md) | Школа 5×3 по листу дизайна: фасады масс и новые модули | C | agent | C-13 | standard | review |
| [C-15](C-buildings/C-15.md) | Добавить палитру материалов зданий | C | agent | C-14 | standard | review |
| [C-16](C-buildings/C-16.md) | Освещение участка и один уровень LOD зданий и пропсов | C | agent | C-14 | standard | review |
| [C-17](C-buildings/C-17.md) | Каталог природных и дворовых пропсов с LOD | C | agent | C-16 | standard | review |
| [C-18](C-buildings/C-18.md) | Пиксельная фактура крон деревьев и правило фактуры материалов | C | agent | C-17 | standard | review |
| [C-19](C-buildings/C-19.md) | Школа: каталожные пропсы участка и зернистые покрытия и крыши | C | agent | C-17, C-18 | standard | review |
| [C-20](C-buildings/C-20.md) | Оркестратор реконструкции: рабочая папка, версии, журнал | C | agent | C-01, C-02, C-04 | heavy | review |
| [C-21](C-buildings/C-21.md) | Цвета из референса: `img.sample_colors` и `evidence.json` | C | agent | C-20 | standard | review |
| [C-22](C-buildings/C-22.md) | Субагент-критик со схемой ответа | C | agent | C-20 | standard | review |
| [C-23](C-buildings/C-23.md) | Ракурс референса по пресетам камеры | C | agent | C-20, C-04 | standard | review |
| [C-24](C-buildings/C-24.md) | Галерея утверждения, accept/reject и примеры для скила | C | agent+human | C-20, C-22, C-25 | standard | review |
| [C-26](C-buildings/C-26.md) | Три уровня детализации в генераторе и метаданные `asset.json` | C | agent | C-02, C-03 | heavy | review |
| [C-28](C-buildings/C-28.md) | Рендер уровней и раздел «Уровни детализации» в галерее | C | agent | C-26, C-27, C-24 | standard | review |
| [C-29](C-buildings/C-29.md) | Утопленный первый этаж и отдельные пилоны фасада | C | agent | — | standard | review |
| [C-30](C-buildings/C-30.md) | Разновысотные фасадные ярусы и межъярусные пояса | C | agent | — | standard | cancelled |
| [C-31](C-buildings/C-31.md) | Витраж с непрерывными стойками и спокойными бликами | C | agent | — | standard | cancelled |
| [C-32](C-buildings/C-32.md) | Независимый светлый парапет плоской кровли | C | agent | — | standard | cancelled |
| [C-33](C-buildings/C-33.md) | Настраиваемый выносной козырёк с опорами | C | agent | — | standard | cancelled |
| [C-34](C-buildings/C-34.md) | Модули кровельного оборудования и материалов | C | agent | — | standard | cancelled |
| [C-35](C-buildings/C-35.md) | Нейтральная мелкозернистая фактура плоской кровли | C | agent | — | standard | cancelled |
| [C-36](C-buildings/C-36.md) | Трава участка здания как трава рельефа | C | agent | — | standard | review |
| [C-38](C-buildings/C-38.md) | Набросок формы здания OBJ во флоу реконструкции | C | agent | — | heavy | review |
| [C-39](C-buildings/C-39.md) | Режим по форме: массы и крыши из OBJ, строгая проверка, пробелы формы | C | agent | C-38 | heavy | review |
| [C-40](C-buildings/C-40.md) | Решения по пробелам схемы, критик по режиму, учёт моделей | C | agent | C-39 | standard | review |
| [C-41](C-buildings/C-41.md) | Пакет референса ZIP: безопасная распаковка, раскладка по входам, подсказки из notes.json | C | agent | C-39, C-40 | heavy | review |
| [C-42](C-buildings/C-42.md) | Рендер `visual.glb` пакета для критика и галереи | C | agent | C-41, C-23 | standard | review |
| [C-43](C-buildings/C-43.md) | Blender CLI: обёртка для Windows, doctor, check, views | C | agent+human | C-41 | heavy | review |
| [C-44](C-buildings/C-44.md) | Маршрут «модель»: адаптация пакета в игровой ассет и стилизация текстур | C | agent | C-43, C-26 | heavy | review |
| [C-45](C-buildings/C-45.md) | Запечённые фасады в маршруте «описание» | C | agent | C-44, C-39 | standard | review |
| [C-46](C-buildings/C-46.md) | Маршрут «по картинкам»: строитель сам делает пакет в Blender | C | agent | C-43, C-44 | heavy | review |
| [C-47](C-buildings/C-47.md) | Сохранить рисунок фасадов DETAILS на LOD1 моделей Blender | C | agent | C-44, C-46 | heavy | review |
| [C-48](C-buildings/C-48.md) | Устойчивый импорт пакета: бюджет в check, без тихой смены маршрута, терпимые заметки | C | agent | C-44 | standard | review |
| [C-49](C-buildings/C-49.md) | Текстурные роли материалов и свет окон из текстуры в маршруте «модель» | C | agent | C-48, C-47 | heavy | done |
| [C-51](C-buildings/C-51.md) | Произвольные формы в плане: UV вдоль стен, LOD2-призмы, галерея | C | agent | C-50 | heavy | review |
| [C-52](C-buildings/C-52.md) | Игровые свойства зданий: gameplay.json, справочники, наследование, каталог | C | agent | — | standard | review |
| [C-53](C-buildings/C-53.md) | Студия ассетов: каталог, таблица, карточка с формой и JSON | C | agent | C-52 | heavy | review |
| [C-54](C-buildings/C-54.md) | Студия ассетов: 3D-просмотр здания и виджеты на сцене | C | agent | C-53 | standard | review |
| [C-55](C-buildings/C-55.md) | Декоративные Blender-пропсы для крыш, участков и индустрии | C | agent | C-17 | heavy | review |
| [C-56](C-buildings/C-56.md) | Точки выброса пара для крыш | C | agent | C-55 | standard | review |
| [C-57](C-buildings/C-57.md) | Промпт Blender-агента в студии ассетов | C | agent | C-56 | standard | review |
| [C-58](C-buildings/C-58.md) | Солнечные панели для плоских крыш | C | agent | C-57 | standard | review |
| [C-64](C-buildings/C-64.md) | Классы жителей, работники, этажность у зданий и подсказки внешнего агента | C | agent | C-60 | standard | review |
| [C-65](C-buildings/C-65.md) | Сохранить контраст светлых оконных рам при стилизации моделей | C | agent | C-49 | heavy | done |
| [C-66](C-buildings/C-66.md) | Индустриальные пропсы: тяжёлый дым, вентиляторы, чиллеры, паллеты, погрузчик | C | agent | C-55, C-56 | heavy | review |
| [C-67](C-buildings/C-67.md) | Высокие клумбы с травой и цветами разных форм | C | agent | C-66 | standard | review |
| [C-68](C-buildings/C-68.md) | Разблокировать приёмку и публикацию моделей зданий | C | agent | — | heavy | review |

### M8

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [C-59](C-buildings/C-59.md) | Слой зон: команды, хранение, чанк v5 | C | agent | — | heavy | review |
| [C-60](C-buildings/C-60.md) | Категории по плотности, `growable` и `income` у зданий | C | agent | — | standard | review |
| [C-61](C-buildings/C-61.md) | Инструменты зон: панель, разметка, слой зон | C | agent | C-59, C-60 | standard | review |
| [C-62](C-buildings/C-62.md) | Автозастройка зон и украшения остатков | C | agent | C-59, C-60 | heavy | review |
| [C-63](C-buildings/C-63.md) | Здания как источники поездок | C | agent | C-60 | standard | review |
| [C-69](C-buildings/C-69.md) | Население: заселение, отъезд и хранение | C | agent | C-62, C-63 | heavy | review |
| [C-70](C-buildings/C-70.md) | Работа и время в пути | C | agent | C-69 | heavy | review |
| [C-71](C-buildings/C-71.md) | Спрос по зонам: расчёт, плашка и окно | C | agent | C-70 | standard | review |
| [C-72](C-buildings/C-72.md) | Довольство жителей | C | agent | C-70 | standard | review |
| [C-73](C-buildings/C-73.md) | Рост плотности и доход места | C | agent | C-71, C-72 | heavy | review |
| [C-74](C-buildings/C-74.md) | Образование: места, уровни и рынок труда | C | agent | C-70, C-72 | heavy | review |
| [C-75](C-buildings/C-75.md) | Население и образование в карточке и слоях | C | agent | C-72, C-74, M6-18, M6-19 | standard | review |
| [C-76](C-buildings/C-76.md) | Здания колледжа и университета | C | agent | C-74 | standard | todo |
| [C-77](C-buildings/C-77.md) | Зоны агропромышленности и полей | C | agent | C-73, M6-24 | heavy | todo |
| [C-78](C-buildings/C-78.md) | Потребление и выработка в данных зданий | C | agent | M6-24 | standard | todo |
| [C-79](C-buildings/C-79.md) | Электросеть: линии, подстанции и кабели под дорогами | C | agent | C-78 | heavy | todo |
| [C-80](C-buildings/C-80.md) | Электричество: нагрузка, перегруз, аварии и влияние на город | C | agent | C-79 | heavy | todo |
| [C-81](C-buildings/C-81.md) | Слой электричества, предупреждения и окно «Снабжение» | C | agent | C-80, M6-18, M6-28 | standard | todo |
| [C-82](C-buildings/C-82.md) | Солнце, ветер, пиковые станции и аккумуляторы | C | agent | C-80 | standard | todo |
| [C-83](C-buildings/C-83.md) | Вода и канализация | C | agent | C-80, C-81 | standard | todo |
| [C-84](C-buildings/C-84.md) | Отходы: свалки, заводы и мусоровозы | C | agent | C-83 | standard | todo |
| [C-85](C-buildings/C-85.md) | Модели опор ЛЭП и подстанций | C | agent | C-79 | standard | todo |
| [C-86](C-buildings/C-86.md) | Здания снабжения: станции, водокачки, очистные, отходы | C | agent | C-78 | standard | todo |

### Поток E

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [E-01](E-extras/E-01.md) | Импорт ручного GeoTIFF (CLI) | E | agent+human | B-01, B-02 | standard | todo |
| [E-02](E-extras/E-02.md) | Открытие импортированных карт в игре | E | agent+human | B-03, B-08, E-01 | standard | todo |
| [E-03](E-extras/E-03.md) | Экспериментальный бесконечный мир | E | agent+human | B-05, B-09, B-11 | standard | todo |
| [E-04](E-extras/E-04.md) | Меню нового города и настройки по эскизу, стайл кит HUD, окно паузы, звуки интерфейса | E | agent | — | standard | review |
| [E-05](E-extras/E-05.md) | Правки UI: пауза, звук облаков, единый шрифт, HUD, обновление PWA без системных диалогов | E | agent | — | standard | review |
| [E-06](E-extras/E-06.md) | Разнообразие транспорта: формы и цвета легковых и грузовых машин | E | agent | — | standard | review |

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
| [T-13](T-tooling/T-13.md) | Ускорить агентный цикл и сократить лишние проверки | T | agent | — | heavy | review |
| [T-14](T-tooling/T-14.md) | Оптимизация расхода токенов агентами | T | agent | — | standard | review |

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
