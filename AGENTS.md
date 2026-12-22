# AGENTS.md: Pelota

**Pelota** is a local, open-source workspace for people who build. A board
keeps sketches, files, decisions and next steps alongside the code. It should
be useful from the first post-it, even if the person never connects an agent.

**Claude Code, Codex and OpenCode are optional.** All three use MCP to read and update the
same board. People can correct a decision, switch agents and keep working
without repeating the project history. Keep the canvas central. There is no
in-app chat. Don’t add one.

**First run.** A fresh install has one empty canvas and no welcome screen or
tips: one line in the middle (`.board-empty`) says to drop a project folder or
double-click for a board, ending with **Try a sample board** (`server/sample.ts`, `/api/sample`: `~/Pelota/Tip calculator`,
a tiny tested project in git with your post-it, Claude Code's next step (a default tip of 15%) and the conversation behind it, so a new person corrects a post-it and sees the agent build from their version; each canvas gets its own numbered project folder, reused only on that canvas. A banner above the sample board, `.sample-tip`, says what to try: the one exception to no tips, shown only there (`data.sample`), closed with its × (`pelota.sampleTipClosed`) or once an agent is opened on the board), and opening an agent from a board connects it.
A new board has the same kind of banner, `.start-tip`, with one line on what comes next (sketch, drop a screenshot or write a post-it): only
while the board has no post-its and no agent has worked on the canvas, never on the sample board or one still asking where it lives,
and gone for good (`pelota.startTipDone`) with its × or the first agent that's opened, running or has signed a card.
On the first agent launch on a blank board in a nonempty project folder,
both agents get the same short prompt asking them to offer an overview and wait
(`offerSetup` in `server/launch.ts`, `data.agents` records launches).
The board context keeps overview guidance while only the guide and conversations are present.
After acceptance, ask for up to five grounded notes about a real workflow, where to change
and test it, documented decisions and explicit plans. Skip unsupported details.
Sample boards and ~/Pelota workspaces skip the offer.
A canvas's first board, however it's made, is centred in view (`useNodesInitialized`, then `fitView`). Keep it that way: minimal copy, the canvas explains itself. Except on a fresh install (one empty canvas), a grey **Feedback** link sits at the bottom left: a new GitHub issue with the version filled in (`__PELOTA_VERSION__`, from `package.json` in `vite.config.ts`).

**Serving.** `npm run dev` mounts the API into Vite. `bin/pelota.mjs` (bundled
from `server/serve.ts` by `npm run build`) serves `dist/` and the same API on
127.0.0.1:4417 for `npm start` / `npx pelota`; it rejects other Host names.
**Start at login is asked for** (`server/login.ts`): the first run of
`pelota` in a Terminal asks "Start Pelota when you log in…? [Y/n]" (Enter: yes;
a no is remembered). Yes adds a macOS launch agent, `dev.pelota.server`, that runs it at login
through `run.sh` with the PATH it had, no browser, restarted on a crash. With no
Terminal to ask in, it's turned on and the canvas says so once. There's no button: `pelota --no-login` turns it off
(remembered in `~/.pelota/settings.json`, never turned back on by itself) and
`--login` on (`--install`, its old name, still works). **`pelota --uninstall` removes everything Pelota installed** (`server/uninstall.ts`,
asking first in a Terminal): the login item and running server, Claude Code's plugin and
marketplace, Codex's setup (`disconnectAgent`), and `~/.pelota`. Boards stay in their folders. While it's on, running `pelota` by hand hands off to the login
item's copy (`handOffToLoginItem`), so closing Terminal doesn't stop Pelota.
Run with npx, it first copies itself to `~/.pelota/app` (`stableCopy`), since
npm may clear its cache, and the login item runs that copy; a newer `npx pelota`
updates it and restarts the login item (an older one leaves it). Tests set `PELOTA_LAUNCH_AGENTS`.

**Words.** In the app and everything agents read, a **canvas** (Canvas — 1, Canvas — 2, …)
holds **boards** (one project each). In the code and the data file the old
names remain: a board is a `primer` node (`box`, `findBox`, `PELOTA_BOX`), and
a canvas is an entry in `boards` (`boardId`, `BoardBar`). Agent tools are
`list_boards`, `get_board`, `create_board` (parameter `board`; `canvas` for
`create_board`).

A **board** (`type: 'primer'`) is one project, and **it is a folder**
(`data.folder`, required): every card is a file in it, and `~/.pelota` holds
no content (see Storage). It has:
1. **AGENTS.md**: the folder's own `AGENTS.md` (or `CLAUDE.md` if that's all it
   has), shown as a file card with `data.guide`. A blank one writes no file.
   It can't be deleted, renamed or dragged to another board.
2. **Post-its** (`type: 'idea'`): `pelota/notes/<slug>.md`, plain text, with
   front matter `by`/`at` when an agent signed one; an edit by the person
   clears it. The file name is chosen once (from the first words) and kept.
   Tab on a selected or editing nonempty post-it, or Branch in its menu, creates a child in open space. Enter on a selected or editing nonempty post-it with one parent adds a sibling. Shift-Enter adds a line. Escape closes the editor. Drag the dot near the middle of either side onto another post-it on the same board to connect existing notes. Escape or releasing over empty space cancels. Shift-drag a single parent to move its branch on this board. Tidy branch in its menu (or the Tidy shortcut on one parent) arranges descendants around the stationary parent. Both stop at pinned or shared children. Select a connection and press Delete or Backspace to remove only that line. Disconnect in the post-it menu removes all incoming lines. Each child is a normal note with branchFrom in its layout (an array for multiple parents). Edges between distinct post-its sync both ways through board.canvas. Other edge types stay in the file. Agents read parent ids in get_board and use add_note with branchFrom instead of heading or near when asked.
   Pending post-it text stays in localStorage until the file save is confirmed
   (src/drafts.ts). On startup, Web Locks keep live windows' drafts separate.
   Abandoned drafts use the normal patch path so concurrent edits keep both
   versions. Recovery is best effort and requires local storage and Web Locks.
   Post-its link matching non-code board cards and HTTP(S) URLs. ⌘K inserts
   Markdown links to those cards or websites. Exact project-relative paths such as `src/player.js`
   open in a side panel tab. Use backticks for paths with spaces. Missing files,
   ignored files and line references such as `src/player.js:42` stay plain text. GitHub PRs and issues use compact labels.
   Double-click edits a short post-it. If the text overflows, double-click
   opens a scrollable reading view first, with links and attribution intact.
   Click text or press Enter to edit there. Escape or clicking outside collapses it.
   Project files open in the side panel. Save or Cmd/Ctrl+S writes
   explicitly. The server rechecks the project file list, resolves symlinks
   inside the project and checks the version before replacing a file. A conflict
   keeps the draft open. The panel can hand off to VS Code or Cursor, including
   for binaries, mixed line endings and files over 1 MiB (server/projectSource.ts).
   The folder menu opens the whole project in the external editor.
3. **Sources**: links (`pelota/links/*.webloc`, what Safari makes when a URL is
   dragged into Finder; `.url` and binary plists read too) and MCP servers
   (`pelota/mcp/<name>.json`). Add a server from the board’s **⋯** menu or press **S**. Tokens are `$NAME` references only
   (`isTokenRef` in `src/model.ts`): anything else may be the secret itself, so the canvas doesn't send it
   (`storedFields`), `applyPatch` drops it, it's never written or read from a file, and the MCP server refuses it.
4. **Files** (`type: 'file'`, `kind: text | image | conversation | other`):
   `pelota/documents/` for Markdown, diagrams and other text, `pelota/images/` for images,
   `pelota/files/` for other attachments. Created on demand. Loose files and files whose
   extension changes move on save (`fileDestination` in `server/folders.ts`), keeping their
   ids and layout. Agents get text inline (up to 2,000
   characters), other files as paths, and `read_file` / `write_file` tools.
   `other` files open in their own app on double-click (`POST /api/open`).
   Double-click an image to draw (P) or add text (H) without an agent.
   Save adds a separate PNG and selects it. The original stays intact.
   A text file with a Mermaid diagram (a `.mmd` file, or the first ```` ```mermaid ````
   block of a Markdown file) draws it on its card (`data.diagram`, `Diagram.tsx`;
   Mermaid is loaded only when one shows, and a broken one shows as text).
   Markdown documents (.md, .markdown) and the guide have Source and Preview in FileViewer.
   Double-click remembers the last choice locally. Edit and empty files open in Source.
   Preview renders the current text without loading external images or raw HTML.
   Text files, code, the guide and read-only conversations share a collapsible tabbed
   panel beside the canvas (below it on narrow windows). Images open over the canvas.
   Links to board cards select them without changing the panel. Double-click a text card
   to open it in a tab. Each canvas remembers tab references and the
   active tab, tab order and collapsed state locally (src/tabs.ts). Drag a tab horizontally to select and slide it or use Shift+Left/Right on the focused tab to reorder. Reopen with the sidebar icon or
   by opening a file. Resize up to 70% of the window. Project drafts stay in memory and block canvas
   switching and a clean quit until saved or discarded. The Mac app routes ⌘W to
   the active tab first. Closing the last tab returns the space to the canvas.
   Dropped code files link to one project file matched by name and contents. Explicit drops can link ignored code files inside the project. Only that path is remembered locally, outside search. Missing or ambiguous matches create nothing. Code file cards use the same source editor with Tab indentation, auto-indent and
   optional soft wrapping. Project files and code cards start unwrapped. The Wrap button toggles the current tab. Returning to a clean project tab refreshes it from disk. CodeEditor highlights supported languages up to 100,000 characters.
   ⌘⇧F searches the active project or selected board by filename, path and saved text, including post-its. Project files require an
   explicit save. Board files autosave. Cmd/Ctrl+S saves either immediately.
   ⌘F searches the active document in Source and closes when the panel collapses. Enter and Shift+Enter step through matches. Editable files show both fields. Find options (⋯) offers Replace and Replace All. Matching brackets highlight in the syntax layer.
5. **Sketches** (`type: 'drawing'`): `pelota/sketches/*.svg` with
   `data-pelota-sketch` (or the older `data-primer-sketch`) on the root (any other SVG is an image).
6. **Conversations** open read-only in Preview by default. Source shows the raw Markdown. The last choice is stored separately in `pelota.conversationView`. Files live in `pelota/conversations/*.md` (gitignored by a
   `pelota/.gitignore` Pelota writes, and the line is put back whenever a conversation is saved: `ignoreInBoard`). Claude Code's plugin runs
   `pelota-session-end.mjs` on SessionEnd (transcript → Markdown, no thinking;
   one file per session, updated on resume). For Codex, the
   Pelota server watches `~/.codex/sessions` (`watchCodex` in `server/watch.ts`)
   and saves each session to the board whose folder it runs in, as it goes; a
   closed Terminal window can't stop that. On starting, it catches up on the last day's
   sessions it missed (`recentSessionDirs`), leaving ones already saved alone. A conversation's layout entry keeps its session's id, never its path (`sessionKey` in `src/model.ts`: the layout is committed with a shared board, and Codex's path names the home folder); older entries with a path still match and are cleaned when the layout is next written. The Terminal script Pelota writes
   also runs `pelota-codex-import.mjs` after Codex exits, for when the server
   isn't running (same file: matched by session).

7. **Headings** (`type: 'heading'`, `HeadingNode`; **H**, or the toolbar's **H**): plain text on a board, a draggable right edge for wrapping and **no file**: text and place live in `.board.json` (`headings`) and as a JSON Canvas
   `text` node (`## Todo`) in `board.canvas`, whose text and place win when read. A heading holds the
   cards below it in its column (`headingOf` in `src/model.ts`), and `get_board` lists post-its under
   their headings (with ids). Agents use `add_heading` (the first below the cards, the next ones to its
   right, as lanes; same text reuses it), `add_note` with a `heading` (a new post-it straight into its section) and
   `move_note` (to the bottom of a heading's cards), all in `server/ops.ts`. Stack leaves headings where they are; Arrange keeps each heading's cards under it. Selected headings keep their ink and get a thin outline. Enter and
   Shift-Enter add lines, clicking away saves, and Escape cancels. Width follows the longest line until dragged. Wrapped headings keep their width and measured height. Dimensions are measured
   on the canvas and saved so agents can place notes below the whole heading. Multiline text also
   lives in the JSON Canvas node’s `pelotaHeading` field for recovery if a 0.1.15 writer
   truncates both files to the first line and resets the height.

**Git** (`server/git.ts`, `/api/git`): Pelota never stages or commits; sharing a board is the person's own `git add pelota`.
The top-right **⋯** shows the folder path on hover and opens Board options. This menu has one switch, **Share through Git**, with a line under it on what its position means (`gitState`,
asked when the menu opens; outside Git the switch stays off and disabled with a folder hint, and failed checks show a retry hint). Off (`keepOutOfGit`), it adds one line, `/<path>/pelota/`,
to the repository's own `info/exclude`, which is never committed, so the project's `.gitignore` and other clones don't
change; on removes the rule there that names the board's folder, whoever wrote it (`pelota/` typed by hand counts). It
can't be moved when the board is committed or staged (on), or when the project's own ignore rules keep it out (off).
It covers the whole `pelota/` folder. Files already committed stay committed. **Out of git is the default**
(`keepOutByDefault`): a board new to a git project, made there or moved there, starts with the switch off, so
`git add -A` can't share it by accident; one that's already committed (a cloned repo's) is left alone. The menu is a
fixed width. Hover over the three dots to see the full folder path.

**⌘C / ⌘V and Option-drag** duplicate only the selected cards, preserving spacing across boards.
Selecting a heading alone copies just that heading. Boards and their guide cards are excluded.
The clipboard holds a token for the current tab. File copies are resolved by source id during
the first patch (`prepareCopies` in `server/files.ts`). Both paste and Option-drop flush immediately.
`writeBox` copies the bytes after the destination folder exists, with no session link.
Each duplication is one undo step.

**⌘Z** undoes the person's last steps on the canvas (up to 30: a move, a resize, an edit, a new or
deleted card, a Tidy; `checkpoint` / `undo` in `src/store.ts`; the toasts' Undo is the same). Changes
from elsewhere (agents, git, Finder) are written into the remembered steps as they arrive
(`rebaseHistory`, from `applyBoard` in `src/sync.ts`), so ⌘Z never takes back an agent's work.
**⌘⇧Z** redoes a step. Both histories follow external changes. A new step clears redo and
switching canvas clears both. Shift-drag with the pencil on a board or image to snap a straight line in 45° increments. While drawing, these shortcuts work one stroke at a time,
including a stroke in progress. Putting the pencil away saves the remaining strokes as one sketch.

Positions, sizes and file signatures live in `pelota/.board.json` (with the
title), so it changes in git only when cards move. The same layout is also
written as **JSON Canvas** (jsoncanvas.org), `pelota/board.canvas`, so the board
opens in Obsidian and other canvas apps. Open `pelota/` as the vault. The guide stays outside it.
Once Obsidian has opened the board (it makes `pelota/.obsidian`; Pelota never does), Pelota supplies `pelota/.obsidian/snippets/pelota-cards.css` if missing. Only the user enables it in Obsidian’s Appearance settings. It also shows a heading as plain text, as Pelota does (an untouched 0.1.35 copy is replaced, `obsidianCards0135`), and `.obsidian/workspace*.json` goes in `pelota/.gitignore`.
Canvas file paths are vault-relative on save. Reads accept older project-relative paths too.
The board is a group (`pelotaBoard: true`), each ordinary file card a
`file` node (a link card a `link` node; post-its are color `"3"`). Its
positions transfer only when the full card fits inside the board (`importGeometry`). Only images (proportional) and diagrams accept external resizing. Use fenced Mermaid blocks in Markdown for diagrams shared with Obsidian.
Additional layout data stays in `.board.json`, so nothing depends on another app keeping our
fields. Nonempty plain text nodes become post-its with the same IDs. A new whole-file placement moves the existing card and redirects its arrows. Section embeds and unrelated nodes stay separate (`writeCanvas`). **A layout git left in conflict is merged
by Pelota** (`healMerge` in `server/folders.ts`, when a board is read): two people changing a board conflict in
`.board.json` and `board.canvas`, and Pelota writes both without markers, keeping every card and heading from both sides
(for one both changed, the incoming side's). `git add` stays the person's. A layout file that's there but can't be read
(`unreadable`) is never written over: the board's badge says **Layout in conflict** (`data.conflict`), agents are told,
and cards' own files are still written. **An older Pelota can't erase a newer one's layout**
(an agent session started before an update keeps running its old code): fields in `.board.json` this
Pelota doesn't know, the file's, a card's or a heading's, are kept when it saves (`keepUnknown`), so
add new layout data as new fields. A change that can't be written around raises `LAYOUT_FORMAT` and
sets `format` in the file: older Pelotas then leave the layout alone, the badge says **Needs a newer
Pelota** (`data.newer`) and agents are told to update. A post-it both sides edited still shows git's markers as its text. **Every card belongs to a
board**: the app won't create loose cards, dragging one off its board puts it
back, and `applyPatch` drops any it gets. Deleting a card moves its file to the
macOS Trash (`PELOTA_TRASH` in tests); Undo moves it back. **Boards and folders
stay in step:** deleting a board (or its canvas) moves its files to the Trash too (`trashBoard` in
`server/folders.ts`): a folder Pelota made in `~/Pelota` goes whole, a project keeps its own files
and AGENTS.md and loses only `pelota/`. The toast says which, and Undo or ⌘Z brings the board back
in the same folder with its files (`restoreBoard`, remembered a week in `cache.json`). Making a board on a folder that already has
`pelota/.board.json` (a cloned repo) picks it up. A board whose `~/Pelota` folder is removed
in Finder goes too, and isn't made again (`removed` in `cache.json`, so a late save from the canvas
can't bring it back). **Board folders are followed by identity** (`server/refs.ts`): the Pelota server notes each board
folder's macOS file reference (`file:///.file/id=…`, volume and inode, in `~/.pelota/refs.json`,
machine-specific). Creating or relinking a board records its folder reference under the index lock before returning, so a move needn't wait for the watcher. Reading a board whose folder is gone asks Foundation (`osascript -l
JavaScript`) where it is now: renamed or moved on the same disk, the board follows (a renamed
`~/Pelota` folder renames its board, or Pelota would rename it back); in the Trash or gone, the
board goes. Without a reference (another disk, never seen), a project's folder that disappears is looked for by name
(`followMissing` in `server/watch.ts`, the same search as dropped folders): found elsewhere with its
board inside, the board follows; found nowhere, it was deleted and the board goes too (Put Back,
then drop the folder on the canvas, brings it back). Pelota can't look in the Trash (macOS allows
that only with Full Disk Access), so "nowhere" is how it tells. The watcher also watches each board
folder's parent, so this happens at once. A project's `pelota/` deleted on its own (the project still
there) takes the board along too and isn't made again, unless git has ever tracked `pelota/` there
(`tracked` in `server/folders.ts`): then a branch without it may be checked out, so it waits. On a disk that isn't connected (`/Volumes/…`), the board
shows **Folder missing**, and nothing is written there until it's found; its menu offers **Find the
folder…** and a red **Delete board**. A board still in
`~/Pelota` (`data.workspace`) with no cards offers **Choose folder…** or **Keep in ~/Pelota**
(remembered in localStorage, `keepInHome`). Choosing moves its files into the
project and removes the empty workspace folder.

**Tidy and Stack** (`src/tidy.ts`, `TidyBar`): select two or more cards on one board (⌘-click, drag a
box from outside it, or ⌘-drag a box from inside it: `is-box-select` in `App.tsx`, while ⌘ is held a
press on a board's body falls through to the canvas) and two small buttons sit above them: **Tidy** (⌃⌥T) and
**Stack** (⌃⌥S: a stack per kind of card where the selection is, post-its in a messy
pile; `stack`, shared with `stack_board`). Tidy: Cards roughly in a row
or a column are lined up and evenly spaced; anything else is packed into masonry columns where the
selection is, in reading order. **Different kinds of card are grouped, like with like** (`byKind`): a band of
columns per kind, post-its first, then documents, images and sketches, links, and saved conversations last, with
AGENTS.md at the top left and the first band beside it. Headings and the cards under them are left as they are then;
`arrange_board` does the same for a whole board, moving a section down, whole, only when the cards above need the room. Select two or more boards instead and it tidies the boards the
same way, 40px apart (`BOARD_GAP`; cards inside selected boards go with them). Undo is on the toast. A multiple selection shows only each card's
own highlight, no box around them all.

**Renames keep a card's place** (`readBox` in `server/folders.ts`): a file
without a layout entry is matched to a card that lost its file by name, then
inode (Finder, `mv`), then content hash (git, another disk). Cards that lose
their file wait a week as orphans in `~/.pelota/cache.json` (with inodes and
hashes, which are machine-specific and stay out of the repo).

**What changed since you last looked** (`src/seen.ts`): the canvas remembers,
per board, what each card said when you last saw it (localStorage, by content,
not time, so any agent, git or Finder counts) and puts a small blue triangle in the top-right corner of cards that
differ, and a book with a blue dot beside the board's title. Your own canvas edits count as
seen; pressing a marked card clears it. Beside a board's title are three icons (`BoardMore`, `.head-icon`, the nav's size), always there and lighter while they hold nothing (`is-empty`): a book for changes (with a blue dot), a pin, a folder for the archive; the words and numbers are in their tooltips, and each opens its list. Changes (`CardList`) remembers the last card per board locally (`pelota.lastCard.<id>`).
Edited notes show their previous wording from the seen snapshot. Conversations come last.
A row takes you to its card (selected; the canvas moves only when the card is off screen or too small to read), **Clear** marks one as seen, **Clear all** the board. A board seen
for the first time starts clean.

**There is no separate handoff log.** Identical add_note calls reuse a post-it
within a board (within the requested heading when specified). Retrying update_note
with unchanged text preserves the original signature.  The board is the handoff: agents keep its
post-its current (add decisions and next steps, update what changed).
**The archive** (`server/archive.ts`): an archived card leaves the board and is kept as a file in
`pelota/archive/`, a folder no card reads (so older Pelotas ignore it). A post-it lies in it directly
(front matter `archived`, and `x`/`y` for where it sat); any other card goes to a subfolder named like
the one it came from (`archive/documents/…`), with when and its whole layout entry in `.board.json`'s
`archived`, so **Restore** returns the same card (id, place, size, signature, pin). Archived
conversations stay out of git (`archive/conversations/` is added to `pelota/.gitignore`), and a
session whose conversation is archived isn't saved onto the board again (`archivedSession`). It's
"archived", not "done": some people keep a Done section on the board, and agents move finished
post-its there instead when a board has one. Keep the original request and append one short outcome, replacing any prior outcome. Include a verified PR link when relevant. Agents archive post-its only (`archive_note`); the
person archives any card but AGENTS.md. A folder icon beside the board's title says how many in its tooltip (`data.archived`,
`ArchiveList`): the list, the latest first, each with **Restore**. `search` finds archived
post-its and the text of archived documents and conversations, and `get_board` says how many there
are. `remove_note` is for what was wrong. Split out any unfinished points first so they stay visible.

**The ⋯ on a card** (`CardMenu`, shown on hover or when selected; AGENTS.md has Edit and Pin only, and images
and sketches have no menu, keeping the picture clear). Its menus, the archived list and the folder menu
close when movement starts and during continued user gestures via App and useCanvasMenu.
Actions include Edit (a document or
post-it; **Open** for an image, conversation or other file: what double-click does) where applicable, Show in Finder (one regular card, /api/reveal), Pin, Archive, Delete. With other cards of the board selected too, it acts on
all of them. Archive puts Undo on the toast.

**Pin**: only the person pins, from that menu. A post-it's pin is in its own file (front matter
`pinned: true`); any other card's is in the board's layout (`pin` on its entry, `data.pinned`; the one
thing `applyPatch` takes from the app for a file card). A pin icon beside the board's title, between the book and the folder, has a list that takes you to each one (the same `CardList`, each row with **Unpin**, one undo step). A pinned card shows a small pin and is left
where it is by Tidy, Stack, `arrange_board` and `stack_board`. A pinned post-it also never fades, is
listed first for agents with what a pin means, keeps its pin through an agent's `update_note`, and
can't be archived or removed by an agent (`PINNED`).

**Two agents in one folder** (`server/session.ts`): each session's file notes its agent and the
files its turns changed (`touched`, from the Stop hook's git comparison; the first session to stop
after a change takes it). A session starts with **Also working here** (`workingHere`: the sessions
active in the folder in the last half hour and their files), `get_board` ends with it, a session that ended isn't listed (`endSession` from Claude Code's SessionEnd hook;
Codex has no such hook, so each session also notes its agent's process, `agentPid`, and is over once
that's gone), a file Claude Code's own Edit or Write calls name is its own even when the other agent
stopped first and took it (`disown`), the Stop
hook doesn't ask one agent about a file the other left as it is, and on the canvas an agent running
in a board's folder shows **Active** under **⋯ → Agents**. The running button lists changed files (`/api/running`,
`changed`; `src/running.ts`). Old files with
a `log` are migrated to signed post-its (`migrateLogs`).

**Agents** lists VS Code and Grok Build (Cursor) alongside the CLIs. Missing editors link to installation. **Open editor** launches a configured editor. Tooltips show verified MCP access within 24 hours. Retry shows permission guidance. Opening a named editor in Agents remembers it across boards for Open in Editor and files opened via search. A missing editor falls back without changing that preference. Open launches a CLI. Active selects its matching Apple Terminal tab by TTY. Option-click starts another session. No checkmarks.
The editor handles its own install prompt and settings. Pelota passes a local stdio command
using the current Node executable and Pelota's MCP server. The connection covers the local
Pelota installation, so use the project folder when requesting a board. This is independent
of adding another MCP server to a board.

**⋯ → Agents** in the board header (`BoardAgents`, `server/launch.ts`) opens Claude Code, Codex or OpenCode in that board’s folder. OpenCode receives sinceLastSession on the first get_board per board per MCP connection. OpenCode gets Pelota and board MCP servers plus a session plugin via OPENCODE_CONFIG_CONTENT. On session.idle, server/opencode.ts saves the visible conversation in the linked folder, skipping the automatic welcome, subagents, reasoning and tool output. All three agents open in Terminal. Selected cards remain available via MCP get_selection. The terminal button in the toolbar is disabled with no agents. It focuses a single running session or lists sessions to choose from when several are running. In a Terminal window: there, agents run in the board's folder (a
self-deleting `.command` file), Codex starts with a one-line message ("Load the Pelota board …"); how to load it, report
only what's on the board and then wait goes in `-c developer_instructions`, with Pelota's MCP server
(`-c mcp_servers.pelota…`). A Codex that isn't connected yet is connected first (`codexConnected`).
Claude Code runs the plugin from its own copy, refreshed only on a version change, so
`refreshClaudePlugin` (`server/connect.ts`) reinstalls it when it differs from `plugin/`: at
startup and before each Claude launch from the board. Not when Claude Code says it reads the plugin
from `plugin/` itself (`readFromFolder` in `claude plugin list`), and the connection check waits for a refresh
rather than show Claude Code as not connected while it runs. A board made without a folder gets its
own, `~/Pelota/<title>` (`PELOTA_WORKSPACES` overrides), renamed with the board's title, but not while
something runs in it (`folderInUse`, lsof): the server renames it once nothing does (`renameIfFree`, every 15 s). Terminal agents get
`PELOTA_BOX=<id>`, which the session hook prefers over the folder, so a
board loads in any folder. **Change folder…** (and the agent tool `link_folder`,
both `setFolder` in `server/db.ts`) shows the board already in the picked folder
if it has a `pelota/` (the old folder keeps its files), and otherwise moves the
board's `pelota/` there (`moveBoard`). **Dropping a folder from Finder** on the
canvas makes a board for it (`dropFolder` in `launch.ts`): browsers give only
its name and contents, so the server finds it by name (Spotlight, then the
usual project folders) and keeps the one whose contents match, or asks with
the folder picker. Tests set `PELOTA_LAUNCH_LOG`, `PELOTA_PICK_FOLDER` (answers
the folder picker; `PELOTA_PICK_FILE`, when it exists, overrides it) and `PELOTA_FIND_ROOTS` (where dropped folders are looked
for), so nothing really opens. Card footers show authors. Editor rows show **Active** for 30 seconds after board access.

**Canvases** are named canvases of boards. The switcher searches names at six canvases.
Archive hides a canvas locally and stops its folder watchers. Restore opens it again.
One canvas must stay active. The local index stores the archived flag. The app requests
one canvas with /api/state?canvas= and saves ordinary edits within that canvas.
Other entries must survive scoped saves. Cross-canvas file copies and global agent
operations still use the full state.
 There's no Connect UI: choosing an agent on a board connects it the first time. Missing CLIs show Install links. Launch preferences appear once a CLI is available. All boards share the check at startup and on window focus (`src/installedAgents.ts`). The creation toolbar stays independent of agents. Connection details (`server/connect.ts`: the
Claude Code plugin via its CLI; for Codex, `[mcp_servers.pelota]` in its TOML (with
`approval_mode = "approve"` for the tools that stay inside `pelota/`, `APPROVED`; `link_folder`,
`create_board`, `rename_board` and `update_agents_md` still ask)
plus a marked block in `~/.codex/AGENTS.md` for Codex versions without hooks, and Pelota's
SessionStart and Stop hooks in `~/.codex/hooks.json`, keeping the person's own; Codex runs them
once the person trusts them, and asks at startup). Tests use a fake
`HOME` and a fake `claude` on `PATH`, never your real apps.

It's meant to be used by other people, so it's a product. Individuals first.
**Functionality before polish.** Propose new concepts before building them.

## Stack

- **Vite + React + TypeScript**, React Flow (`@xyflow/react`) for the canvas,
  Zustand for UI state, oxlint, Playwright.
- **Storage:** boards live in their folders (`server/folders.ts`).
  `~/.pelota/pelota.json` (`PELOTA_HOME` overrides) is only the index:
  canvases, and each board's id, folder, position and size. `server/db.ts`
  keeps the `PrimerState` shape the app and ops use: `readState()` assembles it
  from the folders (`assemble`), and `mutate()` runs a change under a lock
  directory and writes it back (`persist`: new cards get files, changed ones
  are rewritten, deleted ones go to the Trash), then bumps the index's
  `version`. Card paths sit beside the state (`locsOf`), never sent to the app.
  Old single-file data is moved into folders on first read (`fromOldState`),
  keeping `pelota.json` and `files/` in `~/.pelota/backup-<date>/`.
- **Watching:** the Pelota server (`serve.ts`, or the Vite plugin) watches
  every board folder (`server/watch.ts`, `fs.watch` recursive) and, when the
  boards read differently, saves and bumps the version, so Finder drops,
  editor saves and git pulls reach the canvas within a moment.
- **MCP server:** `server/mcp.ts` (stdio, `@modelcontextprotocol/sdk`).
  Tools: `list_boards`, `get_selection`, `get_board` (by board or folder; lists post-its with ids
  and authors), `add_note`, `update_note`, `remove_note`, `add_source`,
  `archive_note` (see The archive), `update_agents_md`, `link_folder`, `create_board`, `add_heading` and `move_note` (see Headings),
  `rename_board` (when the person asks, or to name an
  "Untitled" board), `search` (every word; also the full text of
  text files and conversations, with path, line and speaker), `tidy_board`,
  `arrange_board` (masonry columns, like with like, AGENTS.md first, the same as Tidy: `byKind` in `src/tidy.ts`) and
  `stack_board` (a messy pile of post-its, a neat stack per other kind; a
  post-it lying on another is `is-piled` and doesn't fade). Both only when
  the person asks, and both work on just the cards selected on the canvas when two or more
  on that board are (the canvas sends its selection, `/api/selection` → `~/.pelota/selection.json`,
  `server/selection.ts`; cleared when the page closes). Its
  read-only `get_selection` tool takes the same board or folder as `get_board`.
  One card suffices for this tool. The canvas shares only ids and clears mixed-board selections.
  Agents fetch current content on demand, including positions, post-its, small images, text and SVG.
  For short corrections, check the selection first. Edit the selected post-it with `update_note` by default. Answer questions without edits and change project files only on clear request.
  Larger files and conversations stay references for `read_file`. Its
  `instructions` tell agents to read first and keep the post-its current.
  **Tidying:** a post-it's `edited` is its file's mtime (read, never written).
  Unchanged for `STALE_DAYS` (7) it fades on the canvas, and `get_board` says
  the board needs tidying (also past `TIDY_OVER`, 12 post-its); `tidy_board`
  lists ages and how to clean up, changing nothing itself.
- **Errors** say what happened and what to do. A failed agent setup is kept
  (`agentProblem` in `server/connect.ts`) and shown as Retry in the board’s Agents menu, with the reason in its tooltip, until a later attempt works. When the
  canvas can't reach the server, it says to start Pelota again (`NOT_RUNNING`).
  Post-its are signed with the client's name ("Claude Code") unless the
  agent passes one.
- **Local API** for the canvas: `server/api.ts`, mounted at `/api` in the Vite
  dev server. Same-origin writes only.
- **Claude Code plugin:** `plugin/`, listed by `.claude-plugin/marketplace.json`
  generated by scripts/build-plugin.mjs for dev, smoke and builds. It bundles the MCP server, a `SessionStart` hook
  (`server/hook.ts`) that injects the linked board as context, starting with
  what others changed in its post-its since this agent's last session there
  (`server/since.ts`, `~/.pelota/seen/<board>.json`; Claude Code and Codex each
  keep their own view, and their own post-its are left out) (kept under
  ~9,000 characters, Claude Code's inline limit: AGENTS.md is left out when
  CLAUDE.md is it or imports it, and given as a path when too big), a `Stop`
  hook (`server/stop.ts`) that sends Claude back once to update the post-its
  when a turn changed files and didn't touch the board (a board tool call, or any
  change to a card's file in `pelota/`: a document counts, conversations and the layout don't).
  A few lines changed in files that were clean before the turn (a typo) aren't asked about (`smallEdit`, through git only).
  Build outputs aren't changes to note (`generated` in `server/session.ts`: lockfiles, source maps,
  and files the project marks `linguist-generated` in `.gitattributes`, as this repo does for
  `bin/pelota.mjs` and `plugin/server/*.mjs`), and a turn that ends while Claude Code waits for a
  background command isn't asked until that finishes (`waiting`, up to 20 minutes). Codex runs the same two scripts from
  `~/.codex/hooks.json` (`fromCodex`: its transcript is a rollout file, and its
  tools run through code, so for Codex only git says what changed). What changed comes from git:
  the SessionStart hook fingerprints the folder's working tree (`server/session.ts`,
  one file per session in `~/.pelota/sessions/`, gone after a week) and each stop
  compares with the last; outside git, Edit/Write calls and shell commands that
  look like writes. Board files (`pelota/`) don't count. And the
  commands `/pelota:tidy` (link if needed, save the session, clean up,
  `arrange_board`) and `/pelota:stack` (`stack_board`; it was `/pelota:consolidate` and `pile_board`,
  and connecting Codex removes the old `pelota-consolidate` skill, `RETIRED`). Codex gets the
  same steps as skills, `~/.codex/skills/pelota-<command>/SKILL.md`, written by
  `connectAgent` from `plugin/commands/*.md` (`COMMANDS`; keep those files
  agent-neutral apart from `$ARGUMENTS`).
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
src/App.tsx           canvas and toolbar
src/useCanvasInput.ts keyboard, clipboard and external drops
src/useCardDrag.ts    moving and copying cards between boards
src/useCanvasPlacement.ts  board targeting and card creation
src/nodes/            IdeaNode, SourceNode, PrimerNode (the box)
src/nodes/            … FileNode (text, images, conversations), DrawingNode (sketches)
src/components/       BoardBar, DocumentPanel, FileViewer, CodeEditor, ProjectEditor, BoardAgents
src/tidy.ts           Tidy for selected cards: line up, or masonry columns
src/seen.ts           what changed since you last looked (per board, in localStorage)
server/folders.ts     boards as folders: assemble, persist, renames, migration, moveBoard
server/watch.ts       watches board folders while Pelota runs
server/files.ts       file cards (putFile, writeText, renameFile), box Markdown with files
server/conversations.ts  transcripts → Markdown (Claude Code, Codex)
server/connect.ts     detect and connect agents (one click)
server/launch.ts      open an agent in a board’s folder
server/running.ts     which agents are running on the boards (ps, lsof), for the terminal menu
server/git.ts         whether a board is in git, and the switch that keeps it out
server/db.ts          the index, the lock, readState / mutate
server/ops.ts         operations (findBox by id or title, applyPatch, …)   server/place.ts  where new cards go
server/mcp.ts         MCP server        server/hook.ts   SessionStart hook (Claude Code and Codex)
server/since.ts       what changed on a board since an agent's last session there
server/stop.ts        Stop hook (Claude Code and Codex): update the board before finishing
server/session.ts     what the hooks remember per session (git fingerprint, last tool call)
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
  watches the index in `~/.pelota`, which every writer bumps), and the canvas
  reloads the open canvas when nothing is pending, or right after its own save
  finishes. A refresh fetched before a local change (an Undo, a move)
  is dropped, not applied over it (`localEdits`); the pending save refreshes again. Polling `/api/version` every 1.5 s is the fallback while that
  stream is down, and every 6 s while it's up; the server also re-reads the index's version every second while a canvas
  listens (`versionCheck` in `server/watch.ts`), since macOS drops file notices when it's busy. The card being edited is never replaced
  under the cursor.

**Renamed from Primer.** Pelota was called Primer; code names like the `primer` node type,
`PrimerNode`, CSS classes and localStorage keys keep the old name. Moving an existing setup
over: `server/migrate.ts` (`~/.primer` → `~/.pelota`, `~/Primer` → `~/Pelota`),
`adoptPrimerFolder` (a board's `primer/` → `pelota/`, on first read), `agentsFromPrimer` and
`retirePrimerPlugin` (Codex's entries and skills, Claude Code's plugin and marketplace), and
`retirePrimerLoginItem` (`dev.primer.server`).

## Gotchas

- **Ideas and sources in a board are React Flow child nodes** (`parentId`),
  positioned relative to the board. Agent-added cards are placed by
  `place()` in `server/place.ts`: under the heading asked for (`add_note`'s `heading`) or one named for
  the card's kind (a saved conversation under "Conversations", `HOME`). If appending would cross a
  heading, try an earlier gap in that column. If full, explicit adds and moves return an error.
  Automatically filed cards fall back to loose placement. For a new decision about a selected image
  or sketch, pass its id from `get_selection` as `near` to `add_note`. An explicit heading wins.
  Otherwise try a free spot next to that visual inside the board, outside heading columns.
  Normal loose placement keeps a card beside its own kind,
  below the newest one or, where the board ends, at the top of a new column next to them, so a group
  fills the board's height before anything grows. Otherwise scan gaps along card edges in reading
  order, favoring nearby cards of the same kind for equally compact placements. When full, prefer growth that keeps the board close to 5:4 and avoids new overlaps with
  neighbouring boards. Files discovered on disk see headings before placement. A heading's cards
  still stay in one column.
- **Stacking:** `bringToFront` (on pointer-down) gives each top-level item a
  band of 10,000 z-index layers, with its cards inside the band, so pressing a
  card lifts its whole board. `.board` has `isolation: isolate` so those layers
  stay under the bars and dialogs. zIndex is UI-only (not stored).
  Post-its come from the server oldest first (`readBox`), so the newest is
  drawn on top; cards an agent adds or moves are put above their board's
  others in that order (`restack` in `src/sync.ts`).
- **A board is never smaller than its content:** its `NodeResizer` minimum is
  computed from its cards.
- **Boards grow, never shrink.** `fitBoxes` grows a board when a card inside it
  changes size or is dropped near the edge. New cards are clamped inside
  the board (`placeAt`) so they don't stretch it into its neighbours. The card
  being edited is skipped, because its form is bigger than the finished card. Children must come **after** their parent in `nodes`.
  Re-parenting happens in `onNodeDragStop` in `useCardDrag.ts`.
- Ideas aren't DOM children of their board, so tests can't find "the board
  containing this idea's text". Select boards by title.
- During a drag, React Flow's internal positions lag one frame. Hit-test with
  the dragged node's own `position` (`liveRect`).
- **React Flow hides new nodes until they're measured**, so `autoFocus` does
  nothing on them. Use `useFocusWhenVisible`.
- Inputs inside nodes need the `nodrag` class (and `nowheel` if they scroll).
- Development uses Node 26 to run `server/*.ts` directly (type stripping), so imports need the
  `.ts` extension and no TS-only syntax (enums, parameter properties).

## Run and verify

Use Node 26 for development. Run `npm ci` after cloning. Browser tests need
Chromium (`npx playwright install chromium`). The CLI and plugin bundles are
generated locally. Development builds the plugin and smoke tests build the app.
`npm pack` and `npm publish` both build before packaging.

```sh
npm run dev            # http://localhost:5173 (data: ~/.pelota)
npm run build          # type-check + production build: must pass
npm run lint           # oxlint: must be clean
npm test               # unit and integration tests
npm run smoke          # end-to-end: canvas + MCP agent + hook, own server and temp data: must pass
npm run build:plugin   # rebuild plugin/server after changing server/ or src/model.ts
npm run mcp            # run the MCP server on stdio (for debugging)
npm run shot -- --out shots/x.png [--dark]
```

Test with a throwaway `PELOTA_HOME` (and `PELOTA_WORKSPACES`, `PELOTA_TRASH`), never the real `~/.pelota`, `~/Pelota` or Trash. For a live
check: `PELOTA_HOME=… claude -p --plugin-dir ./plugin "…"` in a linked
folder. After UI changes, take screenshots in light **and** dark mode and
look at them. Add a check to `scripts/smoke.mjs` for any new interaction.

## Etiquette

- Don't commit unless asked.
- When you finish, report what changed, how you verified it, and any rough
  edges.
