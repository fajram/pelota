// The data model, shared by the web app, the local API and the MCP server.
// Keep this file free of DOM, React and Node imports.

/** A token is stored by name only: `$GITHUB_TOKEN`, read from the environment. Anything else may be the secret itself and is never written or shown. */
/**
 * How a conversation's session is remembered: its id, never its path. Codex's is a file under the
 * home folder, and the layout this lands in is committed with a shared board.
 */
export const sessionKey = (s: string) => (s.includes('/') ? s.slice(s.lastIndexOf('/') + 1).replace(/\.jsonl?$/, '') : s)

export const isTokenRef = (t: unknown): t is string => typeof t === 'string' && /^\$[A-Za-z_]\w*$/.test(t)

/** A web link or a remote MCP server an agent can use. `token` may be `$NAME` (read from the environment). */
export type Source =
  | { id: string; kind: 'link'; url: string }
  | { id: string; kind: 'mcp'; name: string; url: string; token?: string }

/** A source before it has an id. */
export type NewSource = Source extends infer S ? (S extends Source ? Omit<S, 'id'> : never) : never

/**
 * A post-it. `by` is set when an agent wrote or last edited it (absent: the person). `edited` is
 * when its file last changed: read from the file, never written.
 */
/** `pinned`: the person pinned it (only they can): it matters most, never fades, and agents don't archive, remove or rearrange it. */
export type IdeaData = { branchFrom?: string | string[]; text: string; by?: string; at?: string; edited?: string; pinned?: boolean }

// Keep the original scalar layout for a single parent. Canvas can link several.
export function branchParents(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
}

export function branchValue(ids: string[]) {
  return ids.length > 1 ? ids : ids[0]
}

/** A post-it unchanged this long is stale: the canvas fades it, and agents are asked to tidy. */
export const STALE_DAYS = 7
/** More post-its than this on a board, and agents are asked to tidy it. */
export const TIDY_OVER = 12
const DAY = 86_400_000
/** Whole days since a post-it last changed (0 if unknown). */
export const daysUnchanged = (d: { edited?: string }, now = Date.now()) => (d.edited ? Math.max(0, Math.floor((now - Date.parse(d.edited)) / DAY)) : 0)
export const isStale = (d: { edited?: string; pinned?: boolean }, now = Date.now()) => !d.pinned && daysUnchanged(d, now) >= STALE_DAYS
/** Does this board's set of post-its need tidying, and why (for get_board)? Empty if not. */
export function tidyReason(notes: IdeaData[], now = Date.now()): string {
  const stale = notes.filter((n) => isStale(n, now)).length
  const reasons = [
    ...(notes.length > TIDY_OVER ? [`${notes.length} post-its`] : []),
    ...(stale ? [`${stale} unchanged for ${STALE_DAYS} days or more`] : []),
  ]
  return reasons.join(', ')
}

/** A source card. `url` is empty while the card is still being filled in. */
export type SourceData = NewSource & { pinned?: boolean }

/**
 * A file on the canvas: a text file (AGENTS.md is one), an image, a saved conversation, or any
 * other file (opens in its own app). The bytes live in the board's folder; the node keeps a preview.
 */
export type FileData = {
  /** The person pinned it (see IdeaData). Kept in the board's layout, since a file can't carry it. */
  pinned?: boolean
  /** Pending canvas duplicate. The server resolves the file by id on first save. */
  copyFrom?: string
  name: string
  kind: 'text' | 'image' | 'conversation' | 'other'
  /** First few hundred characters, for the canvas (text and conversations). */
  preview?: string
  /** A Mermaid diagram the file holds (a .mmd file, or the first ```mermaid block), drawn on the card. */
  diagram?: string
  size?: number
  /** Who wrote it (absent: the person), and when it last changed. */
  by?: string
  at?: string
  /** For conversations: the agent session it came from (a resumed session updates the same file). */
  session?: string
  /** The board's instructions: AGENTS.md (or CLAUDE.md) at the top of the folder. Can't be deleted. */
  guide?: boolean
}

/** A pencil sketch: SVG path strings in the node's own coordinates. */
export type DrawingData = { paths: string[]; edited?: string; pinned?: boolean }

/**
 * A heading: plain text on a board ("Todo", "Done") that holds the cards below it in its column.
 * It has no file: it's arrangement, kept in pelota/.board.json and board.canvas.
 */
export type HeadingData = { wrap?: boolean; text: string }

/** How wide a heading's column is at least, whatever its text (a post-it's width). */
export const HEADING_COLUMN = 160
/** A heading's height on the canvas. */
export const HEADING_H = 32
/** One 28px line per explicit break plus the heading's vertical padding. */
export const headingHeight = (text: string) => HEADING_H + (text.split('\n').length - 1) * 28

type Rect = { position: { x: number; y: number }; width?: number }
/**
 * The heading a card is under: of the headings above it whose column it overlaps, the nearest.
 * A heading's column runs from its left edge across its width (at least HEADING_COLUMN), and down
 * to the next heading. Cards above every heading, or beside them, are under none.
 */
export function headingOf<H extends Rect>(headings: H[], card: Rect & { id?: string }, cardW: number): H | undefined {
  let best: H | undefined
  for (const h of headings) {
    const left = h.position.x
    const right = left + Math.max(h.width ?? 0, HEADING_COLUMN)
    if (h.position.y > card.position.y || card.position.x + cardW <= left || card.position.x >= right) continue
    if (!best || h.position.y > best.position.y) best = h
  }
  return best
}

/** The file every box has: standing instructions agents read first. */
export const AGENTS_MD = 'AGENTS.md'

/**
 * A box: one project, like a desktop. It *is* a folder: AGENTS.md at the folder's top, and every
 * other card a file in its pelota/ subfolder (post-its in notes/, sketches, links, MCP servers,
 * conversations). Agents read it and keep its post-its current, so the box itself is the handoff.
 */
export type PrimerData = {
  title: string
  /** Absolute path of the project folder. Claude Code in it (or a subfolder) loads this box. */
  folder: string
  /** The folder isn't there anymore (moved or deleted): nothing is written until one is chosen. */
  missing?: boolean
  /** Its layout file (pelota/.board.json or board.canvas) can't be read, e.g. a git conflict: the layout isn't written until it can. */
  conflict?: boolean
  /** Its layout was saved by a newer Pelota, in a format this one can't write: the layout isn't written until Pelota is updated. */
  newer?: boolean
  /** How many archived cards it keeps off the board, in pelota/archive/. */
  archived?: number
  /** The sample board ("Try a sample board"): it says what to try, until an agent is opened on it or that's closed. */
  sample?: boolean
  /** Agents opened on this board (shown in its header with those that signed cards). */
  agents?: string[]
  /** The folder is Pelota's own (~/Pelota/<title>), not a project's: the board asks for one. */
  workspace?: boolean
}

type Base = { id: string; position: { x: number; y: number }; parentId?: string; width?: number; height?: number }
export type StoredNode =
  | (Base & { type: 'idea'; data: IdeaData })
  | (Base & { type: 'source'; data: SourceData })
  | (Base & { type: 'primer'; data: PrimerData })
  | (Base & { type: 'file'; data: FileData })
  | (Base & { type: 'drawing'; data: DrawingData })
  | (Base & { type: 'heading'; data: HeadingData })

// Git attribution for card footers and the Changes list.
export type GitCredit = { name: string; commit: string; date: string; edited: string }
export function creditRevision(node: StoredNode) {
  if (node.type === 'idea' || node.type === 'drawing') return node.data.edited
  if (node.type === 'file' && !node.data.guide) return node.data.at
}

export type Board = { id: string; name: string; archived?: boolean; nodes: StoredNode[] }

/** Everything Pelota stores, in one file (~/.pelota/pelota.json). */
export type PrimerState = { version: number; boards: Board[] }

/** Only these fields of a node are stored and synced (not React Flow's UI state). */
export const storedFields = (n: StoredNode): StoredNode =>
  ({
    id: n.id,
    type: n.type,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    ...(n.parentId ? { parentId: n.parentId } : {}),
    ...(n.width !== undefined ? { width: Math.round(n.width) } : {}),
    ...(n.height !== undefined ? { height: Math.round(n.height) } : {}),
    // A token still being typed, or a pasted secret, stays in the form: only a $NAME is saved
    data: n.type === 'source' && n.data.kind === 'mcp' && n.data.token !== undefined && !isTokenRef(n.data.token) ? (({ token: _secret, ...rest }) => rest)(n.data) : n.data,
  }) as StoredNode


/** A numbered name for a new canvas, so it's clear there can be more: Canvas — 1, Canvas — 2, … */
export function nextBoardName(boards: { name: string }[]): string {
  const used = boards.map((b) => Number(/^Canvas (?:#|— )(\d+)$/.exec(b.name.trim())?.[1] ?? 0))
  return `Canvas — ${Math.max(boards.length, ...used) + 1}`
}

// ---------- Reading a box (what agents get) ----------

const boxesOf = (b: Board) => b.nodes.filter((n): n is Extract<StoredNode, { type: 'primer' }> => n.type === 'primer')

export type BoxRef = { board: Board; box: Extract<StoredNode, { type: 'primer' }> }

export function allBoxes(state: PrimerState): BoxRef[] {
  return state.boards.flatMap((board) => boxesOf(board).map((box) => ({ board, box })))
}

export const childrenOf = (board: Board, boxId: string) => board.nodes.filter((n) => n.parentId === boxId)

export function boxSources(board: Board, boxId: string): Source[] {
  return childrenOf(board, boxId)
    .filter((n): n is Extract<StoredNode, { type: 'source' }> => n.type === 'source' && !!n.data.url)
    .map((n) => ({ ...n.data, id: n.id }) as Source)
}

/** How boxToMarkdown reaches file contents (on disk, on the server). */
export type FileAccess = {
  /** A text file's contents, or null if it can't be read. */
  text: (node: Extract<StoredNode, { type: 'file' }>) => string | null
  /** Absolute path of a file (or a drawing's SVG), so agents can open it with their own tools. */
  path: (node: Extract<StoredNode, { type: 'file' | 'drawing' }>) => string
}

// The first conversation can be saved before the person accepts the invitation.
const overviewGuide = [
  'Only after the person accepts a project overview or asks you to fill this board, read the README, project instructions and relevant source or tests.',
  'Write up to five short, standalone post-its in plain language, one point each. Fewer are fine.',
  'Start with who uses the project and what they can do. Trace one real workflow to a useful starting point in the code. For a UI, connect a visible interaction to its component or design tokens. For a library or service, follow a call to its implementation.',
  'Include a verified way to preview or test that workflow if available. Prefer concrete file paths or commands over a list of technologies.',
  'Include decisions only when documented and unfinished work only when explicitly planned. A missing feature is not a plan. Skip unsupported points, guesses and secrets.',
  'Recheck get_board before writing. Preserve existing notes and corrections, skip duplicates and leave project files alone.',
].join(' ')

const INLINE_TEXT = 2000
const byLine = (d: { by?: string; at?: string; edited?: string; pinned?: boolean }) =>
  `${d.pinned ? ', pinned' : ''}${d.by ? `, by ${d.by}${d.at ? ` ${d.at.slice(0, 10)}` : ''}` : ''}${isStale(d) ? `, unchanged ${daysUnchanged(d)} days` : ''}`

/** A box as Markdown: what an agent reads to pick up the project. Items carry ids so agents can edit them. */
/** How much to write out: AGENTS.md as text, a path, or "already loaded"; the longest text file shown whole (0: paths). */
export type MarkdownOptions = { guide?: 'inline' | 'path' | 'loaded'; inlineText?: number; conversations?: number }

export function boxToMarkdown({ board, box }: BoxRef, files: FileAccess, opts: MarkdownOptions = {}): string {
  const { guide = 'inline', inlineText = INLINE_TEXT, conversations = 8 } = opts
  const { title, folder } = box.data
  const kids = childrenOf(board, box.id).sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const notes = kids.filter((n): n is Extract<StoredNode, { type: 'idea' }> => n.type === 'idea' && !!n.data.text.trim())
  const all = kids.filter((n): n is Extract<StoredNode, { type: 'file' }> => n.type === 'file')
  const agentsMd = all.find((n) => n.data.guide)
  const texts = all.filter((n) => n.data.kind === 'text' && n !== agentsMd)
  const images = all.filter((n) => n.data.kind === 'image')
  const others = all.filter((n) => n.data.kind === 'other')
  const talks = all.filter((n) => n.data.kind === 'conversation').sort((a, b) => (b.data.at ?? '').localeCompare(a.data.at ?? ''))
  const sketches = kids.filter((n): n is Extract<StoredNode, { type: 'drawing' }> => n.type === 'drawing')
  const sources = boxSources(board, box.id)
  const headings = kids
    .filter((n): n is Extract<StoredNode, { type: 'heading' }> => n.type === 'heading' && !!n.data.text.trim())
    .sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y)
  const noteIds = new Set(notes.map(n => n.id))
  const noteLine = (n: Extract<StoredNode, { type: 'idea' }>) => `- ${n.data.text.trim().replace(/\n+/g, ' ')} [id ${n.id}${byLine(n.data)}${branchParents(n.data.branchFrom).filter(id => noteIds.has(id)).map(id => ` · branch of ${id}`).join('')}]`
  // Post-its under no heading first, then each heading's, left to right
  const under = new Map(notes.map((n) => [n.id, headingOf(headings, n, n.width ?? 160)]))
  // Pinned ones first: the person marked them as what matters most
  const pinFirst = (ns: typeof notes) => [...ns].sort((a, b) => Number(!!b.data.pinned) - Number(!!a.data.pinned))
  const loose = pinFirst(notes.filter((n) => !under.get(n.id)))
  const sections = headings.map((h) => ({ h, notes: pinFirst(notes.filter((n) => under.get(n.id) === h)) }))

  const out = [`# ${title || 'Untitled'} (Pelota board)`, `Canvas: ${board.name || 'Untitled canvas'} · id: ${box.id}`]
  const rules = agentsMd ? files.text(agentsMd)?.trim() : ''
  const body = rules?.replace(/^#\s*(AGENTS|CLAUDE)\.md\s*\n+/i, '').trim()
  if (body && guide === 'inline') out.push(`## ${agentsMd!.data.name} (follow these instructions)\n\n${body.replace(/^#/gm, '###')}`)
  else if (body && guide === 'path') out.push(`## ${agentsMd!.data.name} (follow these instructions)\n\nRead it first: ${files.path(agentsMd!)} (${rules!.length} characters).`)
  else if (body) out.push(`## ${agentsMd!.data.name}\n\nAlready in your context (loaded from the folder); follow it.`)
  out.push(
    `## Post-its\n\n${
      !notes.length && !headings.length
        ? box.data.workspace || box.data.sample || box.data.archived || kids.some((n) => n.type !== 'file' || (!n.data.guide && n.data.kind !== 'conversation'))
          ? '(none yet)'
          : `(none yet)\n\n${overviewGuide}`
        : [
            ...(headings.length ? ['The board has headings; each holds the post-its below it in its column.'] : []),
            ...(loose.length ? [loose.map(noteLine).join('\n')] : []),
            ...sections.map(({ h, notes: ns }) => `### ${h.data.text.trim()} [heading id ${h.id}]\n\n${ns.length ? ns.map(noteLine).join('\n') : '(none)'}`),
          ].join('\n\n')
    }${tidyReason(notes.map((n) => n.data)) ? `\n\nThis board needs tidying (${tidyReason(notes.map((n) => n.data))}). When you next update it, call tidy_board and clean it up.` : ''}${notes.some((n) => n.data.pinned) ? '\n\nThe person pinned the post-its marked "pinned": they matter most. Follow them, keep their meaning if you update one, and never archive or remove them.' : ''}${box.data.archived ? `\n\n${box.data.archived} archived ${box.data.archived === 1 ? 'card is' : 'cards are'} kept off the board in pelota/archive/ (post-its, and files the person archived; search finds them, and you can read them there). Archive post-its that are finished or no longer needed in view with archive_note.` : ''}`,
  )
  if (texts.length) {
    out.push(
      `## Files\n\n${texts
        .map((n) => {
          const body = files.text(n) ?? ''
          const head = `### ${n.data.name} [id ${n.id}${byLine(n.data)}]\nPath: ${files.path(n)}`
          if (body.length <= inlineText) return `${head}\n\n${body.trim().replace(/^#/gm, '####') || '(empty)'}`
          const more = `${head}\n(${body.length} characters: read it with read_file or from the path)`
          return inlineText ? `${more}\n\n${body.slice(0, 400).trim()}…` : more
        })
        .join('\n\n')}`,
    )
  }
  if (images.length) {
    out.push(`## Images (open them to see them)\n\n${images.map((n) => `- ${n.data.name}: ${files.path(n)} [id ${n.id}]`).join('\n')}`)
  }
  if (others.length) out.push(`## Other files\n\n${others.map((n) => `- ${n.data.name}: ${files.path(n)} [id ${n.id}]`).join('\n')}`)
  if (sketches.length) {
    out.push(`## Sketches (drawn by the person, SVG)\n\n${sketches.map((n) => `- ${files.path(n)} [id ${n.id}]`).join('\n')}`)
  }
  const mcps = sources.filter((s) => s.kind === 'mcp')
  const links = sources.filter((s) => s.kind === 'link')
  if (mcps.length) {
    out.push(
      `## MCP servers for this project\n\nWhen Pelota opens an agent on this board, these are connected. Use them for this project's work (for GitHub: its issues, PRs and code), and put what matters on post-its (e.g. the PR you opened).\n\n${mcps
        .map((s) => `- ${s.name}: ${s.url}${s.token ? ` (token from ${s.token})` : ''}`)
        .join('\n')}`,
    )
  }
  if (links.length) out.push(`## Links\n\n${links.map((s) => `- ${s.url}`).join('\n')}`)
  if (talks.length) {
    out.push(
      `## Past conversations (newest first; read one when you need its detail)\n\n${talks
        .slice(0, conversations)
        .map((n) => `- ${n.data.name}: ${files.path(n)}${n.data.preview ? `\n  Started with: ${n.data.preview.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.slice(0, 140) ?? ''}` : ''}`)
        .join('\n')}`,
    )
  }
  if (folder) {
    out.push(
      `## Folder\n\n${folder}${box.data.missing ? ' (missing: ask the person to choose the folder again)' : ''}${box.data.conflict ? '\n\nThe board\'s layout file (pelota/.board.json or pelota/board.canvas) can\'t be read, usually a git merge conflict. Tell the person; headings and card places come back once it\'s fixed.' : ''}${box.data.newer ? '\n\nThis board was saved by a newer Pelota than this session runs, so where its cards sit, its title and its headings can\'t be saved from here. Post-its and files still are. Tell the person to update Pelota (npx pelota@latest) and start a new session.' : ''}\n\nEvery card on this board is a file: AGENTS.md at the top of the folder, everything else in ${folder}/pelota (post-its in notes/, sketches/, links/, mcp/, conversations/). Read them with your own tools; prefer the Pelota tools to add or change post-its, so they're signed.`,
    )
  }
  return out.join('\n\n') + '\n'
}
