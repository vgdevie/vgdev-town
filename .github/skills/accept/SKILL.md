---
name: accept
description: Accept reviewed task IDs
disable-model-invocation: true
---
Inspect the `Проверить человеку` steps and results for each requested ID. For each satisfied task, run `pnpm task accept <ID>`, then commit and push the generated task/changelog changes to `main`. If an item is not satisfied, do not accept it; report the failing item and the `/reject` command.
