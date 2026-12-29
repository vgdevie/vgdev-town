---
name: road-change
description: Рецепт изменения каталога, логики, мешей и графа дорог.
---

1. Прочитать задачу и спеки `20`–`23`; проверить принятые ADR.
2. При изменении каталога обновить исходные куски и выполнить:
   `pnpm road-catalog:generate`, затем `pnpm road-catalog:validate`.
   `assets/roads/catalog.json` целиком не читать; нужные куски выбирать так
   (поля: `id`, `profile`, `shape`, `footprint`, `heights`, `connectors`, `lanes`, `mesh_hints`):
   `node -e "const c=require('./assets/roads/catalog.json'); console.log(JSON.stringify(c.pieces.filter(p=>p.id.includes(process.argv[1])).slice(0,2)))" <часть-id>`
3. Проследить цепочку: shared road pieces → `sim-core` merges/elevation/graph
   → chunk road geometry → road tools and lane rendering.
4. Добавить focused Vitest/cargo tests и именованный golden-кейс для mesh/graph.
5. После логического шага проверить `pnpm check:fast --quiet --base origin/main`;
   перед сдачей выполнить `pnpm test:affected --quiet`, который включает дорожные
   goldens и область `@roads`.
6. Намеренно обновлять golden-хэши только после проверки причины:
   `pnpm road-goldens:update`; приложить изменившиеся имена и обоснование к задаче.
7. Для визуальных изменений проверить сцены через `pnpm scene` и Playwright `@roads`.
