# Primer

One place for your project context that every agent can reach. Each board on
the canvas is like a desktop: an AGENTS.md, post-its, text files, images,
sketches, sources (links, MCP tools) and the conversations you've had with
agents. Claude Code and Codex read them through Primer's MCP server and
keep the post-its current (signed with their name), so the next agent, even a
different one, picks up where the last stopped. The board is the handoff.

```sh
npm install
npm run build && npm start   # builds, then serves the canvas at http://localhost:4417 and opens it
npm run dev                  # while working on Primer itself: http://localhost:5173
```

Once published to npm, `npx primer` does the same as `npm start`. A fresh install
opens on a welcome screen: connect your agents, pick your project folder, then
two hints walk you through dragging each agent onto the board.

The website (landing page and changelog) is in `site/`: plain HTML, no build
step. Release notes go at the top of `site/changelog.md`.

## Connect your agents

The welcome screen connects them, and dragging an agent onto a board connects it
the first time:

- **Claude Code** gets the Primer plugin: the board loads at the start of every
  session, plus `/primer:link`, `/primer:save` and `/primer:load`.
- **Codex** gets Primer's MCP server in `~/.codex/config.toml` and a short
  block in `~/.codex/AGENTS.md` telling it to load the board and keep it current.

To remove Primer: `claude plugin uninstall primer@primer`, and delete the
`[mcp_servers.primer]` section of `~/.codex/config.toml` and the Primer block of
`~/.codex/AGENTS.md`.

In Claude Code, in a repo:

- `/primer:link`: link this folder to a board. Every new session here starts
  with that board's AGENTS.md, post-its and sources.
- `/primer:save`: update the board's post-its with what changed.
- `/primer:load`: pull any board into this session.

## Open an agent on a board

Drag an agent from the dock on the left onto a board:

- **Claude Code / Codex** open in Terminal with the board loaded. They work in
  the board's folder; a board without one gets its own, `~/Primer/<board name>`.
  To work in your repo instead, click the board's folder (or **Folder…**) and
  choose another, or run `/primer:link` in the repo.

Or select a board and click an agent. Each board shows the agents that have
worked in it.

## On the canvas

- **Double-click** the canvas to add a board, or inside a board to add an idea.
- **MCP** (**S**): add an MCP server to a board (GitHub is one click; its
  token stays in your environment as `$GITHUB_TOKEN`). When you drag Claude
  Code or Codex onto the board, it starts with that server connected, so it
  can read the repo's issues and PRs and open new ones. Paste or drop a URL
  for a plain link card.
- **AGENTS.md:** every board has one, blank to start. It's a file card in the
  board: double-click to write the instructions every agent follows there.
- **Files:** drop or paste images and text files onto a board, or use **Text**
  (**T**) for a new file and **Image** to pick some. Double-click to open.
  Agents get text files inline and image paths they can open.
- **Pencil** (**P**): draw on the canvas; **Esc** or **P** when done. The
  sketch is saved into the board under it, and agents get it as an SVG.
- **Conversations:** when a Claude Code session in a board ends, it's saved
  into the board as a text file (via the plugin's SessionEnd hook). Codex
  sessions that Primer opened are saved when Codex exits. Agents see the
  list and read one when they need the detail.
- **Stacking:** whatever you press comes to the front: a card in a board brings
  the whole board with it. A board can't be resized smaller than its content.
- **Post-its are square**, like FigJam. Ones an agent wrote are signed at
  the bottom. Edit one and it becomes yours.
- **A board is a folder.** Its AGENTS.md is the folder's own, and every other
  card is a file in its `primer/` subfolder (post-its in `notes/`, sketches,
  links, MCP servers, conversations). Drop a file into `primer/` and it shows
  on the board; rename it in Finder and the card keeps its place. A board made
  without a folder gets `~/Primer/<title>`. Click the folder on a board to
  change it or show it in Finder. Pick a folder that already has a board and
  you see that board. Drag a folder from Finder onto the canvas to make it a
  board.
- **Canvases:** rename the canvas at the top left. Its menu switches canvases and
  adds or deletes them.

Everything is saved on your computer, in your boards' folders. Commit
`primer/` with your project (saved conversations are gitignored, since they
can hold secrets). `~/.primer` only remembers which folders are boards and
where they sit on each canvas (set `PRIMER_HOME` to change it). The canvas
shows changes from agents, editors and Finder as they happen.
Deleting a card moves its file to the Trash, so Undo can bring it back.

See `AGENTS.md` for architecture and the roadmap.
