---
name: review-queue
description: Show tasks awaiting human review
disable-model-invocation: true
---
Find task files whose front matter has `status: "review"`. Run `pnpm task show <ID>` for each and report its title, `Итог`, `Проверить человеку`, and linked review screenshots. Do not change task statuses.
