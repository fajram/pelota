# ⚽️ Pelota

**Pelota is a local, open-source workspace for building software.**

Sketch a screen. Collect screenshots. Plan your next change on a canvas that
lives alongside your code. When you want a hand, bring in Claude Code or Codex.
Select a sketch and a post-it, then type “Build this.”

```sh
npx pelota
```

Free and [open source](LICENSE). Runs on macOS with Node.js 22+. No Pelota account or coding agent required.

[![A checkout board shared by Claude Code and Codex, with the same post-its visible as Markdown files in Finder](https://www.pelota.dev/img/og.png)](https://www.pelota.dev/)

[Watch the demo](https://www.pelota.dev/) · [Docs](https://www.pelota.dev/docs) · [Privacy and storage](https://www.pelota.dev/privacy) · [Changelog](https://www.pelota.dev/changelog)

## Start on your own

Double-click the canvas to make a board. Double-click inside it to write a post-it,
press **P** to sketch, or drop in a screenshot. Double-click an image to draw (**P**) or add text (**H**). Press Enter for a new line and ⌘Enter to finish typing. Drag a mark to move it, or click it and press Delete. **Save** adds a marked-up PNG and keeps the original.

## Try a handoff

1. Click **Try a sample board** on the empty canvas. You get a working tip calculator with tests and a post-it from Claude Code proposing a 15% default.
2. Edit the post-it to say **20%**. Drag Codex or Claude Code onto the board.
3. Select the post-it. When **Ask Codex…** or **Ask Claude Code…** appears, type **“Build this and run the tests.”** Press Enter.

You never typed “20%” in the prompt. The agent picked it up from the post-it you edited.

## Bring your own project

Drop a project folder onto the canvas and drag an agent onto the board. It opens
in your project, in a panel beside the canvas. Hold ⌥ while dropping to use Terminal.
The first time, Pelota connects the agent and offers to map out the project
in a few post-its. You can see where a feature lives and how to try it, or
skip the overview and go straight to work.

With an agent in the panel, ⌘-click to select multiple cards on the same board.
Try “What changed here?” or “Make this post-it shorter.” Escape returns to
the canvas without sending your draft. Click blank canvas space to use
single-letter shortcuts again.

Pelota opens at [localhost:4417](http://localhost:4417). On first launch, it
asks whether to start when you log in. Press Enter for yes.

## Commands

| Claude Code     | Codex           | What it does                                                                            |
| --------------- | --------------- | --------------------------------------------------------------------------------------- |
| `/pelota:tidy`  | `$pelota-tidy`  | Saves what changed as post-its, archives what's done, and groups cards by kind. |
| `/pelota:stack` | `$pelota-stack` | Piles the post-its up, and stacks the other cards by kind.                              |

Select two or more cards on one board to limit the layout changes to those cards.

## Link a post-it to a card or code

Type a file’s exact name, like `Headline ideas.md`, to link to its card on
the same board. Names with spaces work without backticks.

Choose **Open in Editor** from the board’s folder menu. On a post-it, click
`src/Checkout.tsx:42` to jump to that line. Paths start at the project folder.
Wrap paths containing spaces in backticks. The post-it stays plain Markdown.

Pelota looks in Applications and ~/Applications for VS Code or Cursor. If both
are installed, it uses VS Code unless Pelota’s `VISUAL` or `EDITOR` is set to
`cursor`. No extension required.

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

Your board lives alongside your code. Uninstall Pelota and you keep the files.

```text
checkout-web/
├── AGENTS.md
└── pelota/
    ├── notes/
    │   └── receipts-next.md
    ├── sketches/
    ├── conversations/
    └── board.canvas
```

Changes from agents, editors, Finder and git show up on the canvas
right away. Deleting a card moves its file to the Trash, and Undo brings it
back. When two people change the same board, Pelota merges the layout after a
git pull or merge. Pelota keeps its local index and settings in `~/.pelota`.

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
