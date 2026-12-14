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

Free and [MIT licensed](LICENSE). Runs on your Mac without a Pelota account. [Privacy and storage](https://www.pelota.dev/privacy).

To remove Pelota, run `npx pelota --uninstall`. Your boards stay in their folders.

Pelota opens in your browser at http://localhost:4417. The first time, it asks
whether to start when you log in (Enter means yes), so you can close Terminal.

1. Drop a project folder on the canvas to make it a board, or double-click the
   canvas for a new one. Or press **Try a sample board** for a small project
   with a next step waiting.
2. Drag Claude Code or Codex from the toolbar onto the board. It opens in a
   panel beside the canvas, in your project, with the board loaded (hold ⌥ for
   a Terminal window). The first time also connects the agent to Pelota.
3. Drag the other one on when you want a second opinion.

The first agent you open on a blank board for an existing project offers to
map out the project in a few post-its. Say yes to see what the project does,
where a feature lives in the code and how to try it. You can also start your
own task and ask for the overview later.

With an agent running in the panel, select a screenshot, sketch or post-it.
⌘-click to include more cards from the same board. When **Ask Claude Code…** or
**Ask Codex…** appears, start typing and press Enter to send. On a post-it
that says “Default tip is 15%”, try “Actually, 20%” to edit the note or
“Build this” to change the app. Escape returns to the canvas without submitting the draft.
Click blank canvas space to use single-letter shortcuts again.

## Commands

| Claude Code     | Codex           | What it does                                                                            |
| --------------- | --------------- | --------------------------------------------------------------------------------------- |
| `/pelota:tidy`  | `$pelota-tidy`  | Saves what changed as post-its, archives what's done, and lines the cards up in a grid. |
| `/pelota:stack` | `$pelota-stack` | Piles the post-its up, and stacks the other cards by kind.                              |

Select a few cards on the canvas first, and both work on just those.

## On the canvas

- **Double-click** the canvas for a new board, or inside a board for a post-it.
  The toolbar adds boards (**B**), post-its (**N**), headings (**H**), text
  files (**T**), files and MCP servers (**S**). **P** draws a sketch.
- **Drop** images, files and links onto a board. Double-click a card to open it.
- **Diagrams**: a text file with a ```` ```mermaid ```` block (or a `.mmd` file)
  shows the diagram on its card. Ask an agent to draw one, or write it yourself.
- **Headings** split a board into sections like Todo and Done. The post-its
  below a heading belong to it, and agents keep them under the right one.
- **Select** with a click, ⌘-click for more, or a box dragged on the empty
  canvas (hold ⌘ to drag one inside a board). **Tidy** and **Stack** appear
  above two or more selected cards. ⌘C, ⌘V and ⌥-drag copy; ⌘Z undoes your own
  steps and leaves what agents did.
- **The ⋯ on a card** edits or opens it, copies its text, and pins, archives or
  deletes it.
- **Archive** takes a card off the board and keeps its file in
  `pelota/archive/`. The folder icon beside the board's title lists them, and
  **Restore** puts any back where it was. Agents archive finished post-its, and can still search
  the archive.
- **Pin** what should stay in view. A pinned card never fades, Tidy and Stack
  leave it where it is, and agents can't archive or remove it.
- **What changed**: cards that changed since you last looked get a blue corner,
  and a book with a blue dot appears beside the board's title. Press a card to
  mark it seen. Open the book to return to your last viewed card or compare
  an edited post-it with its previous wording. **Clear** and **Clear all**
  dismiss changes. The pin beside it lists the pinned cards, takes you to each, and can unpin them.
- **Two agents at once**: an agent running on a board shows a green dot on its
  header, and each is told which files the other changed.
- **AGENTS.md** is the folder's own: double-click it to write what every agent
  should follow.
- **Post-its** an agent wrote are signed with its name. Edit one and it's yours.
  Ones left alone for a week fade, and agents are asked to tidy them.
- **Conversations** with Claude Code and Codex are saved to the board, so you or
  the next agent can read them back.
- **The folder** on a board's header changes where the board lives, shows it
  in Finder, and has the switch that keeps the board out of git.
- **MCP servers** on a board keep a token as its name, like `$GITHUB_TOKEN`.
  The token itself is never saved.

## Where things are saved

Choose **⋯ → Show in Finder** on a post-it to see its Markdown file. Edit it in your editor and watch the card update.

Every card is a file in your project's `pelota/` folder. Changes from agents, editors, Finder and git show up on the canvas
right away. Deleting a card moves its file to the Trash, and Undo brings it
back. When two people change the same board, Pelota merges the layout after a
git pull or merge. `~/.pelota` only remembers which folders are boards and where they sit.

**Git.** A board new to a git project starts out of git, so `git add -A` can't
share it by accident. To share it with your team, click the folder on the
board's header, switch **Keep out of git** off, and commit `pelota/` with your
code. The switch is private to your copy of the repository: it doesn't touch
the project's `.gitignore`. Pelota never commits anything itself. Saved
conversations stay out of git either way, since they can hold secrets.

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
