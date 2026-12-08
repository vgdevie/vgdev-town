---
description: Accept task IDs as a human reviewer
---

For each ID in `$ARGUMENTS`, inspect its `Проверить человеку` instructions and results. If satisfied, run `pnpm task accept <ID>`, then commit and push the generated task/changelog changes to `main`. If not satisfied, do not accept; explain the failing item and suggest `/reject <ID> <замечание>`.
