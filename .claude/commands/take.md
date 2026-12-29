---
description: Take and implement one or more task IDs in dependency order
---

Take the task IDs in `$ARGUMENTS`. Read their front matter, task bodies, linked specifications, and applicable package instructions. Order them by dependencies; do not start a task while any dependency is `todo`.

Default to one task per session. If several IDs were given, do only the first in dependency order, commit and push it, list the remaining IDs, and suggest `/clear` followed by `/take <remaining IDs>`. Run several tasks in a row only when the user explicitly asks for it.

For the task:

1. Run `pnpm task start <ID>`.
2. Implement only its requested scope. After each logical step run `pnpm check:fast --quiet --base origin/main`.
3. Complete every acceptance item that can be verified locally. Run `pnpm test:affected --quiet`; do not repeat level 1 if its cached diff fingerprint is current. Full `pnpm test:visual` is only for shared rendering/test infrastructure changes.
4. Fill `Итог` and `Проверить человеку`. Use `pnpm task done <ID>` only when all acceptance and Definition of Done requirements are met; otherwise use `pnpm task review <ID>`.
5. Before committing, reuse the passing `test:affected` result from step 3 if no files changed; otherwise rerun it. Commit and push to `main`.

Report checks that require a human or device; do not claim them complete.
