// Operations on Primer's state, used by the MCP server (agents) and the local API (the app).
// Each takes the state, changes it in place, and returns a result. Run them inside db.mutate().
import { randomUUID } from 'node:crypto'
import { resolve, sep } from 'node:path'
import {
  allBoxes,
  childrenOf,
  type Board,
  type BoxRef,
  type NewSource,
  type PrimerState,
  type StoredNode,
} from '../src/model.ts'

const PAD = 24
const HEADER = 64

export class PrimerError extends Error {}

/** Find a box by id, or by title (exact, then partial; case-insensitive). */
export function findBox(state: PrimerState, ref: string): BoxRef {
  const boxes = allBoxes(state)
  const byId = boxes.find((b) => b.box.id === ref)
  if (byId) return byId
  const q = ref.trim().toLowerCase()
  const exact = boxes.filter((b) => b.box.data.title.trim().toLowerCase() === q)
  if (exact.length === 1) return exact[0]!
  const partial = exact.length ? exact : boxes.filter((b) => b.box.data.title.toLowerCase().includes(q))
  if (partial.length === 1) return partial[0]!
  const list = (partial.length ? partial : boxes)
    .map((b) => `"${b.box.data.title || 'Untitled'}" (id ${b.box.id}, canvas "${b.board.name}")`)
    .join(', ')
  throw new PrimerError(
    partial.length ? `More than one board matches "${ref}": ${list}. Use the id.` : `No board matches "${ref}". Boards: ${list || 'none'}.`,
  )
}

/** The box linked to a folder (or its nearest linked parent folder). */
export function boxForFolder(state: PrimerState, dir: string): BoxRef | null {
  const path = resolve(dir)
  let best: { ref: BoxRef; len: number } | null = null
  for (const ref of allBoxes(state)) {
    for (const f of ref.box.data.folders) {
      const folder = resolve(f)
      if ((path === folder || path.startsWith(folder + sep)) && (!best || folder.length > best.len)) {
        best = { ref, len: folder.length }
      }
    }
  }
  return best?.ref ?? null
}

// ---------- Placing new cards inside a box ----------

/** Post-its are squares, like FigJam's. Keep in step with NOTE_SIZE in src/store.ts. */
export const NOTE = 160
const estimateSize = (n: StoredNode) => {
  if (n.type === 'source') return { w: 200, h: 58 }
  if (n.type === 'idea') return { w: NOTE, h: NOTE }
  if (n.type === 'file' || n.type === 'drawing') return { w: n.width ?? 200, h: n.height ?? 132 }
  return { w: n.width ?? 420, h: n.height ?? 260 }
}

/** First free slot in the box's grid; grows the box if it's full. */
export function place(board: Board, boxId: string, node: StoredNode): StoredNode {
  const box = board.nodes.find((n) => n.id === boxId)!
  const size = estimateSize(node)
  const cell = NOTE + 16
  const cols = Math.max(1, Math.floor(((box.width ?? 420) - PAD) / cell))
  const taken = childrenOf(board, boxId).map((c) => ({ ...c.position, ...estimateSize(c) }))
  const free = (x: number, y: number) =>
    !taken.some((t) => x < t.x + t.w + 12 && t.x < x + size.w + 12 && y < t.y + t.h + 12 && t.y < y + size.h + 12)
  let position = { x: PAD, y: HEADER }
  search: for (let row = 0; row < 200; row++) {
    for (let col = 0; col < cols; col++) {
      const p = { x: PAD + col * cell, y: HEADER + row * 44 }
      if (free(p.x, p.y)) {
        position = p
        break search
      }
    }
  }
  box.width = Math.max(box.width ?? 420, position.x + size.w + PAD)
  box.height = Math.max(box.height ?? 260, position.y + size.h + PAD)
  return { ...node, parentId: boxId, position }
}

// ---------- Operations ----------

const stamp = (by: string) => ({ by: by.trim() || 'Agent', at: new Date().toISOString() })

/** Find a post-it by id (agents get ids from get_box). */
function findNote(state: PrimerState, id: string) {
  for (const board of state.boards) {
    const node = board.nodes.find((n) => n.id === id)
    if (node?.type === 'idea') return { board, node }
  }
  throw new PrimerError(`No post-it with id "${id}". Call get_board to see the board's post-its and their ids.`)
}

export function addNote(state: PrimerState, boxRef: string, text: string, by: string) {
  const ref = findBox(state, boxRef)
  const node = place(ref.board, ref.box.id, { id: randomUUID(), type: 'idea', position: { x: 0, y: 0 }, data: { text: text.trim(), ...stamp(by) } })
  ref.board.nodes.push(node)
  return { ref, id: node.id }
}

export function updateNote(state: PrimerState, id: string, text: string, by: string) {
  const { node } = findNote(state, id)
  node.data = { text: text.trim(), ...stamp(by) }
}

export function removeNote(state: PrimerState, id: string) {
  const { board, node } = findNote(state, id)
  board.nodes = board.nodes.filter((n) => n !== node)
}

/** Files from before post-its replaced the handoff log: turn recent entries into signed post-its. */
export function migrateLogs(state: PrimerState): boolean {
  let changed = false
  for (const board of state.boards) {
    for (const box of board.nodes) {
      const data = box.data as { log?: { id: string; at: string; by: string; text: string }[] }
      if (box.type !== 'primer' || !data.log) continue
      for (const h of data.log.slice(-4)) {
        board.nodes.push(place(board, box.id, { id: h.id, type: 'idea', position: { x: 0, y: 0 }, data: { text: h.text.slice(0, 280), by: h.by, at: h.at } }))
      }
      delete data.log
      changed = true
    }
  }
  return changed
}

export function addSource(state: PrimerState, boxRef: string, source: NewSource) {
  const ref = findBox(state, boxRef)
  const node = place(ref.board, ref.box.id, { id: randomUUID(), type: 'source', position: { x: 0, y: 0 }, data: source })
  ref.board.nodes.push(node)
  return { ref, id: node.id }
}

/** Link a folder to a box. A folder belongs to one box, so it's unlinked from any other. */
export function linkFolder(state: PrimerState, boxRef: string, folder: string) {
  const ref = findBox(state, boxRef)
  const path = resolve(folder)
  for (const other of allBoxes(state)) other.box.data.folders = other.box.data.folders.filter((f) => resolve(f) !== path)
  ref.box.data.folders = [...ref.box.data.folders, path]
  return { ref, path }
}

export function unlinkFolder(state: PrimerState, boxRef: string, folder: string) {
  const ref = findBox(state, boxRef)
  const path = resolve(folder)
  ref.box.data.folders = ref.box.data.folders.filter((f) => resolve(f) !== path)
  return { ref }
}

/** Find a board by id or name (case-insensitive); defaults to the first. */
function findBoard(state: PrimerState, board?: string): Board {
  if (!board) return state.boards[0]!
  const q = board.trim().toLowerCase()
  const found = state.boards.find((b) => b.id === board || b.name.trim().toLowerCase() === q)
  if (!found) throw new PrimerError(`No canvas "${board}". Canvases: ${state.boards.map((b) => `"${b.name}"`).join(', ')}.`)
  return found
}

export function createBox(state: PrimerState, opts: { title: string; board?: string; folder?: string }) {
  const board = findBoard(state, opts.board)
  // To the right of everything on the board.
  const right = board.nodes.filter((n) => !n.parentId).reduce((m, n) => Math.max(m, n.position.x + (n.width ?? 200)), -80)
  const box: StoredNode = {
    id: randomUUID(),
    type: 'primer',
    position: { x: right + 80, y: 0 },
    width: 420,
    height: 260,
    data: { title: opts.title.trim(), folders: [] },
  }
  board.nodes.unshift(box)
  if (opts.folder) linkFolder(state, box.id, opts.folder)
  return { ref: { board, box: box as BoxRef['box'] } }
}

export function search(state: PrimerState, query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits: { box: string; boxId: string; board: string; where: string; text: string }[] = []
  const hit = (ref: BoxRef, where: string, text: string) =>
    hits.push({ box: ref.box.data.title || 'Untitled', boxId: ref.box.id, board: ref.board.name, where, text })
  for (const ref of allBoxes(state)) {
    const { title } = ref.box.data
    if (title.toLowerCase().includes(q)) hit(ref, 'title', title)
    for (const n of childrenOf(ref.board, ref.box.id)) {
      const text =
        n.type === 'idea'
          ? n.data.text
          : n.type === 'source'
            ? `${'name' in n.data ? n.data.name + ' ' : ''}${n.data.url}`
            : n.type === 'file'
              ? `${n.data.name}\n${n.data.preview ?? ''}`
              : ''
      if (!text.toLowerCase().includes(q)) continue
      if (n.type === 'file') {
        const line = text.split('\n').find((l) => l.toLowerCase().includes(q)) ?? n.data.name
        hit(ref, `${n.data.kind === 'conversation' ? 'conversation' : 'file'} "${n.data.name}" (id ${n.id})`, line.trim())
      } else hit(ref, n.type === 'idea' ? `post-it ${n.id}` : 'source', text)
    }
  }
  return hits.slice(0, 50)
}

// ---------- The web app's edits ----------

/** Apply the app's node changes to one board (node-level last-writer-wins, so agents' additions survive). */
export function applyPatch(state: PrimerState, boardId: string, upserts: StoredNode[], removes: string[]) {
  const board = state.boards.find((b) => b.id === boardId)
  if (!board) throw new PrimerError('That canvas no longer exists.')
  const gone = new Set(removes)
  // Linked folders and files change only through their own operations (agents write them while
  // the app may hold an older copy), so keep the stored ones; the app moves and resizes.
  const current = new Map(board.nodes.map((n) => [n.id, n]))
  const safe = upserts.map((n): StoredNode => {
    const old = current.get(n.id)
    if (n.type === 'primer' && old?.type === 'primer') return { ...n, data: { ...n.data, folders: old.data.folders } }
    if (n.type === 'file' && old?.type === 'file') return { ...n, data: old.data }
    return n
  })
  const byId = new Map(safe.map((n) => [n.id, n]))
  const nodes = board.nodes.filter((n) => !gone.has(n.id)).map((n) => byId.get(n.id) ?? n)
  for (const n of safe) if (!current.has(n.id)) nodes.push(n)
  // Children must come after their parent; drop children whose box was deleted.
  const ids = new Set(nodes.map((n) => n.id))
  const kept = nodes.filter((n) => !n.parentId || ids.has(n.parentId))
  board.nodes = [...kept.filter((n) => n.type === 'primer'), ...kept.filter((n) => n.type !== 'primer')]
}

export function boardOp(
  state: PrimerState,
  op: { op: 'create'; id: string; name: string } | { op: 'rename'; id: string; name: string } | { op: 'delete'; id: string },
) {
  if (op.op === 'create') {
    if (!state.boards.some((b) => b.id === op.id)) state.boards.push({ id: op.id, name: op.name, nodes: [] })
  } else if (op.op === 'rename') {
    const b = state.boards.find((x) => x.id === op.id)
    if (b) b.name = op.name
  } else if (state.boards.length > 1) {
    state.boards = state.boards.filter((b) => b.id !== op.id)
  }
}
