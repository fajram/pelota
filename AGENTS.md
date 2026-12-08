# AGENTS.md: Primer

**Primer** is shared memory for working with agents. It fixes three problems:
context is scattered, switching agents means starting over, and the tools are
too complicated.

**The product is the connection, not a chat.** People keep using the agents
they like. **Primer supports two: Claude Code and Codex**, and aims to make them excellent together. Primer is where their
project context lives, and every agent reaches it through MCP. The canvas is
the person's view of that memory. There is no in-app chat; don't add one.

A **box** (`type: 'primer'`) is one project. It has:
1. **AGENTS.md**: a file card (`type: 'file'`, name `AGENTS.md`), blank by
   default, that every agent follows. `prepare()` in `server/files.ts` gives
   every box one (on every write) and moves old `agentsMd` fields into it. It
   can't be deleted on the canvas.
5. **Files** (`type: 'file'`, `kind: text | image | conversation`): bytes on
   disk at `~/.primer/files/<id>/<name>`; the node keeps name, preview, `by`,
   `at`. Agents get text inline (up to 2,000 characters), images and sketches
   as paths, and `read_file` / `write_file` tools.
6. **Sketches** (`type: 'drawing'`): pencil strokes as SVG path strings in the
   node's coordinates; written to `sketch.svg` when an agent reads the box.
7. **Conversations**: `kind: 'conversation'` files. Claude Code's plugin runs
   `primer-session-end.mjs` on SessionEnd (transcript → Markdown, no thinking;
   one file per session, updated on resume). Codex has no hooks, so the
   Terminal script Primer writes runs `primer-codex-import.mjs` after Codex
   exits (reads `~/.codex/sessions`, this folder only).
2. **Post-its** (`type: 'idea'`): square notes, plain text (child nodes).
   Agents add, update and remove them; `by`/`at` sign agent-written ones,
   and an edit by the person clears the signature.
3. **Sources**: links and MCP servers, added like post-its (child nodes).
   Tokens are `$NAME` references only. The MCP server refuses raw secrets.
4. **Linked folders** (`folders`): repos. Claude Code in one of them (or a
   subfolder) loads the box automatically. A folder belongs to one box.

**There is no separate handoff log.** The box is the handoff: agents keep its
post-its current (add decisions and next steps, update what changed, remove
what's done). One place to look, no history to wade through. Old files with
a `log` are migrated to signed post-its (`migrateLogs`).

**Drag an agent onto a box to open it there** (`AgentDock`, `server/launch.ts`):
Terminal agents run in a new Terminal window in the box's folder (a
self-deleting `.command` file), Codex starts with a prompt that loads the box. A box without a folder gets its
own workspace, `~/Primer/<title>`, linked to it. Terminal agents get
`PRIMER_BOX=<id>`, which the session hook prefers over the folder link, so a
box loads in any folder. Folders are optional: they say where an agent works
and let Claude Code auto-load a box in your repo. Tests set `PRIMER_LAUNCH_LOG` and
`PRIMER_PICK_FOLDER` (answers **Choose another folder…**), so nothing really opens. Box headers show the agents that
signed its post-its.

**Boards** are named canvases of boxes. **Connect agents** finds agents on
this computer and connects each in one click (`server/connect.ts`: the
Claude Code plugin via its CLI; for Codex, `[mcp_servers.primer]` in its TOML
plus a marked block in `~/.codex/AGENTS.md`, since Codex has no session hooks). Tests use a fake
`HOME` and a fake `claude` on `PATH`, never your real apps.

It's meant to be used by other people, so it's a product. Individuals first.
**Functionality before polish.** Propose new concepts before building them.

## Stack

- **Vite + React + TypeScript**, React Flow (`@xyflow/react`) for the canvas,
  Zustand for UI state, oxlint, Playwright.
- **Storage:** one JSON file, `~/.primer/primer.json` (`PRIMER_HOME`
  overrides). `server/db.ts` does every change as read-modify-write under a
  lock directory, written atomically, and bumps `version`.
- **MCP server:** `server/mcp.ts` (stdio, `@modelcontextprotocol/sdk`).
  Tools: `list_boxes`, `get_box` (by box or folder; lists post-its with ids
  and authors), `add_note`, `update_note`, `remove_note`, `add_source`,
  `update_agents_md`, `link_folder`, `create_box`, `search`. Its
  `instructions` tell agents to read first and keep the post-its current.
  Post-its are signed with the client's name ("Claude Code") unless the
  agent passes one.
- **Local API** for the canvas: `server/api.ts`, mounted at `/api` in the Vite
  dev server. Same-origin writes only.
- **Claude Code plugin:** `plugin/`, listed by `.claude-plugin/marketplace.json`
  at the repo root. It bundles the MCP server, a `SessionStart` hook
  (`server/hook.ts`) that injects the linked box as context, and the commands
  `/primer:link`, `/primer:save` and `/primer:load`.
  `plugin/server/run.sh` finds Node (PATH, nvm, Homebrew, Volta, fnm),
  because Claude Code may start plugins without the shell's nvm setup.
  `plugin/server/*.mjs` are **build outputs** of `npm run build:plugin`
  (rolldown, dependencies inlined). Rebuild them after changing `server/` or
  `src/model.ts`.

## Layout

```
src/model.ts          data model + boxToMarkdown, shared by app and server (no DOM/Node imports)
src/sync.ts           canvas ⇄ local API: debounced per-card saves, polls /api/version for agents' changes
src/store.ts          UI state (Zustand), fitBoxes
src/App.tsx           canvas, keyboard, paste/drop, drag-to-reparent
src/nodes/            IdeaNode, SourceNode, PrimerNode (the box)
src/nodes/            … FileNode (text, images, conversations), DrawingNode (sketches)
src/components/       BoardBar, FileViewer, PencilLayer, ConnectPanel, AgentDock
server/files.ts       files on disk, AGENTS.md for every box (prepare), box Markdown with files
server/conversations.ts  transcripts → Markdown (Claude Code, Codex)
server/connect.ts     detect and connect agents (one click)
server/launch.ts      open an agent on a box (dock drag-and-drop)
server/db.ts          the data file
server/ops.ts         operations (findBox by id or title, place new cards, applyPatch, …)
server/mcp.ts         MCP server        server/hook.ts   Claude Code SessionStart hook
server/api.ts         local API (Vite plugin)
plugin/               the Claude Code plugin (manifest, .mcp.json, hooks, commands, bundled server)
scripts/smoke.mjs     end-to-end test     scripts/build-plugin.mjs   bundles plugin/server
```

## Sync rules

- The canvas saves **only the cards that changed** (`/api/patch`, upserts and
  removes). Agents' additions between saves survive.
- `applyPatch` **never takes `folders` or file data from the app.** Files
  change through `/api/files*` and MCP tools; the app only moves and resizes
  them.
- `applyPatch` **never takes `folders` from the app.** They change only
  through their own operations (agents, or `/api/box`), so a stale canvas
  can't undo a link.
- Only the latest refresh applies, and it shows the board the person asked
  for last (`wantedBoard`), so a slow background refresh can't undo a board
  switch.
- The canvas polls `/api/version` every 1.5 s and reloads the open board when
  it changed and nothing is pending. The card being edited is never replaced
  under the cursor.

## Gotchas

- **Ideas and sources in a box are React Flow child nodes** (`parentId`),
  positioned relative to the box. Agent-added cards are placed by
  `place()` in `server/ops.ts` (first free grid slot; grows the box).
- **Stacking:** `bringToFront` (on pointer-down) gives each top-level item a
  band of 10,000 z-index layers, with its cards inside the band, so pressing a
  card lifts its whole box. `.board` has `isolation: isolate` so those layers
  stay under the bars and dialogs. zIndex is UI-only (not stored).
- **A box is never smaller than its content:** its `NodeResizer` minimum is
  computed from its cards.
- **Boxes grow, never shrink.** `fitBoxes` grows a box when a card inside it
  changes size or is dropped near the edge. New cards are clamped inside
  the box (`placeAt`) so they don't stretch it into its neighbours. The card
  being edited is skipped, because its form is bigger than the finished card. Children must come **after** their parent in `nodes`.
  Re-parenting happens in `onNodeDragStop` in `App.tsx`.
- Ideas aren't DOM children of their box, so tests can't find "the box
  containing this idea's text". Select boxes by title.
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

Test with a throwaway `PRIMER_HOME`, never the real `~/.primer`. For a live
check: `PRIMER_HOME=… claude -p --plugin-dir ./plugin "…"` in a linked
folder. After UI changes, take screenshots in light **and** dark mode and
look at them. Add a check to `scripts/smoke.mjs` for any new interaction.

## Roadmap

1. **Now:** local canvas + file storage, MCP server, Claude Code plugin
   (auto-load by folder, save/link/load commands). Agents keep a box's
   post-its current. Verified live with Claude Code.
2. Publish the plugin marketplace on GitHub (one-line install), and an
   `npx primer-mcp` package for other MCP apps.
3. **Hosted Primer** (Supabase or similar): sign-in, sync, and a remote MCP
   endpoint with OAuth. This brings ChatGPT (connectors need a public HTTPS
   server) and the same boxes on every machine.
4. Proxy a box's MCP sources through Primer, so any agent gets the box's
   tools, not just a list of them.
5. Mac app (Tauri) with a menu-bar quick capture. Later: teams.

## Etiquette

- Don't commit unless asked.
- When you finish, report what changed, how you verified it, and any rough
  edges.
