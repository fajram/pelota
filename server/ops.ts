// Operations on Pelota's state, used by the MCP server (agents) and the local API (the app).
// Each takes the state, changes it in place, and returns a result. Run them inside db.mutate().
import { planBranch } from '../src/branch.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { archivedCards, pathOfCard } from './folders.ts'
import { selectionOn } from './selection.ts'
import { below, estimateSize, NOTE, place } from './place.ts'
import { resolve, sep } from 'node:path'
import {
  allBoxes, branchParents,
  childrenOf,
  type Board,
  type BoxRef,
  type NewSource,
  type PrimerState,
  type StoredNode,
  headingHeight,
  headingOf,
  isTokenRef,
} from '../src/model.ts'

export { PrimerError } from './errors.ts'
import { PrimerError } from './errors.ts'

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

/** The box whose folder is `dir` (or its nearest parent that is one). */
export function boxForFolder(state: PrimerState, dir: string): BoxRef | null {
  const path = resolve(dir)
  let best: { ref: BoxRef; len: number } | null = null
  for (const ref of allBoxes(state)) {
    if (!ref.box.data.folder) continue
    const folder = resolve(ref.box.data.folder)
    if ((path === folder || path.startsWith(folder + sep)) && (!best || folder.length > best.len)) best = { ref, len: folder.length }
  }
  return best?.ref ?? null
}

export { NOTE, place } from './place.ts'

// ---------- Operations ----------

const stamp = (by: string) => ({ by: by.trim() || 'Agent', at: new Date().toISOString() })

/** Find a post-it by id (agents get ids from get_box). */
export function findNote(state: PrimerState, id: string) {
  for (const board of state.boards) {
    const node = board.nodes.find((n) => n.id === id)
    if (node?.type === 'idea') return { board, node }
  }
  throw new PrimerError(`No post-it with id "${id}". Call get_board to see the board's post-its and their ids.`)
}

/** A post-it by an agent: under `headingRef` (a heading's text or id) when given, otherwise beside the other post-its. */
export function addNote(state: PrimerState, boxRef: string, text: string, by: string, headingRef?: string, near?: string, branchFrom?: string) {
  const ref = findBox(state, boxRef)
  const heading = headingRef?.trim() ? findHeading(ref.board, ref.box.id, headingRef) : undefined
  const kids = childrenOf(ref.board, ref.box.id)
  const parent = kids.find(n => n.type === 'idea' && n.id === branchFrom)
  if (branchFrom && (!parent || headingRef || near)) throw new PrimerError('Use branchFrom with a post-it id on this board and omit heading and near.')
  // Retries and simultaneous agents can reach the same conclusion. Preserve the
  // original author's file, pin and placement. Separate sections may repeat a task.
  const same = childrenOf(ref.board, ref.box.id).find((n) =>
    n.type === 'idea' && (!parent || branchParents(n.data.branchFrom).includes(parent.id)) && n.data.text.trim() === text.trim() &&
    (!heading || headingOf(headingsIn(ref.board, ref.box.id), n, n.width ?? NOTE)?.id === heading.id))
  if (same) return { ref, id: same.id, heading: heading?.data.text, existed: true }
  if (parent) {
    const { position, moves } = planBranch(parent, kids.map(n => {
      const { w, h } = estimateSize(n)
      return { id: n.id, position: n.position, width: w, height: h,
        parents: n.type === 'idea' ? branchParents(n.data.branchFrom) : [],
        pinned: n.type === 'idea' && n.data.pinned }
    }))
    for (const n of kids) n.position = moves.get(n.id) ?? n.position
    const id = randomUUID()
    ref.board.nodes.push({ id, position, parentId: ref.box.id, type: 'idea', data: { text: text.trim(), branchFrom: parent.id, ...stamp(by) } })
    growTo(ref.box, position.x + NOTE, position.y + NOTE)
    return { ref, id }
  }
  const anchor = !heading && near && selectionOn(ref.box.id, 1)?.has(near) ? near : undefined
  const node = place(ref.board, ref.box.id, { id: randomUUID(), type: 'idea', position: { x: 0, y: 0 }, data: { text: text.trim(), ...stamp(by) } }, heading, anchor)
  ref.board.nodes.push(node)
  return { ref, id: node.id, heading: heading?.data.text }
}

export function updateNote(state: PrimerState, id: string, text: string, by: string, expected?: string) {
  const { node } = findNote(state, id)
  // A retry must not take credit for another agent's or the person's words.
  if (node.data.text.trim() === text.trim()) return
  if (expected !== undefined && node.data.text.trim() !== expected.trim()) {
    throw new PrimerError('This post-it changed. Read it again with get_board before updating it.')
  }
  // A pin is the person's: an agent's update keeps it
  node.data = { text: text.trim(), ...stamp(by), ...(node.data.branchFrom ? { branchFrom: node.data.branchFrom } : {}), ...(node.data.pinned ? { pinned: true } : {}) }
}

const GAP = 24
type Heading = Extract<StoredNode, { type: 'heading' }>
const headingsIn = (board: Board, boxId: string) => childrenOf(board, boxId).filter((n): n is Heading => n.type === 'heading')
/** A heading's width for its text (its column is at least a post-it wide). */
const headingWidth = (lines: string[]) => Math.max(NOTE, Math.round(lines.reduce((max, line) => Math.max(max, line.length), 0) * 10.5) + 8)
const growTo = (box: StoredNode, right: number, bottom: number) => {
  box.width = Math.max(box.width ?? 420, right + GAP)
  box.height = Math.max(box.height ?? 260, bottom + GAP)
}

/**
 * Add a heading to a board. The first goes below the cards, at the left; each one after goes to the
 * right of the last, past its cards, so headings make lanes (Todo | In progress | Done).
 */
export function addHeading(state: PrimerState, boxRef: string, text: string) {
  const ref = findBox(state, boxRef)
  const title = text.trim()
  if (!title) throw new PrimerError('A heading needs some text, like "Todo".')
  const kids = childrenOf(ref.board, ref.box.id)
  const heads = headingsIn(ref.board, ref.box.id)
  const same = heads.find((h) => h.data.text.trim().toLowerCase() === title.toLowerCase())
  if (same) return { ref, id: same.id, existed: true }
  let position: { x: number; y: number }
  if (heads.length) {
    const row = Math.max(...heads.map((h) => h.position.y))
    const right = Math.max(...kids.filter((n) => n.type === 'heading' ? n.position.y === row : n.position.y >= row).map((n) => n.position.x + Math.max(NOTE, estimateSize(n).w)))
    position = { x: right + GAP, y: row }
  } else {
    const bottom = kids.length ? Math.max(...kids.map((n) => n.position.y + estimateSize(n).h)) : 40
    position = { x: GAP, y: bottom + GAP }
  }
  const lines = title.split('\n')
  const height = headingHeight(title)
  const node: Heading = { id: randomUUID(), type: 'heading', parentId: ref.box.id, position, width: headingWidth(lines), height, data: { text: title } }
  ref.board.nodes.push(node)
  growTo(ref.box, position.x + Math.max(node.width!, NOTE), position.y + height + NOTE)
  return { ref, id: node.id, existed: false }
}

/** One of a board's headings, by id or text. */
function findHeading(board: Board, boxId: string, headingRef: string) {
  const heads = headingsIn(board, boxId)
  const want = headingRef.trim().toLowerCase()
  const heading = heads.find((h) => h.id === headingRef) ?? heads.find((h) => h.data.text.trim().toLowerCase() === want)
  if (!heading) {
    const names = heads.map((h) => `"${h.data.text}"`).join(', ')
    throw new PrimerError(names ? `No heading "${headingRef}" on this board. Its headings: ${names}.` : 'This board has no headings yet. Add one with add_heading (only if the person wants sections).')
  }
  return heading
}

/** Move a post-it under a heading (by id or text), at the bottom of that heading's cards. */
export function moveNote(state: PrimerState, id: string, headingRef: string) {
  const { board, node } = findNote(state, id)
  const box = board.nodes.find((n) => n.id === node.parentId)!
  const heading = findHeading(board, box.id, headingRef)
  node.position = below(board, box.id, heading, node)
  growTo(box, node.position.x + NOTE, node.position.y + NOTE)
  return { heading: heading.data.text, box }
}

/** Rename a board. A board in ~/Pelota has its folder renamed to match when nothing runs in it (persist). */
export function renameBox(state: PrimerState, boxRef: string, title: string) {
  const ref = findBox(state, boxRef)
  const was = ref.box.data.title
  const name = title.trim()
  if (!name) throw new PrimerError('A board needs a name.')
  ref.box.data.title = name
  return { id: ref.box.id, was }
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

/** Find a board by id or name (case-insensitive); defaults to the first. */
export function findBoard(state: PrimerState, board?: string): Board {
  if (!board) return state.boards.find(b => !b.archived)!
  const q = board.trim().toLowerCase()
  const found = state.boards.find((b) => b.id === board || b.name.trim().toLowerCase() === q)
  if (!found) throw new PrimerError(`No canvas "${board}". Canvases: ${state.boards.map((b) => `"${b.name}"`).join(', ')}.`)
  return found
}

/**
 * A new board on a canvas, for a folder (absolute path; empty: persist makes ~/Pelota/<title>).
 * A folder is one board's: making a second board for it is refused.
 */
export function createBox(state: PrimerState, opts: { title: string; board?: string; folder?: string }) {
  const board = findBoard(state, opts.board)
  const folder = opts.folder ? resolve(opts.folder) : ''
  const owner = folder && allBoxes(state).find((b) => b.box.data.folder === folder)
  if (owner) throw new PrimerError(`${folder} is already the folder of "${owner.box.data.title}" (id ${owner.box.id}).`)
  // To the right of everything on the board.
  const right = board.nodes.filter((n) => !n.parentId).reduce((m, n) => Math.max(m, n.position.x + (n.width ?? 200)), -80)
  const box: StoredNode = {
    id: randomUUID(),
    type: 'primer',
    position: { x: right + 80, y: 0 },
    width: 420,
    height: 260,
    data: { title: opts.title.trim(), folder },
  }
  board.nodes.unshift(box)
  return { ref: { board, box: box as BoxRef['box'] } }
}

/** Every word of the query, ignoring case. */
const matcher = (query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return (text: string) => {
    const t = text.toLowerCase()
    return words.length > 0 && words.every((w) => t.includes(w))
  }
}

const SEARCH_BYTES = 4 * 1024 * 1024
const PER_FILE = 3

/**
 * The paragraphs of a text file or conversation that hold every word, with their line numbers and,
 * in a conversation, who was speaking.
 */
function searchFile(path: string, matches: (t: string) => boolean): { line: number; who?: string; text: string }[] {
  let body: string
  try {
    if (statSync(path).size > SEARCH_BYTES) return []
    body = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  if (!matches(body)) return []
  const out: { line: number; who?: string; text: string }[] = []
  let line = 1
  let who: string | undefined
  for (const para of body.split(/\n\s*\n/)) {
    const speaker = /^\*\*([^*]{1,40}):\*\*/.exec(para)
    if (speaker) who = speaker[1]
    if (matches(para) && !para.startsWith('> ')) { // not a conversation's tool-call summary
      const text = para.replace(/^\*\*[^*]{1,40}:\*\*\s*/, '').replace(/\s+/g, ' ').trim()
      out.push({ line, who, text })
      if (out.length === PER_FILE) break
    }
    line += para.split('\n').length + 1
  }
  return out
}

export type Hit = { box: string; boxId: string; board: string; where: string; text: string }

/**
 * Search every board: titles, post-its, sources, and the whole of each text file and saved
 * conversation (with the line and speaker of each match). Every word of the query must appear.
 */
export function search(state: PrimerState, query: string): Hit[] {
  const matches = matcher(query)
  const hits: Hit[] = []
  const hit = (ref: BoxRef, where: string, text: string) =>
    hits.push({ box: ref.box.data.title || 'Untitled', boxId: ref.box.id, board: ref.board.name, where, text })
  for (const ref of allBoxes(state)) {
    const { title } = ref.box.data
    if (matches(title)) hit(ref, 'title', title)
    // What's archived off the board: post-its, and the text of documents and conversations
    if (ref.box.data.archived) {
      for (const d of archivedCards(ref.box.data.folder)) {
        const path = `${ref.box.data.folder}/pelota/archive/${d.file}`
        if (d.kind === 'note') {
          if (matches(d.text ?? '')) hit(ref, `archived post-it, ${path}`, d.text ?? '')
          continue
        }
        const found = d.kind === 'text' || d.kind === 'conversation' ? searchFile(path, matches) : []
        for (const f of found) hit(ref, `archived ${d.kind === 'conversation' ? 'conversation' : 'file'} "${d.name}", ${path}:${f.line}${f.who ? `, ${f.who}` : ''}`, f.text)
        if (!found.length && matches(d.name)) hit(ref, `archived card, ${path}`, d.name)
      }
    }
    for (const n of childrenOf(ref.board, ref.box.id)) {
      if (n.type === 'idea' && matches(n.data.text)) hit(ref, `post-it ${n.id}`, n.data.text)
      else if (n.type === 'source') {
        const text = `${'name' in n.data ? n.data.name + ' ' : ''}${n.data.url}`
        if (matches(text)) hit(ref, 'source', text)
      } else if (n.type === 'file') {
        const label = `${n.data.kind === 'conversation' ? 'conversation' : 'file'} "${n.data.name}" (id ${n.id})`
        const path = n.data.kind === 'text' || n.data.kind === 'conversation' ? pathOfCard(state, n.id) : null
        const found = path ? searchFile(path, matches) : []
        for (const f of found) hit(ref, `${label}, ${path}:${f.line}${f.who ? `, ${f.who}` : ''}`, f.text)
        if (!found.length && matches(n.data.name)) hit(ref, label, n.data.name)
      }
    }
  }
  return hits.slice(0, 50)
}

// ---------- The web app's edits ----------

/** Apply the app's node changes to one board (node-level last-writer-wins, so agents' additions survive). */
export function applyPatch(state: PrimerState, boardId: string, upserts: StoredNode[], removes: string[], bases: Record<string, string> = {}, branchEdits: string[] = []) {
  const changedLinks = new Set(branchEdits)
  let diverged = false
  const board = state.boards.find((b) => b.id === boardId)
  if (!board) throw new PrimerError('That canvas no longer exists.')
  const gone = new Set(removes)
  // Folders and files change only through their own operations (agents write them while the
  // app may hold an older copy), so keep the stored ones; the app moves and resizes. Every card
  // belongs to a board: loose ones aren't stored.
  const current = new Map(board.nodes.map((n) => [n.id, n]))
  const safe = upserts
    .filter((n) => n.type === 'primer' || n.parentId)
    .map((n): StoredNode => {
      const old = current.get(n.id)
      if (n.type === 'primer') {
        const { folder, missing, conflict, newer, sample, archived, workspace, agents } = old?.type === 'primer' ? old.data : { folder: '', missing: undefined, conflict: undefined, newer: undefined, sample: undefined, archived: undefined, workspace: undefined, agents: undefined }
        return { ...n, data: { title: n.data.title, folder, ...(missing ? { missing } : {}), ...(conflict ? { conflict } : {}), ...(newer ? { newer } : {}), ...(sample ? { sample } : {}), ...(archived ? { archived } : {}), ...(workspace ? { workspace } : {}), ...(agents ? { agents } : {}) } }
      }
      // A text edit or drag must not revert an Obsidian edge change made
      // while this window was editing the note.
      if (n.type === 'idea' && old?.type === 'idea' && !changedLinks.has(n.id) &&
          JSON.stringify(n.data.branchFrom) !== JSON.stringify(old.data.branchFrom)) {
        diverged = true
        const { branchFrom: _stale, ...data } = n.data
        n = { ...n, data: old.data.branchFrom ? { ...data, branchFrom: old.data.branchFrom } : data }
      }
      if (n.type === 'idea' && old?.type === 'idea' && Object.hasOwn(bases, n.id)) {
        const base = bases[n.id]!.trim()
        if (old.data.text.trim() !== base && old.data.text.trim() !== n.data.text.trim()) {
          diverged = true
          // A drag or pin is not a text edit. Keep the newer wording and signature.
          if (n.data.text.trim() === base) return { ...n, data: { ...old.data, pinned: n.data.pinned } }
          // Both edited. Keep the person's draft under the cursor and preserve
          // the other version as a separate post-it on its original board.
          // Persist the copy first so a crash cannot erase the only copy.
          if (old.parentId) {
            const copy = { ...old, id: randomUUID(), data: { ...old.data, pinned: undefined } }
            board.nodes.unshift(place(board, old.parentId, copy))
          }
        }
      }
      // A token that isn't a $NAME may be the secret itself (typed or pasted on the canvas): never kept
      if (n.type === 'source' && n.data.kind === 'mcp' && n.data.token !== undefined && !isTokenRef(n.data.token)) {
        const { token: _secret, ...rest } = n.data
        return { ...n, data: rest }
      }
      // A file card's data is the server's, except the pin, which is the person's to set
      if (n.type === 'file' && old?.type === 'file') {
        const { pinned: _was, ...rest } = old.data
        return { ...n, data: { ...rest, ...(n.data.pinned ? { pinned: true } : {}) } }
      }
      return n
    })
  const byId = new Map(safe.map((n) => [n.id, n]))
  const nodes = board.nodes.filter((n) => !gone.has(n.id)).map((n) => byId.get(n.id) ?? n)
  for (const n of safe) if (!current.has(n.id)) nodes.push(n)
  // Children must come after their parent; drop children whose box was deleted.
  const ids = new Set(nodes.map((n) => n.id))
  const kept = nodes.filter((n) => (n.type === 'primer' && !n.parentId) || (n.parentId && ids.has(n.parentId)))
  board.nodes = [...kept.filter((n) => n.type === 'primer'), ...kept.filter((n) => n.type !== 'primer')]
  return diverged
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
  } else if (state.boards.some(b => !b.archived && b.id !== op.id)) {
    state.boards = state.boards.filter((b) => b.id !== op.id)
  }
}
