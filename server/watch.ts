// Watch every board's folder while Pelota runs, so a file dropped in from Finder, an edit in
// an editor, or a git pull shows on the canvas at once; and watch the index, so the canvas hears
// about every new version (its own saves, agents' MCP writes, folder changes) as it happens.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { allBoxes } from '../src/model.ts'
import { saveCodexSession } from './conversations.ts'
import { refreshFolderRefs, boardFolders, mutate, pelotaHome, readState, readVersion, renameIfFree, setFolder, startWatching, syncFromDisk } from './db.ts'
import { DIR, workspaceRoot } from './folders.ts'
import { foldersNamed } from './launch.ts'

const watchers = new Map<string, FSWatcher[]>()
/** The folders board folders sit in, so one deleted or moved away (Finder) is noticed at once. */
const parents = new Map<string, FSWatcher>()
let wanted = new Set<string>()

/**
 * A project folder that's gone: moved (found by its name with the same board in it), the board
 * follows; nowhere to be found, it was deleted, and the board goes too (Put Back in Finder, then
 * drop the folder on the canvas, brings it back). Not while its disk isn't connected. A ~/Pelota
 * folder that's gone takes its board when the boards are read (server/folders.ts).
 */
let following = false
let again = false
/** PELOTA_TRACE: what the watcher did and when, in trace.log beside the index (for a test that fails now and then). */
const trace = (line: string) => {
  if (!process.env.PELOTA_TRACE) return
  try {
    appendFileSync(join(pelotaHome(), 'trace.log'), `${new Date().toISOString()} ${line}\n`)
  } catch {
    // tracing never gets in the way
  }
}

async function followMissing(): Promise<void> {
  // One at a time; a change while one runs gets another look once it's done
  if (!boardFolders().some(f => !existsSync(f))) return
  if (following) {
    again = true
    return
  }
  following = true
  again = false
  try {
    const gone = allBoxes(readState()).filter((b) => !b.board.archived && b.box.data.missing && !b.box.data.folder.startsWith(workspaceRoot() + sep))
    trace(`followMissing: ${gone.length} missing ${gone.map((g) => g.box.data.folder).join(', ')}`)
    if (!gone.length) return
    await new Promise((r) => setTimeout(r, 1500)) // not mid-way through a git checkout or a copy
    const shown = new Set(boardFolders(true))
    for (const { box } of gone) {
      const folder = box.data.folder
      if (existsSync(folder)) continue
      const volume = folder.match(/^\/Volumes\/[^/]+/)?.[0]
      if (volume && !existsSync(volume)) continue // a disk that isn't connected: Folder missing
      const title = (f: string) => {
        try {
          return (JSON.parse(readFileSync(join(f, DIR, '.board.json'), 'utf8')) as { title?: string }).title ?? ''
        } catch {
          return null
        }
      }
      const moved = (await foldersNamed(basename(folder))).filter((f) => !shown.has(f) && title(f) !== null)
      // The board may have followed its reference or been relinked during the search.
      if (!allBoxes(readState()).some((b) => b.box.id === box.id && b.box.data.missing && b.box.data.folder === folder)) continue
      const to = moved.find((f) => title(f) === box.data.title) ?? (moved.length === 1 ? moved[0] : undefined)
      trace(`followMissing: ${folder} → ${to ?? 'nowhere'} (candidates ${moved.join(', ') || 'none'})`)
      if (to) setFolder(box.id, to)
      else
        mutate((s) => {
          if (!allBoxes(s).some((b) => b.box.id === box.id && b.box.data.missing && b.box.data.folder === folder)) return
          for (const b of s.boards) b.nodes = b.nodes.filter((n) => n.id !== box.id && n.parentId !== box.id)
        })
    }
  } catch (e) {
    // busy (the lock, a write mid-way): try again in a moment
    trace(`followMissing failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    setTimeout(() => void followMissing(), 2000).unref()
  } finally {
    following = false
    if (again) void followMissing()
  }
}
let watching = false
let timer: ReturnType<typeof setTimeout> | null = null

const pendingFolders = new Set<string>()

/** A burst of file events becomes one check. */
function changed(folder: string, name?: string | null) {
  if (name && /(^|\/)\.board\.json$/.test(name)) return // Pelota's own layout writes
  pendingFolders.add(folder)
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    trace(`changed: ${name ?? '?'}`)
    try {
      syncFromDisk(pendingFolders)
      pendingFolders.clear()
    } catch (e) {
      // a half-written file: the next event tries again
      trace(`syncFromDisk failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    ensureWatching()
    void followMissing()
  }, 60)
}

function watchFolder(folder: string): FSWatcher[] {
  const out: FSWatcher[] = []
  const add = (path: string, recursive: boolean, only?: (name: string) => boolean) => {
    try {
      const w = watch(path, { recursive }, (_e, name) => (!only || (name && only(String(name)))) && changed(folder, name ? String(name) : null))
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
  let changedFolders = !watching || want.size !== watchers.size
  for (const [folder, ws] of watchers) {
    if (want.has(folder) && ws.length === needs(folder)) continue
    for (const w of ws) w.close()
    watchers.delete(folder)
    changedFolders = true
  }
  for (const folder of want) if (!watchers.has(folder)) watchers.set(folder, watchFolder(folder))
  // Each board folder's identity, so a rename or move in Finder is followed (server/refs.ts)
  try {
    if (changedFolders) refreshFolderRefs()
  } catch {
    // next time
  }
  // Where they sit: a board folder deleted or moved away says so there, not inside itself
  wanted = want
  const dirs = new Set([...want].map((f) => dirname(f)))
  for (const [dir, w] of parents) {
    if (dirs.has(dir) && existsSync(dir)) continue
    w.close()
    parents.delete(dir)
  }
  for (const dir of dirs) {
    if (parents.has(dir) || !existsSync(dir)) continue
    try {
      const w = watch(dir, (_e, name) => name && wanted.has(join(dir, String(name))) && changed(join(dir, String(name)), null))
      w.on('error', () => undefined)
      parents.set(dir, w)
    } catch {
      // not allowed: the 15-second check still notices
    }
  }
  if (!watching) {
    watching = true
    startWatching()
    // A board renamed while an agent ran in its ~/Pelota folder: the folder follows once it's free.
    setInterval(() => {
      // A board folder (or its pelota/) that disappeared, say moved to the Trash in Finder, may not
      // have said so, nor one not watched yet (just linked by an agent): read the boards again (a
      // deleted one goes, a moved one shows Folder missing), and watch what's there now.
      // A board whose folder is still missing is looked at again too (moved, deleted, or still away)
      const folders = boardFolders()
      if (folders.some((f) => !existsSync(f))) void followMissing()
      if (folders.some((f) => !watchers.has(f)) || [...watchers].some(([folder, ws]) => ws.length !== needs(folder))) {
        try {
          syncFromDisk()
        } catch {
          // busy: next time
        }
        ensureWatching()
        void followMissing()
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
/** macOS drops file notices when it's busy, and says nothing: while a canvas listens, look anyway. */
let versionCheck: ReturnType<typeof setInterval> | null = null
const VERSION_CHECK_MS = 1000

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
    // A notice without a name may be the index too
    indexWatcher = watch(pelotaHome(), (_e, name) => (name == null || String(name).startsWith('pelota.json')) && versionChanged())
    indexWatcher.on('error', () => (indexWatcher = null))
  }
  listeners.add(fn)
  if (!versionCheck) {
    versionCheck = setInterval(versionChanged, VERSION_CHECK_MS)
    versionCheck.unref()
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size && versionCheck) {
      clearInterval(versionCheck)
      versionCheck = null
    }
  }
}
