# ⚽️ Pelota

Shared memory for Claude Code and Codex, on your Mac.

Each project gets a board: its AGENTS.md, post-its, files, sketches, links and
past conversations, all saved as plain files in the project's folder. Both
agents read the board when they start and keep its post-its current, so either
one can pick up where the other stopped.

[pelota.dev](https://www.pelota.dev) · [Changelog](https://www.pelota.dev/changelog)

## Get started

```sh
npx pelota
```

Pelota opens in your browser at http://localhost:4417. The first time, it asks
whether to start when you log in (Enter means yes), so you can close Terminal.

1. Drop a project folder on the canvas to make it a board, or double-click the
   canvas for a new one. Or press **Try a sample board** for a small project
   with a next step waiting.
2. Drag Claude Code or Codex from the toolbar onto the board. It opens in
   Terminal, in your project, with the board loaded. The first time also
   connects the agent to Pelota.
3. Drag the other one on when you want a second opinion.

## Commands

| Claude Code     | Codex           | What it does                                                                            |
| --------------- | --------------- | --------------------------------------------------------------------------------------- |
| `/pelota:tidy`  | `$pelota-tidy`  | Saves what changed as post-its, removes what's done, and lines the cards up in a grid.  |
| `/pelota:stack` | `$pelota-stack` | Piles the post-its up, and stacks the other cards by kind.                              |

Select a few cards on the canvas first, and both work on just those.

## On the canvas

- **Double-click** the canvas for a new board, or inside a board for a post-it.
  The toolbar adds boards (**B**), post-its (**N**), text files (**T**), files
  and MCP servers (**S**). **P** draws a sketch.
- **Drop** images, files and links onto a board. Double-click a card to open it.
- **Diagrams**: a text file with a ```` ```mermaid ```` block (or a `.mmd` file)
  shows the diagram on its card. Ask an agent to draw one, or write it yourself.
- **What changed**: cards that changed since you last looked get a dot, and the
  board says how many. Press a card, or the count, to mark it seen.
- **AGENTS.md** is the folder's own: double-click it to write what every agent
  should follow.
- **Post-its** an agent wrote are signed with its name. Edit one and it's yours.
  Ones left alone for a week fade, and agents are asked to tidy them.
- **Conversations** with Claude Code and Codex are saved to the board, so you or
  the next agent can read them back.
- **The folder** on a board's header changes where the board lives, or shows it
  in Finder.

## Where things are saved

Every card is a file in your project's `pelota/` folder, so you can commit it
with your code (saved conversations are left out of git, since they can hold
secrets). Changes from agents, editors, Finder and git show up on the canvas
right away. Deleting a card moves its file to the Trash, and Undo brings it
back. `~/.pelota` only remembers which folders are boards and where they sit.

Pelota creates subfolders as you add cards. Markdown, diagrams and other text
go in `documents/`, pictures in `images/`, and PDFs and other attachments in
`files/`. Existing loose files move there when Pelota reads the board, keeping
their card positions. The project's `AGENTS.md` stays at the project root.

The layout is also saved as `pelota/board.canvas`, in the open
[JSON Canvas](https://jsoncanvas.org) format, so a board opens in Obsidian (with
the project as the vault) and other canvas apps. Move cards there and they move
in Pelota too.

## Uninstall

```sh
npx pelota --uninstall
```

This removes everything Pelota installed: its login item, Claude Code's plugin,
what it set up in Codex, and `~/.pelota`. Your boards stay in their folders, so
running Pelota again and adding a project brings its board back.

Starting at login on its own: `npx pelota --login` turns it on, `npx pelota --no-login` off.

## Working on Pelota

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # type-check and build
npm run smoke    # end-to-end test
```

`AGENTS.md` covers the architecture and the roadmap.
