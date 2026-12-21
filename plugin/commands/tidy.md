---
description: Bring this project's Pelota board up to date and tidy it: save what changed, clean up the post-its, arrange the cards in a grid
argument-hint: "[anything to include]"
---

Bring the Pelota board for this work up to date and tidy it, so the next agent (any tool) can pick up from here and the person can read it at a glance.

1. **Find the board.** Use the one loaded at the start of this session, or call the pelota `get_board` tool with `folder` set to the current working directory. If no board is linked here, call `list_boards`: if one clearly matches this project (folder name, README, git remote), link it with `link_folder` and this folder; otherwise ask which board, or offer to make one with `create_board` (with `folder` set).
2. **Save what changed.** Compare the post-its with this session: `add_note` for each new decision and concrete next step (one short point each), `update_note` for ones that changed, `archive_note` for ones that are finished (kept, off the board), `remove_note` for ones that are no longer true. Include anything the person asked for ("$ARGUMENTS").
3. **Clean up.** Call `tidy_board` and follow its guidance: merge duplicates, archive what's finished (`archive_note`), rewrite vague post-its into one concrete point. Leave the person's own post-its unless they're clearly done.
4. **Arrange.** Call `arrange_board` to lay the cards out in tidy columns, each kind of card together. If the person has cards selected on the board in Pelota, it tidies only those.
5. If a decision changes the project's standing direction, offer (don't do it unasked) to add it to the board's AGENTS.md with `update_agents_md`.

Reply in one line: what you added, merged, removed, and that the board is arranged (or, if only the selected cards were, that).
