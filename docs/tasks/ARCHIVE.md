# Архив закрытых задач

Задачи со статусом `done` или `cancelled`, закрытые не менее 14 дней назад.

| ID | Задача | Поток | Исполнитель | Зависит от | Сложность | Статус |
|---|---|---|---|---|---|---|
| [B-01](B-maps/B-01.md) | Нормализатор map-core | B | agent | M0-01, M0-02 | standard | done |
| [B-02](B-maps/B-02.md) | Формат мира | B | agent | M0-01 | standard | done |
| [B-03](B-maps/B-03.md) | Импорт PNG карты высот (CLI) | B | agent | B-01, B-02 | standard | done |
| [B-04](B-maps/B-04.md) | Генератор и пресеты | B | agent | B-01, B-02 | standard | done |
| [B-05](B-maps/B-05.md) | Генерация карты по seed в игре | B | agent+human | B-06, M1-07, M0-07 | standard | done |
| [B-06](B-maps/B-06.md) | Генератор под градострой | B | agent+human | B-04, M1-06 | standard | done |
| [B-07](B-maps/B-07.md) | Эрозия и реки конечных карт | B | agent | B-06, B-05, M1-06 | standard | done |
| [B-10](B-maps/B-10.md) | Естественные формы рельефа и вариативность поверхности | B | agent | B-05, B-06, M1-04 | standard | done |
| [B-11](B-maps/B-11.md) | Гидрология конечных карт по накоплению стока | B | agent | B-07, B-10, M1-06 | standard | done |
| [B-12](B-maps/B-12.md) | Детерминированная растительность и деревья | B | agent | B-05, M1-03, M1-04 | standard | done |
| [B-13](B-maps/B-13.md) | Локальный масштаб рек и форм рельефа на больших картах | B | agent | B-06, B-10, B-11 | standard | done |
| [B-14](B-maps/B-14.md) | Горные хребты без разрывов, масштаб гор и снежные вершины | B | agent | B-06, B-10, B-11, B-13, M1-04 | standard | done |
| [B-15](B-maps/B-15.md) | Морское побережье и эстуарии | B | agent | B-06, B-10, B-11, B-13, B-14 | standard | done |
| [C-01](C-buildings/C-01.md) | Схема описания здания и валидатор | C | agent | M0-01, M0-02 | heavy | done |
| [M0-01](A-engine/M0-01.md) | Монорепозиторий и инструменты | A | agent | — | standard | done |
| [M0-02](A-engine/M0-02.md) | Константы и codegen | A | agent | M0-01 | standard | done |
| [M0-03](A-engine/M0-03.md) | Сцена Babylon и камера | A | agent | M0-01, M0-02 | standard | done |
| [M0-04](A-engine/M0-04.md) | Rust-ядро в Web Worker | A | agent | M0-01, M0-02 | standard | done |
| [M0-05](A-engine/M0-05.md) | Пустая чанковая карта и стриминг-каркас | A | agent | M0-03, M0-04 | standard | done |
| [M0-07](A-engine/M0-07.md) | Playwright: визуальные тесты | A | agent | M0-03 | standard | done |
| [M0-09](A-engine/M0-09.md) | Проверка камеры в мобильном браузере | A | agent+human | M0-03, M0-04 | standard | done |
| [M0-10](A-engine/M0-10.md) | PWA, Azure Static Web Apps и обновление по кнопке | A | agent+human | M0-04, M0-07 | standard | done |
| [M0-11](A-engine/M0-11.md) | Технические настройки графики и сглаживание при вращении | A | agent+human | M0-03, M0-05 | standard | done |
| [M1-01](A-engine/M1-01.md) | Модель данных мира | A | agent | M0-04, M0-05, B-02 | standard | done |
| [M1-02](A-engine/M1-02.md) | Операции рельефа | A | agent | M1-01, M1-09 | standard | done |
| [M1-03](A-engine/M1-03.md) | Меш рельефа | A | agent | M1-01, M0-07 | standard | done |
| [M1-04](A-engine/M1-04.md) | Материал рельефа и палитра | A | agent+human | M1-03 | standard | done |
| [M1-06](A-engine/M1-06.md) | Тайловая модель воды | A | agent | M1-02 | standard | done |
| [M1-07](A-engine/M1-07.md) | Отрисовка воды | A | agent+human | M1-06, M1-04 | standard | done |
| [M1-08](A-engine/M1-08.md) | Отладочные инструменты рельефа и воды | A | agent+human | M1-02, M1-06 | standard | done |
| [M1-09](A-engine/M1-09.md) | Инициализация мира и доступ к чанкам в Sim Worker | A | agent | M0-05, M1-01, B-02 | standard | done |
| [M1-11](A-engine/M1-11.md) | Контракт сохранения ручного типа стены | A | agent | B-02, M1-01, M1-09 | heavy | done |
| [M4-10](A-engine/M4-10.md) | Широкие дороги, переходы и улучшение на месте | A | agent | — | standard | cancelled |
| [M4-15](A-engine/M4-15.md) | Резкие повороты вместо дуг: каталог и протокол | A | agent | M4-03 | standard | done |
| [M4-16](A-engine/M4-16.md) | Контракт выбора дороги на двух уровнях | A | agent | M4-02 | standard | done |
