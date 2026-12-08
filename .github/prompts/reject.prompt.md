---
mode: agent
description: Reject reviewed task with feedback
---

Parse the requested task ID and acceptance feedback. Run `pnpm task reject <ID> "<feedback>"`, then commit and push the task, board, and archive changes to `main`. Preserve the feedback verbatim.
