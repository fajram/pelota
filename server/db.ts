// Pelota's storage, shared by the web app's local API and the MCP server (which may run in
// another process, e.g. inside Claude Code). Boards live in their own folders (server/folders.ts);
// ~/.pelota/pelota.json is only the index of canvases and board folders, and cache.json helps
// renamed files keep their place. Every change is read-modify-write under a lock directory.
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Board, PrimerState } from '../src/model.ts'
import { assemble, fromOldState, hasBoard, locsOf, move, moveBoard, persist, renameWaiting, type Cache, type Index } from './folders.ts'
import { PrimerError } from './errors.ts'
import { pelotaHome } from './home.ts'
import { rememberRefs } from './refs.ts'
import { migrateLogs } from './ops.ts'

export { pelotaHome }
export const dataFile = () => join(pelotaHome(), 'pelota.json')
const cacheFile = () => join(pelotaHome(), 'cache.json')

const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = 5_000

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function withLock<T>(fn: () => T): T {
  mkdirSync(pelotaHome(), { recursive: true })
  const lock = `${dataFile()}.lock`
  const start = Date.now()
  for (;;) {
    try {
      mkdirSync(lock)
      break
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmdirSync(lock) // a crashed writer
      } catch {
        // lock vanished between calls; retry
      }
      if (Date.now() - start > LOCK_WAIT_MS) throw new Error('Pelota data is busy; try again.')
      sleep(15)
    }
  }
  try {
    return fn()
  } finally {
    rmdirSync(lock)
  }
}

function writeJson(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 1))
  renameSync(tmp, file)
}
const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
const isIndex = (v: unknown): v is Index => !!v && (v as Index).format === 2 && Array.isArray((v as Index).canvases)
const readCache = (): Cache => {
  const c = readJson(cacheFile()) as Cache | null
  return c && typeof c.boxes === 'object' ? c : { boxes: {} }
}

/** A fresh install: one empty canvas. The welcome screen makes the first board from a project. */
const seedIndex = (): Index => ({ format: 2, version: 1, canvases: [{ id: 'board-1', name: 'Canvas #1', boxes: [] }] })

/** The index, made on first run or moved from the old single-file format. Run under the lock. */
function loadIndex(): Index {
  const raw = readJson(dataFile())
  if (isIndex(raw)) return raw
  if (!raw && !existsSync(dataFile())) {
    const index = seedIndex()
    writeJson(dataFile(), index)
    return index
  }
  // Old data: every board moves into its folder. The old file and files are kept as a backup.
  const old = raw as { version?: number; boards?: Board[] }
  if (!old || !Array.isArray(old.boards)) throw new Error(`${dataFile()} isn't Pelota data.`)
  migrateLogs(old as PrimerState)
  const backup = join(pelotaHome(), `backup-${new Date().toISOString().slice(0, 10)}`)
  mkdirSync(backup, { recursive: true })
  const state = fromOldState({ boards: old.boards }, join(pelotaHome(), 'files'))
  const cache: Cache = { boxes: {} }
  const index = persist({ boards: [], locs: new Map() }, state, { format: 2, version: (old.version ?? 0) + 1, canvases: [] }, cache)
  writeFileSync(join(backup, 'pelota.json'), readFileSync(dataFile()))
  for (const dir of ['files', 'trash']) if (existsSync(join(pelotaHome(), dir))) move(join(pelotaHome(), dir), join(backup, dir))
  writeJson(cacheFile(), cache)
  writeJson(dataFile(), index)
  return index
}

/** Current state: every canvas, with its boards read from their folders. */
export function readState(): PrimerState {
  const raw = readJson(dataFile())
  const index = isIndex(raw) ? raw : withLock(loadIndex)
  const { state, dirty } = assemble(index, readCache())
  if (!dirty) return state
  // New files to place, renamed files, a board that grew: save that, then read again.
  mutate(() => undefined)
  return assemble(readJson(dataFile()) as Index, readCache()).state
}

/** The boards as last saved or seen, in the process that watches folders (the Pelota server). */
let lastSeen = ''
let watching = false

/** Change the state atomically. `fn` mutates the state it's given and may return a result. */
export function mutate<T>(fn: (state: PrimerState) => T): { result: T; version: number } {
  return withLock(() => {
    const index = loadIndex()
    const cache = readCache()
    const { state } = assemble(index, cache)
    const before = { boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }
    const result = fn(state)
    const next = persist(before, state, index, cache)
    next.version = index.version + 1
    state.version = next.version
    writeJson(cacheFile(), cache)
    const previous = new Map(index.canvases.flatMap((c) => c.boxes).map((b) => [b.id, b.folder]))
    if (next.canvases.some((c) => c.boxes.some((b) => previous.get(b.id) !== b.folder))) saveFolderRefs(next)
    writeJson(dataFile(), next)
    if (watching) lastSeen = JSON.stringify(assemble(next, cache).state.boards)
    return { result, version: next.version }
  })
}

/**
 * Give a board another folder. A folder that already holds a board (its pelota/ folder) is shown
 * as it is, and the board's old folder keeps its files; otherwise the board's cards move there.
 */
export function setFolder(boxId: string, to: string): 'shown' | 'moved' {
  const folder = resolve(to)
  const shown = withLock(() => {
    const index = loadIndex()
    const entries = index.canvases.flatMap((c) => c.boxes)
    const entry = entries.find((e) => e.id === boxId)
    if (!entry) throw new PrimerError('No such board.')
    if (entry.folder === folder) return true
    const other = entries.find((e) => e.folder === folder)
    if (other) throw new PrimerError(`${folder} is already another board's folder.`)
    if (!hasBoard(folder)) return false
    const cache = readCache()
    entry.folder = folder
    delete cache.boxes[boxId] // the old folder's file signatures and orphans
    index.version += 1
    writeJson(cacheFile(), cache)
    saveFolderRefs(index)
    writeJson(dataFile(), index)
    return true
  })
  if (shown) {
    readState() // places files that have no spot yet
    if (watching) lastSeen = JSON.stringify(readState().boards)
    return 'shown'
  }
  mutate((s) => moveBoard(s, boxId, folder))
  return 'moved'
}

/** The version the canvas polls: cheap, the index only. */
export function readVersion(): number {
  const raw = readJson(dataFile())
  return isIndex(raw) ? raw.version : 0
}

/**
 * After something changed in a board's folder outside Pelota (Finder, an editor, git): if the
 * boards read differently now, save (new cards get places) and bump the version so the canvas
 * reloads. Returns whether anything changed.
 */
export function syncFromDisk(): boolean {
  if (!watching) {
    watching = true
    lastSeen = JSON.stringify(readState().boards)
    return false
  }
  if (JSON.stringify(readState().boards) === lastSeen) return false
  mutate(() => undefined)
  return true
}

/** A workspace renamed while an agent ran in it is renamed now, once nothing runs there. */
export function renameIfFree(): boolean {
  if (!renameWaiting(boardFolders())) return false
  mutate(() => undefined)
  return true
}

/** Cheap check for changes: the index's modification time. */
export function lastModified(): number {
  try {
    return statSync(dataFile()).mtimeMs
  } catch {
    return 0
  }
}

// Save identities under the same lock as the index. Finder can move a new
// folder before the watcher sees the link, including during an MCP session.
function saveFolderRefs(index: Index) {
  try {
    rememberRefs(index.canvases.flatMap((c) => c.boxes).map(({ id, folder }) => ({ id, folder, there: existsSync(folder) })))
  } catch {
    // A cache failure must not prevent saving the board.
  }
}

export function refreshFolderRefs() {
  withLock(() => saveFolderRefs(loadIndex()))
}

/** The folders boards live in, for the watcher. */
export function boardFolders(): string[] {
  const raw = readJson(dataFile())
  return isIndex(raw) ? raw.canvases.flatMap((c) => c.boxes.map((b) => b.folder)) : []
}
