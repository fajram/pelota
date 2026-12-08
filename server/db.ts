// Primer's storage: one JSON file on disk, shared by the web app's local API and
// the MCP server (which may run in another process, e.g. inside Claude Code).
// Every change is read-modify-write under a lock file, written atomically.
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTS_MD, allBoxes, childrenOf, seedState, type PrimerState } from '../src/model.ts'
import { prepare } from './files.ts'
import { primerHome } from './home.ts'
import { migrateLogs } from './ops.ts'

export { primerHome }
export const dataFile = () => join(primerHome(), 'primer.json')

const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = 5_000

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function withLock<T>(fn: () => T): T {
  mkdirSync(primerHome(), { recursive: true })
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
      if (Date.now() - start > LOCK_WAIT_MS) throw new Error('Primer data is busy; try again.')
      sleep(15)
    }
  }
  try {
    return fn()
  } finally {
    rmdirSync(lock)
  }
}

/** Current state (creates the file with an example board on first run). */
export function readState(): PrimerState {
  try {
    const state = JSON.parse(readFileSync(dataFile(), 'utf8')) as PrimerState
    if (!needsUpgrade(state)) return state
    mutate(() => undefined) // mutate upgrades old data under the lock
    return JSON.parse(readFileSync(dataFile(), 'utf8')) as PrimerState
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return withLock(() => {
      try {
        return JSON.parse(readFileSync(dataFile(), 'utf8')) as PrimerState
      } catch {
        const seed = seedState()
        prepare(seed)
        write(seed)
        return seed
      }
    })
  }
}

/** The first canvas's old default names, never changed by the person: now "Canvas #1". */
const isOldDefault = (b: { id: string; name: string }) => b.id === 'board-1' && (b.name === 'My board' || b.name === 'Board #1')

/** Old data (handoff logs, AGENTS.md as a field) or a box missing its AGENTS.md file. */
function needsUpgrade(state: PrimerState): boolean {
  return state.boards.some(isOldDefault) || allBoxes(state).some(
    ({ board, box }) =>
      'log' in box.data ||
      'agentsMd' in box.data ||
      !childrenOf(board, box.id).some((n) => n.type === 'file' && n.data.name === AGENTS_MD),
  )
}

function write(state: PrimerState) {
  const tmp = `${dataFile()}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 1))
  renameSync(tmp, dataFile())
}

/** Change the state atomically. `fn` mutates the state it's given and may return a result. */
export function mutate<T>(fn: (state: PrimerState) => T): { result: T; version: number } {
  return withLock(() => {
    let state: PrimerState
    try {
      state = JSON.parse(readFileSync(dataFile(), 'utf8')) as PrimerState
    } catch {
      state = seedState()
    }
    migrateLogs(state)
    prepare(state)
    for (const b of state.boards) if (isOldDefault(b)) b.name = 'Canvas #1'
    const result = fn(state)
    prepare(state) // e.g. a new box gets its AGENTS.md
    state.version += 1
    write(state)
    return { result, version: state.version }
  })
}

/** Cheap check for changes: the file's modification time. */
export function lastModified(): number {
  try {
    return statSync(dataFile()).mtimeMs
  } catch {
    return 0
  }
}
