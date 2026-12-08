---
description: Update this project's Primer board with what changed in this session
argument-hint: "[anything to include]"
---

Bring the Primer board for this work up to date, so the next agent (any tool) can pick up from here.

1. Find the board: the one loaded at session start, or the board linked to the current working directory (`get_board` with `folder`). If there is none, ask whether to link one (/primer:link) and stop.
2. Compare its post-its with this session:
   - `add_note` for each new decision and each concrete next step (one short point each).
   - `update_note` for post-its that changed (e.g. a next step that is now done, with what's next after it).
   - `remove_note` for post-its that are done or no longer true.
   Include anything the person added: "$ARGUMENTS". Keep the board small: a handful of current post-its beats a long history.
3. If a decision changes the project's standing direction, offer (don't do it unasked) to add it to the board's AGENTS.md with `update_agents_md`.
4. Reply in one line saying what changed on the board.
