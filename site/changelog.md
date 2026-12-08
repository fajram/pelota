# Changelog

New releases go at the top. The site's changelog page shows this file as it is.

## 0.1.0 · December 7, 2026

The first preview.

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
- Drag an agent from the dock onto a board to open it in Terminal, in that project, with the board loaded. A board without a folder gets its own, `~/Primer/<board name>`.
- Agent tools: `list_boards`, `get_board`, `create_board`, `add_note`, `update_note`, `remove_note`, `add_source`, `update_agents_md`, `read_file`, `write_file`, `link_folder` and `search`.
- Each conversation is saved to its board as Markdown when the session ends.

### First run

- A welcome screen connects your agents and makes your first board from a project folder.
- Two hints walk you through the first handoff: drag one agent onto the board, then the other.
- `npx primer` starts Primer and opens the canvas. Running it again just reopens it.

### Privacy

- No account. Everything is stored in `~/.primer` on your Mac.
- Deleting a card moves its file to `~/.primer/trash` for a day, so Undo can bring it back.
