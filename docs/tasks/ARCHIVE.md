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
| [B-19](B-maps/B-19.md) | Магистрали на конечной карте | B | agent | B-06, M4-06, M4-17, M4-18, M4-21, M4-37, M4-38 | heavy | done |
| [B-20](B-maps/B-20.md) | Генерация кольца тумана | B | agent | B-06, B-19 | heavy | done |
| [C-01](C-buildings/C-01.md) | Схема описания здания и валидатор | C | agent | M0-01, M0-02 | heavy | done |
| [C-25](C-buildings/C-25.md) | Минимальный валидатор ассета и регистрация в каталоге | C | agent | C-02, C-03 | standard | done |
| [C-27](C-buildings/C-27.md) | Бюджеты LOD в валидаторе и оркестраторе | C | agent | C-26, C-25, C-20 | standard | done |
| [C-37](C-buildings/C-37.md) | Подъезд к парковке участка от края footprint | C | agent | — | standard | done |
| [C-50](C-buildings/C-50.md) | Произвольные формы в плане: проверка пакета, заметки, план масс | C | agent | C-49 | heavy | done |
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
| [M1-05](A-engine/M1-05.md) | Стены, обрывы, набережные | A | agent | M1-02, M1-03, M1-06, M1-11, M4-03, M1-12 | standard | done |
| [M1-06](A-engine/M1-06.md) | Тайловая модель воды | A | agent | M1-02 | standard | done |
| [M1-07](A-engine/M1-07.md) | Отрисовка воды | A | agent+human | M1-06, M1-04 | standard | done |
| [M1-08](A-engine/M1-08.md) | Отладочные инструменты рельефа и воды | A | agent+human | M1-02, M1-06 | standard | done |
| [M1-09](A-engine/M1-09.md) | Инициализация мира и доступ к чанкам в Sim Worker | A | agent | M0-05, M1-01, B-02 | standard | done |
| [M1-11](A-engine/M1-11.md) | Контракт сохранения ручного типа стены | A | agent | B-02, M1-01, M1-09 | heavy | done |
| [M1-12](A-engine/M1-12.md) | Слой занятости зданий в мире | A | agent | B-02, M1-09, M4-02 | heavy | done |
| [M1-13](A-engine/M1-13.md) | Кольцо тумана: стриминг, блокировка, рендер, граница камеры | A | agent | B-20, M1-04 | heavy | done |
| [M4-01](A-engine/M4-01.md) | Каталог кусков дорог и разъёмов | A | agent | M0-02, M1-01 | heavy | done |
| [M4-02](A-engine/M4-02.md) | Контракт: секция roads v1 и команды дорог | A | agent | M4-01, B-02, M1-09 | standard | done |
| [M4-03](A-engine/M4-03.md) | Тайловый слой дорог и автостыковка | A | agent | M4-01, M4-02, M4-16 | heavy | done |
| [M4-04](A-engine/M4-04.md) | Протягивание дороги и предпросмотр | A | agent | M4-03, M4-15 | heavy | done |
| [M4-05](A-engine/M4-05.md) | Дороги на рельефе: уклон, выемки, насыпи | A | agent | M4-04, M1-05 | heavy | done |
| [M4-06](A-engine/M4-06.md) | Мосты: режимы высоты, опоры, зазоры | A | agent | M4-05 | heavy | done |
| [M4-10](A-engine/M4-10.md) | Широкие дороги, переходы и улучшение на месте | A | agent | — | standard | cancelled |
| [M4-15](A-engine/M4-15.md) | Резкие повороты вместо дуг: каталог и протокол | A | agent | M4-03 | standard | done |
| [M4-16](A-engine/M4-16.md) | Контракт выбора дороги на двух уровнях | A | agent | M4-02 | standard | done |
| [M4-17](A-engine/M4-17.md) | Диагонали 45°: куски, занятость, планировщик | A | agent | M4-04 | heavy | done |
| [M4-18](A-engine/M4-18.md) | Склейка параллельных односторонних дорог | A | agent | M4-04, M4-17 | heavy | done |
| [M4-19](A-engine/M4-19.md) | Перекрёстки разных типов и примыкания к шоссе | A | agent | M4-04, M4-18 | heavy | done |
| [M4-20](A-engine/M4-20.md) | Перекрёсток диагонали с прямой (T и X под 45°) | A | agent | M4-17, M4-19 | heavy | done |
| [M4-23](A-engine/M4-23.md) | Подменю инструмента, ✕ и общая отмена | A | agent | M4-22 | standard | done |
| [M4-27](A-engine/M4-27.md) | Приглушение дорог других уровней | A | agent | M4-25, M4-07, M4-08 | standard | done |
| [M4-29](A-engine/M4-29.md) | Раздел «Отладка»: метки поездок и отладочные инструменты | A | agent | M4-23 | heavy | done |
| [M4-31](A-engine/M4-31.md) | Состояние истории ядра в Worker-протоколе | A | agent | M4-23 | heavy | done |
| [M4-32](A-engine/M4-32.md) | Структурированные причины отказов Worker | A | agent | M4-23 | heavy | done |
| [M4-34](A-engine/M4-34.md) | Контракт сохранения ручных пропсов | A | agent | B-02 | heavy | done |
| [M4-35](A-engine/M4-35.md) | Перекрёстки: без разметки, пешеходные переходы, окно перекрёстка | A | agent | M4-19, M4-23 | heavy | done |
| [M4-36](A-engine/M4-36.md) | Анархия шоссе: пересечения в одном уровне | A | agent | M4-19, M4-20 | heavy | done |
| [M4-37](A-engine/M4-37.md) | Рампы и высота мостов | A | agent | M4-25, M4-06 | heavy | done |
| [M4-38](A-engine/M4-38.md) | Общий профиль высоты склеенных и парных проезжих частей | A | agent | M4-18, M4-25 | heavy | done |
| [M4-40](A-engine/M4-40.md) | Постройка поверх по рангам, без меню долгого тапа | A | agent | M4-26 | standard | done |
| [M4-41](A-engine/M4-41.md) | Снос: переключатель «Под мостом» | A | agent | M4-28 | heavy | done |
