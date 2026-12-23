# 02. Архитектура

## Стек
- **Рендер:** Babylon.js (точная версия в `package.json`), WebGPU → WebGL2.
- **Клиент:** TypeScript strict, Vite; UI — HTML/CSS поверх canvas (Preact/Solid).
- **Планетное главное меню:** сфера и космос остаются сценой Babylon.js; подписи, кнопки, список городов и индикаторы — DOM-слоем. Проекция маркеров и сферы использует одну позу ортографической камеры; геометрия DOM-контролов не зависит от текста, состояния загрузки или состава сохранений (`30-rendering/37`).
- Выбор в меню, последний фактически открытый город (`current-city`) и владелец активной симуляции — разные состояния. Подготовка выбранного города отменяема; ответы устаревшей загрузки не могут менять UI или вход, а просмотр города не переназначает автосохранение. Контракт Worker и формат сохранения от этого разделения не меняются.
- **Веб-доставка:** PWA и HTTPS-хостинг Azure Static Web Apps (`07-web-distribution.md`); Service Worker кэширует оболочку одной версии и активирует обновление по подтверждённой кнопке. Игровые данные остаются чанковыми.
- **Ядро:** Rust → WASM в Web Worker: мир, вода, дороги, трафик.
- **Упаковка:** Capacitor (нативная обёртка над WebView).
  - Разработка и отладка — в браузере (на ПК и на телефоне по локальной ссылке).
  - Мобильная проверка до M3 выполняется в браузере.
  - M3 — независимый этап нативной сборки и проверки на Android; он не ждёт завершения M0–M2.
  - **Замеры производительности — только в упакованном приложении** (WebView отличается от браузера: память, скорость, потоки, хранилище).
  - Сначала Android: для нативной сборки M3 нужен Android SDK (проще всего
    поставить Android Studio один раз), сборка и запуск — командами из
    терминала VS Code. Его отсутствие не блокирует остальные задачи прототипа.
  - iOS — позже: нужен Mac с Xcode или облачная сборка на macOS.
  - Нативная сборка использует локальные ассеты без PWA Service Worker; деплой сайта не обновляет APK.
- **Инструменты:** CLI на Rust/TS/Python + MCP-сервер поверх них (`06-agentic-tooling.md`).
- **Headless-рендер:** тот же Babylon-рендерер и шейдеры в headless-браузере (Playwright) — для превью, валидатора и сравнения в пайплайне зданий.

## Потоки
```
Main thread: UI, Babylon render, предпросмотр инструментов
   │ команды                              ▲ кадры машин (transferable)
   ▼                                      │ дельты чанков
Sim Worker → WASM: world (chunks), water, roads, traffic (active zone + regions)
Mesh Worker: сборка мешей чанков
IO: чтение/запись чанков (IndexedDB / файловая система Capacitor)
```

## Принципы
- **Всё по чанкам:** хранение, меши, дельты, стриминг, сохранение. Ни одна подсистема не предполагает «вся карта в памяти и известна заранее».
- **Источник истины — WASM** для мира; **описание (JSON)** — для зданий.
- Детерминизм при фиксированном seed.
- Весь контент — данные (куски дорог, стены, модули фасадов, шаблоны) — задел под моды.
- Декор не влияет на симуляцию.

## Репозиторий
```
/apps/game/src/{render,camera,tools,ui,bridge,streaming,debug}
/packages/sim-core       # Rust: world, water, walls, roads, traffic
/packages/map-core       # Rust: нормализатор и генератор (WASM + CLI)
/packages/building-gen   # TS или Rust: описание → меш + текстуры (используется и игрой, и CLI)
/packages/shared         # константы, типы протокола, JSON-схемы
/tools
  /asset-validator /catalog /map-import /building-cli /render-headless
  /mcp-server            # обёртка всех CLI как MCP-инструментов
/.claude/skills/{project-rules,building-from-reference,import-map}/SKILL.md   # читают и Claude Code, и Copilot
/.claude/agents/*.md, /.github/agents/*.agent.md                           # тонкие обёртки над /docs/agents
/AGENTS.md (основные правила), /CLAUDE.md (импорт AGENTS.md)
/assets/{palette,props,buildings,facade-modules,roads,terrain,water,walls}
/workspace/buildings/<id>/   # рабочие папки агентного флоу (не в релиз)
/bench
/docs/{specs,decisions,tasks,agents,reports}
```
