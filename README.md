# Primer

One place for your project context that every agent can reach. Each box on
the canvas is like a desktop: an AGENTS.md, post-its, text files, images,
sketches, sources (links, MCP tools) and the conversations you've had with
agents. Claude Code and Codex read them through Primer's MCP server and
keep the post-its current (signed with their name), so the next agent, even a
different one, picks up where the last stopped. The box is the handoff.

```sh
npm install
npm run dev        # the canvas, http://localhost:5173
```

## Connect your agents

Click **+ Connect** in the dock. One click each:

- **Claude Code** gets the Primer plugin: the box loads at the start of every
  session, plus `/primer:link`, `/primer:save` and `/primer:load`.
- **Codex** gets Primer's MCP server in `~/.codex/config.toml` and a short
  block in `~/.codex/AGENTS.md` telling it to load the box and keep it current.
  **Disconnect** removes only what Primer added.

In Claude Code, in a repo:

- `/primer:link`: link this folder to a box. Every new session here starts
  with that box's AGENTS.md, post-its and sources.
- `/primer:save`: update the box's post-its with what changed.
- `/primer:load`: pull any box into this session.

## Open an agent on a box

Drag an agent from the dock on the left onto a box:

- **Claude Code / Codex** open in Terminal with the box loaded. They work in
  the box's folder; a box without one gets its own, `~/Primer/<box name>`.
  To work in your repo instead, click the box's folder (or **Folder…**) and
  choose another, or run `/primer:link` in the repo.

Or select a box and click an agent. Each box shows the agents that have
worked in it.

## On the canvas

- **Double-click** the canvas to add a box, or inside a box to add an idea.
- **MCP** (**S**): add an MCP server to a box (GitHub is one click; its
  token stays in your environment as `$GITHUB_TOKEN`). When you drag Claude
  Code or Codex onto the box, it starts with that server connected, so it
  can read the repo's issues and PRs and open new ones. Paste or drop a URL
  for a plain link card.
- **AGENTS.md:** every box has one, blank to start. It's a file card in the
  box: double-click to write the instructions every agent follows there.
- **Files:** drop or paste images and text files onto a box, or use **Text**
  (**T**) for a new file and **Image** to pick some. Double-click to open.
  Agents get text files inline and image paths they can open.
- **Pencil** (**P**): draw on the canvas; **Esc** or **P** when done. The
  sketch is saved into the box under it, and agents get it as an SVG.
- **Conversations:** when a Claude Code session in a box ends, it's saved
  into the box as a text file (via the plugin's SessionEnd hook). Codex
  sessions that Primer opened are saved when Codex exits. Agents see the
  list and read one when they need the detail.
- **Stacking:** whatever you press comes to the front: a card in a box brings
  the whole box with it. A box can't be resized smaller than its content.
- **Post-its are square**, like FigJam. Ones an agent wrote are signed at
  the bottom. Edit one and it becomes yours.
- **Folders** show on the box. Click one to choose another, show it in
  Finder, or unlink it. A folder is optional.
- **Boards:** rename the board at the top left. Its menu switches boards and
  adds or deletes them.

Everything is saved on your computer in `~/.primer/primer.json`, with files
in `~/.primer/files/<card id>/` (set `PRIMER_HOME` to change it). The canvas and the agents read and write the
same file. The canvas picks up agents' changes within a couple of seconds.

See `AGENTS.md` for architecture and the roadmap.
