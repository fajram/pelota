---
description: Load a Primer board's context into this session
argument-hint: "[board name]"
---

Load context from Primer.

- If a board was named ("$ARGUMENTS"), call the primer `get_board` tool with it.
- Otherwise call `get_board` with the current working directory as `folder`; if no board is linked, call `list_boards` and ask which one.

Then follow the board's AGENTS.md for the rest of this session, and reply with a short summary: the goal, where things stand, and the next step the post-its suggest.
