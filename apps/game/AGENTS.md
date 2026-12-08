# `apps/game` agent notes

- Entry point: `src/main.ts`; Babylon.js rendering is split between `src/rendering/` and `src/streaming/`.
- UI tools and state live under `src/ui/`; worker/WASM calls use the shared simulation client.
- Chunk and test-scene fixtures are under `src/streaming/` and `src/test-scenes/registry.ts`.
- Add Playwright area tags to every visual/PWA test; validate with `pnpm test:lint-tags`.
- Prefer `pnpm check:fast` after a focused edit, `pnpm test:affected` before commit, and `pnpm test:visual` for rendering changes.
- `pnpm scene <id>` renders a registered fixture; list fixtures with `pnpm scene --list`.
- Do not add world-unit literals or change persisted/worker contracts outside a task that authorizes it.
