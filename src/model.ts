// The data model, shared by the web app, the local API and the MCP server.
// Keep this file free of DOM, React and Node imports.

/** A web link or a remote MCP server an agent can use. `token` may be `$NAME` (read from the environment). */
export type Source =
  | { id: string; kind: 'link'; url: string }
  | { id: string; kind: 'mcp'; name: string; url: string; token?: string }

/** A source before it has an id. */
export type NewSource = Source extends infer S ? (S extends Source ? Omit<S, 'id'> : never) : never

/** A post-it. `by` is set when an agent wrote or last edited it (absent: the person). */
export type IdeaData = { text: string; by?: string; at?: string }

/** A source card. `url` is empty while the card is still being filled in. */
export type SourceData = NewSource

/**
 * A file on the canvas: a text file (AGENTS.md is one), an image, or a saved conversation.
 * The bytes live on disk at ~/.primer/files/<node id>/<name>; the node keeps a preview.
 */
export type FileData = {
  name: string
  kind: 'text' | 'image' | 'conversation'
  /** First few hundred characters, for the canvas (text and conversations). */
  preview?: string
  size?: number
  /** Who wrote it (absent: the person), and when it last changed. */
  by?: string
  at?: string
  /** For conversations: the agent session it came from (a resumed session updates the same file). */
  session?: string
}

/** A pencil sketch: SVG path strings in the node's own coordinates. */
export type DrawingData = { paths: string[] }

/** The file every box has: standing instructions agents read first. */
export const AGENTS_MD = 'AGENTS.md'

/**
 * A box: one project, like a desktop. Holds post-its, files (AGENTS.md first), images,
 * sketches, sources and saved conversations (child nodes), and the folders it's linked to.
 * Agents read it and keep its post-its current, so the box itself is the handoff.
 */
export type PrimerData = {
  title: string
  /** Absolute paths. Claude Code in one of these folders loads this box automatically. */
  folders: string[]
}

type Base = { id: string; position: { x: number; y: number }; parentId?: string; width?: number; height?: number }
export type StoredNode =
  | (Base & { type: 'idea'; data: IdeaData })
  | (Base & { type: 'source'; data: SourceData })
  | (Base & { type: 'primer'; data: PrimerData })
  | (Base & { type: 'file'; data: FileData })
  | (Base & { type: 'drawing'; data: DrawingData })

export type Board = { id: string; name: string; nodes: StoredNode[] }

/** Everything Primer stores, in one file (~/.primer/primer.json). */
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
    data: n.data,
  }) as StoredNode

export const SOURCE_PRESETS = [{ name: 'GitHub', url: 'https://api.githubcopilot.com/mcp/', token: '$GITHUB_TOKEN' }] as const

/** A numbered name for a new canvas, so it's clear there can be more: Canvas #1, Canvas #2, … */
export function nextBoardName(boards: { name: string }[]): string {
  const used = boards.map((b) => Number(/^Canvas #(\d+)$/.exec(b.name.trim())?.[1] ?? 0))
  return `Canvas #${Math.max(boards.length, ...used) + 1}`
}

/** The first board on a fresh install. Its box gets a blank AGENTS.md like every box. */
export function seedState(): PrimerState {
  return {
    version: 1,
    boards: [
      {
        id: 'board-1',
        name: 'Canvas #1',
        nodes: [
          { id: 'primer-app', type: 'primer', position: { x: 0, y: 0 }, width: 760, height: 280, data: { title: 'Primer', folders: [] } },
          { id: 'i1', type: 'idea', parentId: 'primer-app', position: { x: 240, y: 64 }, data: { text: 'Context is scattered across tools and chats' } },
          { id: 'i2', type: 'idea', parentId: 'primer-app', position: { x: 416, y: 64 }, data: { text: 'Switch between Claude Code and Codex without starting over' } },
          { id: 's1', type: 'source', parentId: 'primer-app', position: { x: 24, y: 200 }, data: { kind: 'link', url: 'https://modelcontextprotocol.io/introduction' } },
        ],
      },
    ],
  }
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

const INLINE_TEXT = 2000
const byLine = (d: { by?: string; at?: string }) => (d.by ? `, by ${d.by}${d.at ? ` ${d.at.slice(0, 10)}` : ''}` : '')

/** A box as Markdown: what an agent reads to pick up the project. Items carry ids so agents can edit them. */
export function boxToMarkdown({ board, box }: BoxRef, files: FileAccess): string {
  const { title, folders } = box.data
  const kids = childrenOf(board, box.id).sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const notes = kids.filter((n): n is Extract<StoredNode, { type: 'idea' }> => n.type === 'idea' && !!n.data.text.trim())
  const all = kids.filter((n): n is Extract<StoredNode, { type: 'file' }> => n.type === 'file')
  const agentsMd = all.find((n) => n.data.name === AGENTS_MD && n.data.kind === 'text')
  const texts = all.filter((n) => n.data.kind === 'text' && n !== agentsMd)
  const images = all.filter((n) => n.data.kind === 'image')
  const talks = all.filter((n) => n.data.kind === 'conversation').sort((a, b) => (b.data.at ?? '').localeCompare(a.data.at ?? ''))
  const sketches = kids.filter((n): n is Extract<StoredNode, { type: 'drawing' }> => n.type === 'drawing')
  const sources = boxSources(board, box.id)

  const out = [`# ${title || 'Untitled'} (Primer board)`, `Canvas: ${board.name || 'Untitled canvas'} · id: ${box.id}`]
  const rules = agentsMd ? files.text(agentsMd)?.trim() : ''
  const body = rules?.replace(/^#\s*AGENTS\.md\s*\n+/i, '').trim()
  if (body) out.push(`## AGENTS.md (follow these instructions)\n\n${body.replace(/^#/gm, '###')}`)
  out.push(
    `## Post-its\n\n${
      notes.length
        ? notes.map((n) => `- ${n.data.text.trim().replace(/\n+/g, ' ')} [id ${n.id}${byLine(n.data)}]`).join('\n')
        : '(none yet)'
    }`,
  )
  if (texts.length) {
    out.push(
      `## Files\n\n${texts
        .map((n) => {
          const body = files.text(n) ?? ''
          const head = `### ${n.data.name} [id ${n.id}${byLine(n.data)}]\nPath: ${files.path(n)}`
          return body.length <= INLINE_TEXT ? `${head}\n\n${body.trim().replace(/^#/gm, '####') || '(empty)'}` : `${head}\n(${body.length} characters: read it with read_file or from the path)\n\n${body.slice(0, 400).trim()}…`
        })
        .join('\n\n')}`,
    )
  }
  if (images.length) {
    out.push(`## Images (open them to see them)\n\n${images.map((n) => `- ${n.data.name}: ${files.path(n)} [id ${n.id}]`).join('\n')}`)
  }
  if (sketches.length) {
    out.push(`## Sketches (drawn by the person, SVG)\n\n${sketches.map((n) => `- ${files.path(n)} [id ${n.id}]`).join('\n')}`)
  }
  const mcps = sources.filter((s) => s.kind === 'mcp')
  const links = sources.filter((s) => s.kind === 'link')
  if (mcps.length) {
    out.push(
      `## MCP servers for this project\n\nWhen Primer opens an agent on this board, these are connected. Use them for this project's work (for GitHub: its issues, PRs and code), and put what matters on post-its (e.g. the PR you opened).\n\n${mcps
        .map((s) => `- ${s.name}: ${s.url}${s.token ? ` (token from ${s.token})` : ''}`)
        .join('\n')}`,
    )
  }
  if (links.length) out.push(`## Links\n\n${links.map((s) => `- ${s.url}`).join('\n')}`)
  if (talks.length) {
    out.push(
      `## Past conversations (newest first; read one when you need its detail)\n\n${talks
        .slice(0, 8)
        .map((n) => `- ${n.data.name}: ${files.path(n)}${n.data.preview ? `\n  Started with: ${n.data.preview.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.slice(0, 140) ?? ''}` : ''}`)
        .join('\n')}`,
    )
  }
  if (folders.length) out.push(`## Linked folders\n\n${folders.map((f) => `- ${f}`).join('\n')}`)
  return out.join('\n\n') + '\n'
}
