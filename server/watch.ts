// Watch every board's folder while Primer runs, so a file dropped in from Finder, an edit in
// an editor, or a git pull shows on the canvas at once; and watch the index, so the canvas hears
// about every new version (its own saves, agents' MCP writes, folder changes) as it happens.
import { existsSync, mkdirSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { boardFolders, primerHome, readVersion, syncFromDisk } from './db.ts'
import { DIR } from './folders.ts'

const watchers = new Map<string, FSWatcher[]>()
let watching = false
let timer: ReturnType<typeof setTimeout> | null = null

/** A burst of file events becomes one check. */
function changed(name?: string | null) {
  if (name && /(^|\/)\.board\.json$/.test(name)) return // Primer's own layout writes
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    try {
      syncFromDisk()
    } catch {
      // a half-written file: the next event tries again
    }
    ensureWatching()
  }, 60)
}

function watchFolder(folder: string): FSWatcher[] {
  const out: FSWatcher[] = []
  const add = (path: string, recursive: boolean, only?: (name: string) => boolean) => {
    try {
      const w = watch(path, { recursive }, (_e, name) => (!only || (name && only(String(name)))) && changed(name ? String(name) : null))
      w.on('error', () => undefined)
      out.push(w)
    } catch {
      // gone, or not allowed: picked up again on the next check
    }
  }
  if (existsSync(join(folder, DIR))) add(join(folder, DIR), true)
  // The folder itself only for its AGENTS.md / CLAUDE.md (and primer/ appearing).
  if (existsSync(folder)) add(folder, false, (n) => n === 'AGENTS.md' || n === 'CLAUDE.md' || n === DIR)
  return out
}

/** Start (or update) watching: called on start and whenever the canvas polls. Cheap when nothing changed. */
export function ensureWatching() {
  const want = new Set(boardFolders())
  for (const [folder, ws] of watchers) {
    if (want.has(folder) && ws.length === (existsSync(join(folder, DIR)) ? 2 : existsSync(folder) ? 1 : 0)) continue
    for (const w of ws) w.close()
    watchers.delete(folder)
  }
  for (const folder of want) if (!watchers.has(folder)) watchers.set(folder, watchFolder(folder))
  if (!watching) {
    watching = true
    syncFromDisk() // remembers how the boards read now
  }
}

// ---------- New versions, pushed to the canvas (GET /api/events) ----------

const listeners = new Set<(version: number) => void>()
let indexWatcher: FSWatcher | null = null
let lastVersion = 0
let versionTimer: ReturnType<typeof setTimeout> | null = null

function versionChanged() {
  if (versionTimer) return
  versionTimer = setTimeout(() => {
    versionTimer = null
    const v = readVersion()
    if (v === lastVersion) return
    lastVersion = v
    for (const fn of listeners) fn(v)
    ensureWatching() // a board added or moved: watch its folder
  }, 15)
}

/** Call `fn` with each new version until the returned function is called. */
export function onVersion(fn: (version: number) => void): () => void {
  if (!indexWatcher) {
    lastVersion = readVersion()
    mkdirSync(primerHome(), { recursive: true })
    indexWatcher = watch(primerHome(), (_e, name) => String(name ?? '').startsWith('primer.json') && versionChanged())
    indexWatcher.on('error', () => (indexWatcher = null))
  }
  listeners.add(fn)
  return () => listeners.delete(fn)
}
