---
description: Take and implement one or more task IDs in dependency order
---

Take the task IDs in `$ARGUMENTS`. Read their front matter, task bodies, linked specifications, and applicable package instructions. Order them by dependencies; do not start a task while any dependency is `todo`.

For each task:
1. Run `pnpm task start <ID>`.
2. Implement only its requested scope. After each logical step run `pnpm check:fast`.
3. Complete every acceptance item that can be verified locally. For rendering changes, run `pnpm test:visual`.
4. Fill `Итог` and `Проверить человеку`. Use `pnpm task done <ID>` only when all acceptance and Definition of Done requirements are met; otherwise use `pnpm task review <ID>`.
5. Before committing run `pnpm test:affected`. Commit and push to `main` after this task, then continue with the next requested task whose dependencies are not `todo`.

Report checks that require a human or device; do not claim them complete.
