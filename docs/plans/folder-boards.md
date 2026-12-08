# Plan: a board is a folder

Status: built (2026-12-08). Decided: visible `primer/`, no loose cards, commit `primer/` (only
`conversations/` is gitignored), every file type is a card. Two changes from the plan: a new
board gets `~/Primer/<title>` right away (renamed with its title, movable to a repo from its
folder badge) instead of asking first, and links are `links/*.webloc`.

## The idea

**A board is a folder, and every card is a file in it.** Primer only remembers where your
boards are. Today a board is split across three places (`~/.primer/files`, `primer.json`, the
linked repo); afterwards everything you see on a board is something you can see in Finder,
and the other way round.

```
checkout-web/                 the project folder (required)
  AGENTS.md                   the AGENTS.md card: the project's real file
  primer/
    spec.md                   a text card
    checkout.png              an image card
    pricing.pdf               a file card (new: any other file, opens in its app)
    notes/
      ship-apple-pay.md       a post-it
    sketches/
      checkout-layout.svg     a sketch
    links/
      Stripe docs.webloc      a link (what Safari makes when you drag a URL into Finder)
    mcp/
      GitHub.json             an MCP server: { "url": …, "token": "$GITHUB_TOKEN" }
    conversations/
      Claude Code · Dec 7.md  a saved session
    .board.json               title + where each card sits (the only file people don't read)
    .gitignore                conversations/ (transcripts can hold secrets)
```

`~/.primer` keeps no content: the list of board folders, which canvas each is on and where,
and a cache (below). Deleting `~/.primer` loses canvas arrangement, never a card.

## What the person sees

- **New board → pick a folder.** "Choose a folder…" or "Make one for me" (`~/Primer/<title>`,
  as launch does today). The folder's name is the default title. One board per folder, as now.
- **Drop a file into `primer/`** (or any of its subfolders above) and it appears on the board
  within a second. Drop a `.md` into `notes/` and it's a post-it. Drag a URL from Safari into
  `links/` and it's a link card.
- **Edit a file anywhere** (editor, agent, git pull) and the card updates. The card being
  edited on the canvas is still never replaced under the cursor (existing rule).
- **Delete a card** and its file goes to the macOS Trash; Undo brings it back from there.
  Deleting the file in Finder removes the card.
- **Rename a card** on the canvas and the file is renamed; rename the file and the card keeps
  its place (see "Renames" below).
- **Board header** shows the folder path; clicking it opens the folder in Finder.

## File formats

- **Post-it** (`notes/<slug>.md`): the text, with front matter only when an agent signed it:
  ```
  ---
  by: Claude Code
  at: 2026-12-07T14:02:00Z
  ---
  Moved Stripe calls into lib/payments. Tests pass. Next: Apple Pay button
  ```
  The name is a slug of the first few words, chosen once at creation and kept when the text
  changes (renaming on every edit would churn git and break open editors). An edit by the
  person drops the front matter (today's rule: their edit clears the signature).
- **Sketch** (`sketches/<name>.svg`): a normal SVG with `data-primer-sketch` on the root, so
  the pencil can edit it; any other `.svg` is an image card.
- **AGENTS.md card**: bound to `<folder>/AGENTS.md`. If the folder has only `CLAUDE.md`, the
  card binds to that and is titled CLAUDE.md. A blank card writes no file, so a board never
  adds an empty AGENTS.md to a repo.
- **`.board.json`**: `{ "title": "checkout-web", "cards": { "notes/ship-apple-pay.md": { "x": 24, "y": 64, "w": 160, "h": 160 } } }`.
  Only layout and title, so it changes in git only when someone moves a card.

## Renames (keeping a card's place)

A card is identified by its path relative to `primer/`. When a path disappears and another
appears, Primer decides whether it's the same file, in this order:

1. **Primer did it** (canvas rename, MCP `write_file`, the person renaming in the card): the
   new path is known, so `.board.json` is updated in the same write. Always exact.
2. **Same inode.** A rename or move in Finder, Terminal or an editor keeps the file's inode on
   the same disk. The watcher pairs a vanished path with a new one that has the vanished
   path's inode. Covers Finder renames, `mv`, and moves between subfolders (`notes/` →
   top level turns a post-it into a text card, in place).
3. **Same content.** A rename that arrives through `git pull`, a copy across disks or a
   restore from backup gives a new inode but the same bytes. Primer pairs it with a vanished
   path whose content hash matches.

Vanished paths aren't forgotten straight away: their layout is kept for 7 days (in the
cache), so step 3 also works when the delete and the add arrive minutes or days apart, and
when the rename happened while Primer wasn't running (reconciled at startup the same way).

Inodes and hashes are machine-specific, so they live in the cache
(`~/.primer/cache/<board id>.json`: path → inode, size, mtime, hash), never in `.board.json`.
Hashes are computed only for files that need matching, up to the 20 MB file limit.

What's still lost: a file that is renamed **and** edited and arrives through git or another
disk. It lands in the first free spot, as an agent-added card does today. Rare, and harmless.

Editors that save by writing a temp file and renaming it over the original keep the same
path, so they never look like a rename.

## Under the hood

- **One owner of the folders.** The running Primer server (`serve.ts`, or the Vite plugin in
  dev) watches every board folder with `fs.watch(dir, { recursive: true })` (FSEvents on
  macOS), debounced ~150 ms, and bumps the version the canvas polls. MCP server processes
  write files directly and bump the version too; when Primer isn't running, the next start
  reconciles each folder against `.board.json` and the cache.
- **The canvas talks to the API as now**, but `applyPatch` writes positions into the board's
  `.board.json` and text into files instead of `primer.json`. `GET /api/state` assembles
  boards by reading their folders (cached by mtime so polling stays cheap).
- **Locking:** the existing lock directory in `~/.primer` covers `.board.json` writes too.
- **Ignored:** dotfiles, `.DS_Store`, editor temp files (`*.swp`, `*~`, `.#*`), and anything in
  `primer/` deeper than the known subfolders.
- **Loose cards:** today post-its and files can sit on the canvas outside any board. With
  folders they need a home: dropping a card outside a board makes a new board around it (see
  open questions).

## Agents (MCP)

- `get_board` also returns the folder and real paths, and says agents may read and edit those
  files with their own tools.
- `add_note` / `update_note` / `remove_note` write `notes/*.md` (still the tidy way to sign).
- `write_file` / `read_file` keep working, now on `primer/`.
- `create_board` takes a folder (default `~/Primer/<title>`). `link_folder` goes away: a
  board's folder is its identity. The session hook still loads the board for Claude Code in
  the folder or any subfolder.
- Conversation saving writes to `primer/conversations/`.

## Migration (once, on first start of the new version)

For each board: the folder is its first linked folder, or `~/Primer/<title>`. Files move from
`~/.primer/files/<id>/` into `primer/`; post-its become `notes/*.md`, sketches `sketches/*.svg`,
sources `links/` and `mcp/`; layout goes to `.board.json`. If the repo already has an
AGENTS.md that differs from the card's text, the repo's file wins and the card's text is saved
as `primer/AGENTS (from Primer).md`. Extra linked folders beyond the first are dropped (rare);
loose cards go into a board called "Unsorted" in `~/Primer/Unsorted`. The old `primer.json`
and `files/` are kept as `~/.primer/backup-<date>/` and nothing is deleted.

## Build order

1. **Storage layer:** read a board from a folder, write cards as files, `.board.json`, cache.
   Unit-level checks in `scripts/smoke.mjs` against a temp folder.
2. **Watcher + renames:** inode and hash pairing, startup reconcile. Smoke: rename in the
   folder → card keeps its position; delete → card gone; drop → card appears.
3. **Canvas:** folder picker on new board, folder path in the header, Trash + Undo, file cards
   for other types.
4. **MCP + hook + conversation import** on the new storage; rebuild `plugin/server`.
5. **Migration**, tested on a copy of a real `~/.primer`.
6. **Copy:** AGENTS.md (the project's), the landing page's "Does it change my repo?" answer
   ("Only AGENTS.md and the primer/ folder"), welcome screen.

## Open questions

1. **Folder name:** visible `primer/` (recommended: you can see it and drop into it) or
   hidden `.primer/`?
2. **Loose cards:** drop them (every card belongs to a board), or keep a per-canvas "Unsorted"
   board?
3. **Committing:** should Primer suggest committing `primer/`, stay silent, or gitignore it
   all by default? (The plan gitignores only `conversations/`.)
4. **Any file type:** show every file in `primer/` as a card (plan), or only text and images?
