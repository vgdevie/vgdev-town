---
name: take
description: Implement requested task IDs in dependency order
disable-model-invocation: true
---

Implement the task IDs in the request. Read their front matter, task bodies, linked specs, and package instructions. Start each with `pnpm task start <ID>` and order by dependencies; a dependency in `todo` blocks the task.

Default to one task per session. If several IDs were given, do only the first in dependency order, commit and push it, list the remaining IDs, and suggest `/clear` followed by `/take <remaining IDs>`. Run several tasks in a row only when the user explicitly asks for it.

After each logical step run `pnpm check:fast --quiet --base origin/main`. Complete locally verifiable acceptance criteria; `pnpm test:affected --quiet` covers changed code areas and changed visual specs before commit, reusing a matching successful level-1 fingerprint. Run full `pnpm test:visual` only for shared rendering/test infrastructure changes. Fill `Итог` and `Проверить человеку`; use `pnpm task done <ID>` only if all acceptance and Definition of Done checks pass, otherwise `pnpm task review <ID>`. Commit and push each completed task to `main` before moving to any next one; from a session worktree branch, rebase onto the fresh remote `main` and run `git push <remote> HEAD:main`. Each session works in its own Git worktree; never edit the shared main checkout while other sessions are active. Report manual/device checks as pending.
