# Changelog

## 0.1.2 · December 10, 2026

- The app's text is now set in Familjen Grotesk, an open-source font, in place of a trial font that 0.1.1 shipped by mistake.

## 0.1.1 · December 9, 2026

- The first run asks before starting Pelota when you log in. Press Enter for yes; a no is remembered, and `npx pelota --install` turns it on later.

## 0.1.0 · December 7, 2026

The first preview. Primer is now **Pelota**: `npx pelota`, `/pelota:tidy`, `~/.pelota`, and a `pelota/` folder in each project.

### Boards

- A canvas of boards, one per project. Name canvases (Canvas #1, #2, …) and switch between them.
- Every board has an AGENTS.md that every agent follows. Starting from a project folder brings in its AGENTS.md or CLAUDE.md.
- Post-its signed by whoever wrote them: you, Claude Code or Codex.
- Text files and images: drop, paste or pick them. Double-click a file to read or edit it.
- A pencil for quick sketches (P). Agents get each sketch as an SVG.
- MCP servers and links on a board. Agents opened on the board start with its MCP servers connected; tokens stay in your shell as `$NAME`.
- Clicking anything brings its whole board to the front, and a board is never smaller than what's on it.

### Agents

- One-click connect for Claude Code (a plugin) and Codex (an MCP server and a note in its AGENTS.md).
- Drag an agent from the dock onto a board to open it in Terminal, in that project, with the board loaded. A board without a folder gets its own, `~/Pelota/<board name>`.
- Agent tools: `list_boards`, `get_board`, `create_board`, `add_note`, `update_note`, `remove_note`, `add_source`, `update_agents_md`, `read_file`, `write_file`, `link_folder`, `search`, `tidy_board`, `arrange_board` and `pile_board`.
- Each conversation is saved to its board as Markdown when the session ends.
- Post-its unchanged for a week fade, and agents tidy a board that's getting long or stale: merging duplicates and removing what's done.
- One command, `/pelota:tidy` in Claude Code and `$pelota-tidy` in Codex: links the folder if needed, saves what changed, cleans up the post-its and arranges the cards in a grid.
- `/pelota:consolidate` (`$pelota-consolidate` in Codex) piles a board up: the post-its in one messy pile, and conversations, files, images and links each in a neat stack.
- When setting up an agent fails, Pelota says why and what to do, and marks the agent in the dock until it works.

### First run

- No setup screens: drop a project folder on the canvas, then drag an agent onto its board. The first drag connects it.
- Two hints walk you through the first handoff: drag one agent onto the board, then the other.
- `npx pelota` starts Pelota and opens the canvas. Running it again just reopens it.
- Pelota starts when you log in, so it's always running without a Terminal window. `npx pelota --uninstall` turns that off.

### Privacy

- No account. A board is plain files in its project's folder, on your Mac.
- Deleting a card moves its file to the Trash, so Undo can bring it back.
