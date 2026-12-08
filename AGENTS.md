# AGENTS.md: Primer

**Primer** is shared memory for working with agents. It fixes three problems:
context is scattered, switching agents means starting over, and the tools are
too complicated.

**The product is the connection, not a chat.** People keep using the agents
they like. **Primer supports two: Claude Code and Codex**, and aims to make them excellent together. Primer is where their
project context lives, and every agent reaches it through MCP. The canvas is
the person's view of that memory. There is no in-app chat; don't add one.

**First run.** A fresh install has one empty canvas. `Welcome.tsx` shows while
it's empty (until `primer-welcomed` is set in localStorage): `AgentList` from
`ConnectPanel.tsx`, then `POST /api/start` (`startProject` in `launch.ts`),
which makes a board for a picked folder (its AGENTS.md or CLAUDE.md becomes
the board's), or one in `~/Primer`. `Coach.tsx` then shows two hints (store `coach`, saved in
localStorage); `AgentDock` advances them after each launch.

**Serving.** `npm run dev` mounts the API into Vite. `bin/primer.mjs` (bundled
from `server/serve.ts` by `npm run build`) serves `dist/` and the same API on
127.0.0.1:4417 for `npm start` / `npx primer`; it rejects other Host names.

**Words.** In the app and everything agents read, a **canvas** (Canvas #1, #2, …)
holds **boards** (one project each). In the code and the data file the old
names remain: a board is a `primer` node (`box`, `findBox`, `PRIMER_BOX`), and
a canvas is an entry in `boards` (`boardId`, `BoardBar`). Agent tools are
`list_boards`, `get_board`, `create_board` (parameter `board`; `canvas` for
`create_board`).

A **board** (`type: 'primer'`) is one project, and **it is a folder**
(`data.folder`, required): every card is a file in it, and `~/.primer` holds
no content (see Storage). It has:
1. **AGENTS.md**: the folder's own `AGENTS.md` (or `CLAUDE.md` if that's all it
   has), shown as a file card with `data.guide`. A blank one writes no file.
   It can't be deleted, renamed or dragged to another board.
2. **Post-its** (`type: 'idea'`): `primer/notes/<slug>.md`, plain text, with
   front matter `by`/`at` when an agent signed one; an edit by the person
   clears it. The file name is chosen once (from the first words) and kept.
3. **Sources**: links (`primer/links/*.webloc`, what Safari makes when a URL is
   dragged into Finder; `.url` and binary plists read too) and MCP servers
   (`primer/mcp/<name>.json`). Tokens are `$NAME` references only. The MCP
   server refuses raw secrets.
4. **Files** (`type: 'file'`, `kind: text | image | conversation | other`):
   anything else in `primer/`. Agents get text inline (up to 2,000
   characters), other files as paths, and `read_file` / `write_file` tools.
   `other` files open in their own app on double-click (`POST /api/open`).
5. **Sketches** (`type: 'drawing'`): `primer/sketches/*.svg` with
   `data-primer-sketch` on the root (any other SVG is an image).
6. **Conversations**: `primer/conversations/*.md` (gitignored by a
   `primer/.gitignore` Primer writes). Claude Code's plugin runs
   `primer-session-end.mjs` on SessionEnd (transcript → Markdown, no thinking;
   one file per session, updated on resume). Codex has no hooks, so the
   Terminal script Primer writes runs `primer-codex-import.mjs` after Codex
   exits (reads `~/.codex/sessions`, this folder only).

Positions, sizes and file signatures live in `primer/.board.json` (with the
title), so it changes in git only when cards move. **Every card belongs to a
board**: the app won't create loose cards, dragging one off its board puts it
back, and `applyPatch` drops any it gets. Deleting a card moves its file to the
macOS Trash (`PRIMER_TRASH` in tests); Undo moves it back. Deleting a board
leaves its folder alone; making a board on a folder that already has
`primer/.board.json` (a cloned repo) picks it up. A board whose folder
disappeared shows **Folder missing**, and nothing is written there until it's
found (`~/Primer` workspaces are simply made again). A board still in
`~/Primer` (`data.workspace`) shows `~/Primer/<name>` on its badge, and while it has no
cards its header offers **Choose folder…** or **Keep in ~/Primer**
(remembered in localStorage, `keepInHome`). Choosing moves its files into the
project and removes the empty workspace folder.

**Renames keep a card's place** (`readBox` in `server/folders.ts`): a file
without a layout entry is matched to a card that lost its file by name, then
inode (Finder, `mv`), then content hash (git, another disk). Cards that lose
their file wait a week as orphans in `~/.primer/cache.json` (with inodes and
hashes, which are machine-specific and stay out of the repo).

**There is no separate handoff log.** The board is the handoff: agents keep its
post-its current (add decisions and next steps, update what changed, remove
what's done). One place to look, no history to wade through. Old files with
a `log` are migrated to signed post-its (`migrateLogs`).

**Drag an agent onto a board to open it there** (`AgentDock`, `server/launch.ts`):
Terminal agents run in a new Terminal window in the board's folder (a
self-deleting `.command` file), Codex starts with a one-line message ("Load the Primer board …"); how to load it, report
only what's on the board and then wait goes in `-c developer_instructions`, with Primer's MCP server
(`-c mcp_servers.primer…`). A Codex that isn't connected yet is connected first (`codexConnected`).
Claude Code runs the plugin from its own copy, refreshed only on a version change, so
`refreshClaudePlugin` (`server/connect.ts`) reinstalls it when it differs from `plugin/`: at
startup and before each Claude launch from the dock. A board made without a folder gets its
own, `~/Primer/<title>` (`PRIMER_WORKSPACES` overrides), renamed with the board's title. Terminal agents get
`PRIMER_BOX=<id>`, which the session hook prefers over the folder, so a
board loads in any folder. **Change folder…** (and the agent tool `link_folder`,
both `setFolder` in `server/db.ts`) shows the board already in the picked folder
if it has a `primer/` (the old folder keeps its files), and otherwise moves the
board's `primer/` there (`moveBoard`). **Dropping a folder from Finder** on the
canvas makes a board for it (`dropFolder` in `launch.ts`): browsers give only
its name and contents, so the server finds it by name (Spotlight, then the
usual project folders) and keeps the one whose contents match, or asks with
the folder picker. Tests set `PRIMER_LAUNCH_LOG`, `PRIMER_PICK_FOLDER` (answers
the folder picker; `PRIMER_PICK_FILE`, when it exists, overrides it) and `PRIMER_FIND_ROOTS` (where dropped folders are looked
for), so nothing really opens. Board headers show the agents that
signed its post-its.

**Canvases** are named canvases of boards. The welcome screen finds agents on this
computer and connects each in one click (`AgentList` in `ConnectPanel.tsx`); after that there's no
Connect UI, since dragging an agent onto a board connects it the first time. The agents sit to the
right of the toolbar (`AgentDock`) (`server/connect.ts`: the
Claude Code plugin via its CLI; for Codex, `[mcp_servers.primer]` in its TOML
plus a marked block in `~/.codex/AGENTS.md`, since Codex has no session hooks). Tests use a fake
`HOME` and a fake `claude` on `PATH`, never your real apps.

It's meant to be used by other people, so it's a product. Individuals first.
**Functionality before polish.** Propose new concepts before building them.

## Stack

- **Vite + React + TypeScript**, React Flow (`@xyflow/react`) for the canvas,
  Zustand for UI state, oxlint, Playwright.
- **Storage:** boards live in their folders (`server/folders.ts`).
  `~/.primer/primer.json` (`PRIMER_HOME` overrides) is only the index:
  canvases, and each board's id, folder, position and size. `server/db.ts`
  keeps the `PrimerState` shape the app and ops use: `readState()` assembles it
  from the folders (`assemble`), and `mutate()` runs a change under a lock
  directory and writes it back (`persist`: new cards get files, changed ones
  are rewritten, deleted ones go to the Trash), then bumps the index's
  `version`. Card paths sit beside the state (`locsOf`), never sent to the app.
  Old single-file data is moved into folders on first read (`fromOldState`),
  keeping `primer.json` and `files/` in `~/.primer/backup-<date>/`.
- **Watching:** the Primer server (`serve.ts`, or the Vite plugin) watches
  every board folder (`server/watch.ts`, `fs.watch` recursive) and, when the
  boards read differently, saves and bumps the version, so Finder drops,
  editor saves and git pulls reach the canvas within a moment.
- **MCP server:** `server/mcp.ts` (stdio, `@modelcontextprotocol/sdk`).
  Tools: `list_boards`, `get_board` (by board or folder; lists post-its with ids
  and authors), `add_note`, `update_note`, `remove_note`, `add_source`,
  `update_agents_md`, `link_folder`, `create_board`, `search`. Its
  `instructions` tell agents to read first and keep the post-its current.
  Post-its are signed with the client's name ("Claude Code") unless the
  agent passes one.
- **Local API** for the canvas: `server/api.ts`, mounted at `/api` in the Vite
  dev server. Same-origin writes only.
- **Claude Code plugin:** `plugin/`, listed by `.claude-plugin/marketplace.json`
  at the repo root. It bundles the MCP server, a `SessionStart` hook
  (`server/hook.ts`) that injects the linked board as context, and the commands
  `/primer:link`, `/primer:save` and `/primer:load`.
  `plugin/server/run.sh` finds Node (PATH, nvm, Homebrew, Volta, fnm),
  because Claude Code may start plugins without the shell's nvm setup.
  `plugin/server/*.mjs` are **build outputs** of `npm run build:plugin`
  (rolldown, dependencies inlined). Rebuild them after changing `server/` or
  `src/model.ts`.

## Layout

```
src/model.ts          data model + boxToMarkdown, shared by app and server (no DOM/Node imports)
src/sync.ts           canvas ⇄ local API: debounced per-card saves, live updates from /api/events
src/store.ts          UI state (Zustand), fitBoxes
src/App.tsx           canvas, keyboard, paste/drop, drag-to-reparent
src/nodes/            IdeaNode, SourceNode, PrimerNode (the box)
src/nodes/            … FileNode (text, images, conversations), DrawingNode (sketches)
src/components/       BoardBar, FileViewer, PencilLayer, ConnectPanel, AgentDock
server/folders.ts     boards as folders: assemble, persist, renames, migration, moveBoard
server/watch.ts       watches board folders while Primer runs
server/files.ts       file cards (putFile, writeText, renameFile), box Markdown with files
server/conversations.ts  transcripts → Markdown (Claude Code, Codex)
server/connect.ts     detect and connect agents (one click)
server/launch.ts      open an agent on a box (dock drag-and-drop)
server/db.ts          the index, the lock, readState / mutate
server/ops.ts         operations (findBox by id or title, applyPatch, …)   server/place.ts  where new cards go
server/mcp.ts         MCP server        server/hook.ts   Claude Code SessionStart hook
server/api.ts         local API (Vite plugin)
plugin/               the Claude Code plugin (manifest, .mcp.json, hooks, commands, bundled server)
scripts/smoke.mjs     end-to-end test     scripts/build-plugin.mjs   bundles plugin/server
```

## Sync rules

- The canvas saves **only the cards that changed** (`/api/patch`, upserts and
  removes). Agents' additions between saves survive.
- `applyPatch` **never takes a board's `folder` or file data from the app.**
  Files change through `/api/files*` and MCP tools; folders through
  `moveBoard` (agents, or `/api/box`), so a stale canvas can't undo a move.
  The app only moves and resizes cards.
- A new post-it, link or MCP card is written once it has content (an empty
  one stays on the canvas until then).
- Only the latest refresh applies, and it shows the canvas the person asked
  for last (`wantedBoard`), so a slow background refresh can't undo a canvas
  switch.
- The server pushes every new version (`/api/events`, server-sent events; it
  watches the index in `~/.primer`, which every writer bumps), and the canvas
  reloads the open canvas when nothing is pending, or right after its own save
  finishes. Polling `/api/version` every 1.5 s is only the fallback while that
  stream is down. The card being edited is never replaced
  under the cursor.

## Gotchas

- **Ideas and sources in a board are React Flow child nodes** (`parentId`),
  positioned relative to the board. Agent-added cards are placed by
  `place()` in `server/ops.ts` (first free grid slot; grows the board).
- **Stacking:** `bringToFront` (on pointer-down) gives each top-level item a
  band of 10,000 z-index layers, with its cards inside the band, so pressing a
  card lifts its whole board. `.board` has `isolation: isolate` so those layers
  stay under the bars and dialogs. zIndex is UI-only (not stored).
- **A board is never smaller than its content:** its `NodeResizer` minimum is
  computed from its cards.
- **Boards grow, never shrink.** `fitBoxes` grows a board when a card inside it
  changes size or is dropped near the edge. New cards are clamped inside
  the board (`placeAt`) so they don't stretch it into its neighbours. The card
  being edited is skipped, because its form is bigger than the finished card. Children must come **after** their parent in `nodes`.
  Re-parenting happens in `onNodeDragStop` in `App.tsx`.
- Ideas aren't DOM children of their board, so tests can't find "the board
  containing this idea's text". Select boards by title.
- During a drag, React Flow's internal positions lag one frame. Hit-test with
  the dragged node's own `position` (`liveRect`).
- **React Flow hides new nodes until they're measured**, so `autoFocus` does
  nothing on them. Use `useFocusWhenVisible`.
- Inputs inside nodes need the `nodrag` class (and `nowheel` if they scroll).
- Node 26 runs `server/*.ts` directly (type stripping), so imports need the
  `.ts` extension and no TS-only syntax (enums, parameter properties).

## Run and verify

Node comes from nvm. In a non-interactive shell, load it first:
`export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"`.

```sh
npm run dev            # http://localhost:5173 (data: ~/.primer)
npm run build          # type-check + production build: must pass
npm run lint           # oxlint: must be clean
npm run smoke          # end-to-end: canvas + MCP agent + hook, own server and temp data: must pass
npm run build:plugin   # rebuild plugin/server after changing server/ or src/model.ts
npm run mcp            # run the MCP server on stdio (for debugging)
npm run shot -- --out shots/x.png [--dark]
```

Test with a throwaway `PRIMER_HOME` (and `PRIMER_WORKSPACES`, `PRIMER_TRASH`), never the real `~/.primer`, `~/Primer` or Trash. For a live
check: `PRIMER_HOME=… claude -p --plugin-dir ./plugin "…"` in a linked
folder. After UI changes, take screenshots in light **and** dark mode and
look at them. Add a check to `scripts/smoke.mjs` for any new interaction.

## Roadmap

1. **Now:** local canvas + file storage, MCP server, Claude Code plugin
   (auto-load by folder, save/link/load commands). Agents keep a board's
   post-its current. Verified live with Claude Code.
2. Publish the plugin marketplace on GitHub (one-line install), and an
   `npx primer-mcp` package for other MCP apps.
3. **Hosted Primer** (Supabase or similar): sign-in, sync, and a remote MCP
   endpoint with OAuth. This brings ChatGPT (connectors need a public HTTPS
   server) and the same boards on every machine.
4. Proxy a board's MCP sources through Primer, so any agent gets the board's
   tools, not just a list of them.
5. Mac app (Tauri) with a menu-bar quick capture. Later: teams.

## Etiquette

- Don't commit unless asked.
- When you finish, report what changed, how you verified it, and any rough
  edges.
