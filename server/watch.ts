// Watch every board's folder while Pelota runs, so a file dropped in from Finder, an edit in
// an editor, or a git pull shows on the canvas at once; and watch the index, so the canvas hears
// about every new version (its own saves, agents' MCP writes, folder changes) as it happens.
import { existsSync, mkdirSync, readdirSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { saveCodexSession } from './conversations.ts'
import { boardFolders, pelotaHome, readVersion, renameIfFree, syncFromDisk } from './db.ts'
import { DIR } from './folders.ts'

const watchers = new Map<string, FSWatcher[]>()
let watching = false
let timer: ReturnType<typeof setTimeout> | null = null

/** A burst of file events becomes one check. */
function changed(name?: string | null) {
  if (name && /(^|\/)\.board\.json$/.test(name)) return // Pelota's own layout writes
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
  // The folder itself only for its AGENTS.md / CLAUDE.md (and pelota/ appearing).
  if (existsSync(folder)) add(folder, false, (n) => n === 'AGENTS.md' || n === 'CLAUDE.md' || n === DIR)
  return out
}

/** Start (or update) watching: called on start and whenever the canvas polls. Cheap when nothing changed. */
/** How many watchers a board folder needs now: its pelota/ and itself, or fewer if they're gone. */
const needs = (folder: string) => (existsSync(join(folder, DIR)) ? 2 : existsSync(folder) ? 1 : 0)

export function ensureWatching() {
  const want = new Set(boardFolders())
  for (const [folder, ws] of watchers) {
    if (want.has(folder) && ws.length === needs(folder)) continue
    for (const w of ws) w.close()
    watchers.delete(folder)
  }
  for (const folder of want) if (!watchers.has(folder)) watchers.set(folder, watchFolder(folder))
  if (!watching) {
    watching = true
    syncFromDisk() // remembers how the boards read now
    // A board renamed while an agent ran in its ~/Pelota folder: the folder follows once it's free.
    setInterval(() => {
      // A board folder (or its pelota/) that disappeared, say moved to the Trash in Finder, may not
      // have said so, nor one not watched yet (just linked by an agent): read the boards again (a
      // deleted one goes, a moved one shows Folder missing), and watch what's there now.
      if (boardFolders().some((f) => !watchers.has(f)) || [...watchers].some(([folder, ws]) => ws.length !== needs(folder))) {
        try {
          syncFromDisk()
        } catch {
          // busy: next time
        }
        ensureWatching()
      }
      try {
        renameIfFree()
      } catch {
        // the board is busy: next time
      }
    }, 15_000).unref()
  }
  watchCodex()
}

// ---------- Codex conversations ----------

let codexWatcher: FSWatcher | null = null
const codexTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Save a Codex session in a moment; a failed save (half-written, the board busy) is tried twice more. */
function saveSoon(file: string, tries = 3) {
  clearTimeout(codexTimers.get(file))
  codexTimers.set(
    file,
    setTimeout(() => {
      codexTimers.delete(file)
      try {
        saveCodexSession(file)
      } catch {
        if (tries > 1) saveSoon(file, tries - 1)
      }
    }, 1500),
  )
}

/** Today's and yesterday's session folders (Codex files them by local date). */
function recentSessionDirs(root: string): string[] {
  return [0, 1].map((daysAgo) => {
    const d = new Date(Date.now() - daysAgo * 86_400_000)
    return join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
  })
}

/**
 * Save each Codex session to the board whose folder it runs in, as it goes: watch the session files
 * Codex writes (~/.codex/sessions), and on starting, catch up on sessions written in the last day
 * while Pelota wasn't watching (it was restarting, or not running). Codex not installed yet: tried
 * again on the next check.
 */
function watchCodex() {
  if (codexWatcher) return
  const root = join(homedir(), '.codex', 'sessions')
  if (!existsSync(root)) return
  try {
    codexWatcher = watch(root, { recursive: true }, (_e, name) => {
      const rel = String(name ?? '')
      if (rel.endsWith('.jsonl')) saveSoon(join(root, rel))
    })
    codexWatcher.on('error', () => (codexWatcher = null))
  } catch {
    codexWatcher = null
    return
  }
  for (const dir of recentSessionDirs(root)) {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      continue // no sessions that day
    }
    for (const n of names) if (n.endsWith('.jsonl')) saveSoon(join(dir, n))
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
    mkdirSync(pelotaHome(), { recursive: true })
    indexWatcher = watch(pelotaHome(), (_e, name) => String(name ?? '').startsWith('pelota.json') && versionChanged())
    indexWatcher.on('error', () => (indexWatcher = null))
  }
  listeners.add(fn)
  return () => listeners.delete(fn)
}
