---
description: Return a task to todo with acceptance feedback
---

Parse `$ARGUMENTS` as a task ID followed by the user's feedback. Run `pnpm task reject <ID> "<feedback>"`, then commit and push the task, board, and archive changes to `main`. Do not rewrite the feedback.
