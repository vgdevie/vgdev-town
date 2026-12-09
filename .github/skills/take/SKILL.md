---
name: take
description: Implement requested task IDs in dependency order
disable-model-invocation: true
---
Implement the task IDs in the request. Read their front matter, task bodies, linked specs, and package instructions. Start each with `pnpm task start <ID>` and order by dependencies; a dependency in `todo` blocks the task.

After each logical step run `pnpm check:fast`. Complete all locally verifiable acceptance criteria; run `pnpm test:visual` for rendering changes. Fill `Итог` and `Проверить человеку`; use `pnpm task done <ID>` only if all acceptance and Definition of Done checks pass, otherwise `pnpm task review <ID>`. Run `pnpm test:affected` before committing. Commit and push each completed task to `main` before moving to the next. Report manual/device checks as pending.
