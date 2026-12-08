---
description: Make this folder a Primer board's folder, so its context loads in every session here
argument-hint: "[board name]"
---

Make the current working directory a Primer board's folder. A board is a folder: its post-its and files live in `primer/` here (they move from the board's old folder), and its AGENTS.md is this folder's.

1. If a board was named ("$ARGUMENTS"), use it. Otherwise call the primer `list_boards` tool and pick the board that clearly matches this project (folder name, README, git remote). If none clearly matches, show the person the boards and ask which one, or offer to create a new board named after this project.
2. Call `link_folder` with that board and the absolute path of the current working directory (or `create_board` with `folder` set, for a new board).
3. Call `get_board` for the board and follow its AGENTS.md from now on.
4. Reply in one or two lines: which board now lives here (its files are in `primer/`; commit them with the project), and that it will load automatically in new sessions here.
