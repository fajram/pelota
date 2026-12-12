// File cards: text files (the board's AGENTS.md is one), images, saved conversations and any
// other file. Each is a real file in the board's folder (see folders.ts); the node keeps the name
// and a preview. Functions taking `state` run inside db.mutate() (under the lock).
import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { boxToMarkdown, childrenOf, type BoxRef, type FileAccess, type MarkdownOptions, type FileData, type PrimerState, type StoredNode } from '../src/model.ts'
import { claimPath, DIAGRAM_SIZE, diagramIn, extOf, kindOf, locsOf, MAX_FILE_BYTES, pathOfCard, relocate, safeName, writeIfChanged, imageCardSize } from './folders.ts'
import { findBox, place, PrimerError } from './ops.ts'

export { MAX_FILE_BYTES, safeName }

type FileNode = Extract<StoredNode, { type: 'file' }>

const PREVIEW = 400
const previewOf = (text: string) => text.slice(0, PREVIEW)

/** Absolute path of a card's file (a sketch's SVG too). */
export function pathOf(state: PrimerState, id: string): string {
  const p = pathOfCard(state, id)
  if (!p) throw new PrimerError("That card isn't saved yet.")
  return p
}

export function readText(state: PrimerState, node: FileNode): string | null {
  try {
    return readFileSync(pathOf(state, node.id), 'utf8')
  } catch {
    return null
  }
}

export const fileAccess = (state: PrimerState): FileAccess => ({
  text: (n) => readText(state, n),
  path: (n) => pathOfCard(state, n.id) ?? '(not saved yet)',
})

/** A box as Markdown, with its files' contents and paths. */
export const boxMarkdown = (state: PrimerState, ref: BoxRef, opts?: MarkdownOptions) => boxToMarkdown(ref, fileAccess(state), opts)

const SIZE = { text: { w: 200, h: 132 }, conversation: { w: 200, h: 132 }, other: { w: 200, h: 96 } } as const

/**
 * Add a file to a box, or update the one with the same name (or, for conversations, the same
 * session). Writes the bytes into the box's folder. Returns the node.
 */
export function putFile(
  state: PrimerState,
  boxRef: string,
  file: { name: string; kind?: FileData['kind']; by?: string; session?: string },
  bytes: string | Buffer,
  opts: { size?: { w: number; h: number }; replace?: boolean } = {},
): { ref: BoxRef; node: FileNode; created: boolean } {
  const ref = findBox(state, boxRef)
  if (ref.box.data.missing) throw new PrimerError(`The folder of "${ref.box.data.title}" is missing. Choose it again on the board first.`)
  const size = Buffer.byteLength(bytes)
  if (size > MAX_FILE_BYTES) throw new PrimerError('That file is too big (20 MB at most).')
  const name = safeName(file.name, file.kind === 'image' ? 'Image.png' : 'Untitled.md')
  const kind = file.kind === 'conversation' ? 'conversation' : (file.kind ?? kindOf(name))
  const at = new Date().toISOString()
  const existing = childrenOf(ref.board, ref.box.id).find(
    (n): n is FileNode =>
      n.type === 'file' &&
      (file.session ? n.data.session === file.session : opts.replace === true && n.data.name === name && n.data.kind === kind && !n.data.guide),
  )
  const data: FileData = {
    name: existing?.data.name ?? name,
    kind,
    ...(kind === 'text' || kind === 'conversation' ? { preview: previewOf(bytes.toString()) } : {}),
    size,
    at,
    ...(file.by ? { by: file.by } : {}),
    ...(file.session ? { session: file.session } : {}),
  }
  let node: FileNode
  if (existing) {
    existing.data = data
    node = existing
  } else {
    const diagram = kind === 'text' && diagramIn(bytes.toString(), extOf(name))
    const dims = opts.size ?? (kind === 'image' ? imageCardSize(Buffer.from(bytes), name) : diagram ? DIAGRAM_SIZE : (SIZE[kind as 'text'] ?? SIZE.text))
    const fresh: FileNode = { id: randomUUID(), type: 'file', position: { x: 0, y: 0 }, width: dims.w, height: dims.h, data }
    node = place(ref.board, ref.box.id, fresh) as FileNode
    ref.board.nodes.push(node)
  }
  const path = pathOfCard(state, node.id) ?? claimPath(state, ref.box.id, node)
  node.data = { ...node.data, name: basename(path) }
  writeIfChanged(path, bytes)
  return { ref, node, created: !existing }
}

function findFile(state: PrimerState, id: string): FileNode {
  for (const b of state.boards) {
    const n = b.nodes.find((x) => x.id === id)
    if (n?.type === 'file') return n
  }
  throw new PrimerError(`No file with id "${id}". Call get_board to see the board's files and their ids.`)
}

/** Replace a text file's contents (the app's editor, or an agent). */
export function writeText(state: PrimerState, id: string, text: string, by?: string) {
  const node = findFile(state, id)
  if (node.data.kind !== 'text' && node.data.kind !== 'conversation') throw new PrimerError(`${node.data.name} isn't a text file.`)
  const path = pathOf(state, id)
  // A blank AGENTS.md stays unwritten, so a board never adds an empty one to a repo.
  if (!(node.data.guide && !text.trim() && !existsSync(path))) writeIfChanged(path, text)
  node.data = { ...node.data, preview: previewOf(text), size: Buffer.byteLength(text), at: new Date().toISOString(), ...(by ? { by } : {}) }
  if (!by) delete node.data.by // the person edited it: it's theirs now
  return node
}

export function renameFile(state: PrimerState, id: string, name: string) {
  const node = findFile(state, id)
  if (node.data.guide) throw new PrimerError(`${node.data.name} is the board's instructions; it keeps its name.`)
  const next = safeName(name, node.data.name)
  if (next === node.data.name) return node
  const from = pathOf(state, id)
  const to = join(dirname(from), next)
  if (existsSync(to)) throw new PrimerError(`There's already a file called ${next}.`)
  if (existsSync(from)) renameSync(from, to)
  relocate(state, id, join(dirname(locsOf(state).get(id)!.rel), next))
  node.data = { ...node.data, name: next }
  return node
}

/** A card's bytes for serving or an agent (null if missing). */
export function readBytes(state: PrimerState, id: string): { node: FileNode; bytes: Buffer } | null {
  const node = findFile(state, id)
  try {
    return { node, bytes: readFileSync(pathOf(state, id)) }
  } catch {
    return null
  }
}

export const fileExists = (state: PrimerState, node: FileNode) => {
  try {
    return statSync(pathOf(state, node.id)).isFile()
  } catch {
    return false
  }
}

/** Resolve pending copies under the patch lock, using only server-known paths and metadata. */
export function copyFiles(state: PrimerState, boardId: string, upserts: StoredNode[]) {
  if (!upserts.some((n) => n.type === 'file' && n.data.copyFrom)) return []
  const existing = new Set(state.boards.flatMap((b) => b.nodes.map((n) => n.id)))
  const copies: FileNode[] = []
  for (const n of upserts) {
    if (n.type !== 'file' || !n.data.copyFrom || existing.has(n.id) || !n.parentId) continue
    const source = findFile(state, n.data.copyFrom)
    const dest = findBox(state, n.parentId)
    if (source.data.guide || dest.board.id !== boardId || dest.box.id !== n.parentId || dest.box.data.missing) throw new PrimerError('Choose a regular file and an available board.')
    n.data = { ...source.data }
    delete n.data.session
    const path = claimPath(state, n.parentId, n)
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(pathOf(state, source.id), path, constants.COPYFILE_EXCL)
    n.data.at = new Date(statSync(path).mtimeMs).toISOString()
    n.data.name = basename(path)
    copies.push(n)
    existing.add(n.id)
  }
  return copies
}
