// Files on the canvas: text files (AGENTS.md is one), images, saved conversations, and sketches.
// Bytes live at ~/.primer/files/<node id>/<name>, so agents can open them with their own tools;
// the node in primer.json keeps the name and a preview. Functions taking `state` run inside
// db.mutate() (under the lock).
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AGENTS_MD,
  allBoxes,
  boxToMarkdown,
  childrenOf,
  type BoxRef,
  type FileAccess,
  type FileData,
  type PrimerState,
  type StoredNode,
} from '../src/model.ts'
import { primerHome } from './home.ts'
import { findBox, place, PrimerError } from './ops.ts'

type FileNode = Extract<StoredNode, { type: 'file' }>
type DrawingNode = Extract<StoredNode, { type: 'drawing' }>

const PREVIEW = 400
export const MAX_FILE_BYTES = 20_000_000

export const filesDir = () => join(primerHome(), 'files')
const dirOf = (id: string) => join(filesDir(), id.replace(/[^\w-]/g, ''))
export const pathOf = (node: FileNode) => join(dirOf(node.id), node.data.name)

/** A safe file name: no folders or control characters. */
export function safeName(name: string, fallback = 'Untitled.md'): string {
  const clean = name
    // oxlint-disable-next-line no-control-regex
    .replace(/[/\\:\u0000-\u001f]/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120)
  return clean || fallback
}

const previewOf = (text: string) => text.slice(0, PREVIEW)

export function readText(node: FileNode): string | null {
  try {
    return readFileSync(pathOf(node), 'utf8')
  } catch {
    return null
  }
}

/** A sketch as an SVG file agents can open. Written on demand. */
export function drawingPath(node: DrawingNode): string {
  const w = Math.max(1, Math.round(node.width ?? 100))
  const h = Math.max(1, Math.round(node.height ?? 100))
  const paths = node.data.paths.map((d) => `  <path d="${d.replace(/[^\d\s.,MLQCZmlqcz-]/g, '')}"/>`).join('\n')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n<rect width="100%" height="100%" fill="white"/>\n<g fill="none" stroke="#1d1d1f" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">\n${paths}\n</g>\n</svg>\n`
  mkdirSync(dirOf(node.id), { recursive: true })
  const file = join(dirOf(node.id), 'sketch.svg')
  writeFileSync(file, svg)
  return file
}

export const fileAccess: FileAccess = {
  text: readText,
  path: (n) => (n.type === 'drawing' ? drawingPath(n) : pathOf(n)),
}

/** A box as Markdown, with its files' contents and paths. */
export const boxMarkdown = (ref: BoxRef) => boxToMarkdown(ref, fileAccess)

const SIZE = { text: { w: 200, h: 132 }, conversation: { w: 200, h: 132 } } as const

/**
 * Add a file to a box, or update the one with the same name (or, for conversations, the same
 * session). Writes the bytes. Returns the node.
 */
export function putFile(
  state: PrimerState,
  boxRef: string,
  file: { name: string; kind: FileData['kind']; by?: string; session?: string },
  bytes: string | Buffer,
  opts: { size?: { w: number; h: number }; replace?: boolean } = {},
): { ref: BoxRef; node: FileNode; created: boolean } {
  const ref = findBox(state, boxRef)
  const size = Buffer.byteLength(bytes)
  if (size > MAX_FILE_BYTES) throw new PrimerError('That file is too big (20 MB at most).')
  const name = safeName(file.name, file.kind === 'image' ? 'Image.png' : 'Untitled.md')
  const at = new Date().toISOString()
  const existing = childrenOf(ref.board, ref.box.id).find(
    (n): n is FileNode =>
      n.type === 'file' &&
      (file.session ? n.data.session === file.session : opts.replace === true && n.data.name === name && n.data.kind === file.kind),
  )
  const data: FileData = {
    name: existing?.data.name ?? name,
    kind: file.kind,
    ...(file.kind === 'image' ? {} : { preview: previewOf(bytes.toString()) }),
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
    const dims = opts.size ?? SIZE[file.kind as 'text']
    const fresh: FileNode = { id: randomUUID(), type: 'file', position: { x: 0, y: 0 }, width: dims.w, height: dims.h, data }
    node = place(ref.board, ref.box.id, fresh) as FileNode
    ref.board.nodes.push(node)
  }
  mkdirSync(dirOf(node.id), { recursive: true })
  writeFileSync(pathOf(node), bytes)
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
  if (node.data.kind === 'image') throw new PrimerError("That's an image, not a text file.")
  writeFileSync(pathOf(node), text)
  node.data = { ...node.data, preview: previewOf(text), size: Buffer.byteLength(text), at: new Date().toISOString(), ...(by ? { by } : {}) }
  if (!by) delete node.data.by // the person edited it: it's theirs now
  return node
}

export function renameFile(state: PrimerState, id: string, name: string) {
  const node = findFile(state, id)
  const next = safeName(name, node.data.name)
  if (next === node.data.name) return node
  const from = pathOf(node)
  node.data = { ...node.data, name: next }
  if (existsSync(from)) renameSync(from, pathOf(node))
  return node
}

/** A file's bytes for serving or an agent (null if missing). */
export function readBytes(state: PrimerState, id: string): { node: FileNode; bytes: Buffer } | null {
  const node = findFile(state, id)
  try {
    return { node, bytes: readFileSync(pathOf(node)) }
  } catch {
    return null
  }
}

export const fileExists = (node: FileNode) => {
  try {
    return statSync(pathOf(node)).isFile()
  } catch {
    return false
  }
}

/**
 * Bring old data up to date and make sure every box has an AGENTS.md file. Returns true if
 * anything changed. Runs on every write.
 */
export function prepare(state: PrimerState): boolean {
  let changed = false
  for (const ref of allBoxes(state)) {
    const data = ref.box.data as { agentsMd?: string }
    const legacy = typeof data.agentsMd === 'string' ? data.agentsMd : null
    if ('agentsMd' in data) {
      delete data.agentsMd
      changed = true
    }
    const has = childrenOf(ref.board, ref.box.id).some((n) => n.type === 'file' && n.data.name === AGENTS_MD)
    if (!has) {
      // Old template text is dropped; only real instructions carry over.
      const keep = legacy && !/^# AGENTS\.md\s+What every agent should know[\s\S]*## Goal\s+## Decisions so far\s+## How to help\s+- Be concise and concrete\.\s*$/.test(legacy) ? legacy : ''
      const { node } = putFile(state, ref.box.id, { name: AGENTS_MD, kind: 'text' }, keep)
      // First in the box (top left) when that spot is free.
      const spot = { x: 24, y: 64, w: node.width ?? 200, h: node.height ?? 132 }
      const free = childrenOf(ref.board, ref.box.id).every(
        (n) => n === node || n.position.x >= spot.x + spot.w || n.position.y >= spot.y + spot.h || n.position.x + (n.width ?? 160) <= spot.x || n.position.y + (n.height ?? 160) <= spot.y,
      )
      if (free) node.position = { x: spot.x, y: spot.y }
      changed = true
    }
  }
  return changed
}
