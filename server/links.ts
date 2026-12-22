import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pelotaHome } from './home.ts'
import { constants, existsSync, realpathSync, statSync } from 'node:fs'
import { mkdir, open, readdir, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { isCodeFile } from '../src/noteRefs.ts'
import { childrenOf, type PrimerState } from '../src/model.ts'
import { locsOf } from './folders.ts'
import { findBox, PrimerError } from './ops.ts'

export function projectFile(root: string, name: string) {
  try {
    const target = realpathSync(resolve(root, name))
    const rel = relative(root, target)
    if (rel !== '..' && !rel.startsWith('..' + sep) && statSync(target).isFile()) return target
  } catch {
    // A missing or unreadable reference stays plain text.
  }
}

// Use the same project boundaries for searching, opening and saving.
async function projectPaths(root: string, signal?: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], { cwd: root, signal, timeout: 2500, maxBuffer: 4_000_000 })
    return stdout.split('\0').filter(p => p && !p.startsWith('pelota/'))
  } catch (error) {
    if (signal?.aborted) return []
    // Never widen a failed or timed-out Git listing to include ignored files.
    if ((error as { code?: number }).code !== 128) throw error
    for (let dir = root; dir !== '/'; dir = resolve(dir, '..')) {
      if (await realpath(join(dir, '.git')).catch(() => false)) throw error
    }
    const paths: string[] = []
    const queue = ['']
    for (let i = 0; !signal?.aborted && i < queue.length && i < 500 && paths.length < 10000; i++) {
      const dir = queue[i]!
      const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])
      for (const e of entries) {
        if (e.name.startsWith('.') || ['node_modules', 'pelota', 'dist', 'build'].includes(e.name)) continue
        const path = join(dir, e.name)
        if (e.isDirectory()) queue.push(path)
        else if (e.isFile()) paths.push(path)
      }
    }
    return paths
  }
}

// Remember only explicitly dropped paths locally. A shared note alone cannot
// grant access to an ignored file, and search still uses the ordinary Git list.
function dropMarker(root: string, file: string) {
  const key = createHash('sha256').update(JSON.stringify([root, file])).digest('hex')
  return join(pelotaHome(), 'dropped-code', key)
}

function available(root: string, file: string, listed: boolean) {
  return (listed || existsSync(dropMarker(root, file))) && projectFile(root, file) === join(root, file)
}

// Recheck the picker list on every open and save. Never follow a symlink to an unlisted file.
export async function pickedFile(folder: string, pick: string) {
  const root = realpathSync(folder)
  if (available(root, pick, (await projectPaths(root)).includes(pick))) return { file: pick }
  throw new PrimerError('This file is no longer available in the project.')
}

export async function noteLinks(state: PrimerState, boxId: string, files?: string[]) {
  const { box, board } = findBox(state, boxId)
  const cards = new Map<string, string>()
  for (const [id, loc] of locsOf(state)) {
    if (loc.box === box.id && !isCodeFile(loc.rel)) cards.set(loc.rel, id)
  }
  if (files) {
    const targets: { file: string; card?: string }[] = []
    const pending = new Set<string>()
    for (const file of files) {
      const card = cards.get(file)
      if (card) targets.push({ file, card })
      else if (!file.startsWith('pelota/')) pending.add(file)
    }
    if (pending.size && box.data.folder) {
      const root = await realpath(box.data.folder).catch(() => undefined)
      if (!root) return targets
      const listed = new Set(await projectPaths(root).catch(() => []))
      for (const file of pending) {
        if (available(root, file, listed.has(file))) targets.push({ file })
      }
    }
    return targets
  }
  return childrenOf(board, box.id).flatMap(n => {
    const file = locsOf(state).get(n.id)?.rel
    if (!file || isCodeFile(file)) return []
    const title = n.type === 'idea' ? n.data.text.split('\n')[0] : n.type === 'file' ? n.data.name : undefined
    return [{ file, card: n.id, label: title?.trim().slice(0, 80) || file.split('/').pop() }]
  })
}

// One result per card or file. Keep reads asynchronous and bounded, even for a large checkout.
type Hit = { file: string; card?: string; label?: string; kind: string; snippet?: string }

async function searchText(root: string, file: string, limit: number) {
  const path = resolve(root, file)
  if (!path.startsWith(root + sep) || await realpath(path) !== path) return
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return
    const bytes = await handle.readFile()
    if (!bytes.includes(0)) return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } finally {
    await handle.close()
  }
}

// A browser drop supplies a basename and bytes, never an authoritative project path.
export async function matchCodeFile(state: PrimerState, boxId: string, name: string, text: string) {
  const root = await realpath(findBox(state, boxId).box.data.folder)
  if (!isCodeFile(name) || /[/:\\\0\r\n]/.test(name)) return null
  const listed = new Set(await projectPaths(root))
  const candidates = new Set(listed)
  // Ask Git for this basename only, including locally excluded example folders.
  const literal = name.replace(/[?*[\]]/g, '\\$&')
  try {
    const { stdout } = await promisify(execFile)('git', [
      'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ':(glob)**/' + literal,
    ], { cwd: root, timeout: 2500, maxBuffer: 4_000_000 })
    for (const file of stdout.split('\0')) {
      if (file && !file.split('/').some(part => part.startsWith('.') || part === 'node_modules' || part === 'pelota')) candidates.add(file)
    }
  } catch (error) {
    if ((error as { code?: number }).code !== 128) throw error
  }
  const matches: string[] = []
  for (const file of candidates) {
    if (file.split('/').pop() !== name || !isCodeFile(file) || /[:\\\r\n]/.test(file)) continue
    const content = await searchText(root, file, 1024 * 1024).catch(() => undefined)
    if (content !== text) continue
    matches.push(file)
    if (matches.length > 1) break
  }
  const match = matches[0]
  if (!match || matches.length !== 1) return null
  if (!listed.has(match)) await mkdir(dropMarker(root, match), { recursive: true })
  return match
}

export async function searchProject(state: PrimerState, boxId: string, query: string, signal: AbortSignal) {
  const { box, board } = findBox(state, boxId)
  const root = realpathSync(box.data.folder)
  const q = query.toLowerCase()
  const hits: Hit[] = []
  const pending: Hit[] = []
  const cards = new Set<string>()
  const excerpt = (text: string) => {
    const at = text.toLowerCase().indexOf(q)
    if (at < 0) return
    const start = Math.max(0, at - 18)
    return (start ? '…' : '') + text.slice(start, at + q.length + 65).replace(/\s+/g, ' ')
  }
  for (const n of childrenOf(board, box.id)) {
    const file = locsOf(state).get(n.id)?.rel ?? ''
    if (file) cards.add(file)
    if (n.type === 'file') {
      const kind = n.data.kind === 'conversation' ? 'Conversation' : n.data.kind === 'text' ? 'Document' : 'Card'
      const item = { card: n.id, file, label: n.data.name, kind }
      if (excerpt(n.data.name) || excerpt(file)) hits.push(item)
      else if (file && kind !== 'Card') pending.push(item)
      continue
    }
    const text = n.type === 'idea' || n.type === 'heading' ? n.data.text :
      n.type === 'source' ? (n.data.kind === 'mcp' ? n.data.name + ' ' : '') + n.data.url : file
    const label = excerpt(text)
    if (label) hits.push({ card: n.id, file, label, kind: n.type === 'idea' ? 'Post-it' : n.type === 'heading' ? 'Heading' : 'Card' })
  }
  for (const file of await projectPaths(root, signal)) {
    if (cards.has(file) || file.split('/').some(part => part.toLowerCase() === '.git')) continue
    const item = { file, kind: 'File' }
    if (file.toLowerCase().includes(q)) hits.push(item)
    else pending.push(item)
  }
  for (let i = 0; !signal.aborted && i < pending.length && hits.length < 101; i += 6) {
    const batch = pending.slice(i, i + 6)
    const matches = await Promise.all(batch.map(async item => {
      const text = await searchText(root, item.file, item.card ? 20_000_000 : 1024 * 1024).catch(() => undefined)
      return text && excerpt(text)
    }))
    batch.forEach((item, j) => {
      const snippet = matches[j]
      if (snippet) hits.push({ ...item, snippet })
    })
  }
  return hits.slice(0, 101)
}
