// Board folders by identity, so a folder renamed or moved in Finder (on the same disk) is followed,
// and one moved to the Trash is known as deleted, without looking in the Trash (macOS allows that
// only with Full Disk Access). macOS's file reference URLs (file:///.file/id=…) name a folder by
// its volume and inode, which a rename or move keeps; Foundation turns one back into a path.
// The Pelota server notes each board folder's reference while it exists (~/.pelota/refs.json,
// machine-specific like cache.json); reading a board whose folder is gone asks where it went.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pelotaHome } from './home.ts'

/** JavaScript for Automation: paths → references ("ref"), or references → current paths ("path"). */
const JXA = `function run(argv) {
  ObjC.import('Foundation')
  const out = []
  for (const s of JSON.parse(argv[1])) {
    if (argv[0] === 'ref') {
      const u = $.NSURL.fileURLWithPath(s).fileReferenceURL
      out.push(u.isNil() ? null : u.absoluteString.js)
    } else {
      const u = $.NSURL.URLWithString(s)
      const p = u.isNil() ? u : u.filePathURL
      out.push(p.isNil() ? null : p.path.js)
    }
  }
  return JSON.stringify(out)
}`

function ask(mode: 'ref' | 'path', items: string[]): (string | null)[] {
  if (process.platform !== 'darwin' || !items.length) return items.map(() => null)
  try {
    const out = execFileSync('osascript', ['-l', 'JavaScript', '-e', JXA, mode, JSON.stringify(items)], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
    const r = JSON.parse(out.toString()) as (string | null)[]
    return items.map((_, i) => r[i] ?? null)
  } catch {
    return items.map(() => null)
  }
}

type Refs = Record<string, { folder: string; ref: string }>
const file = () => join(pelotaHome(), 'refs.json')
const load = (): Refs => {
  try {
    return JSON.parse(readFileSync(file(), 'utf8')) as Refs
  } catch {
    return {}
  }
}

/**
 * Note the reference of each board folder that's there and new (or moved) since last time; all of
 * them the first time in a process, since a reference may not outlive a restart of the Mac.
 */
let fresh = false
export function rememberRefs(boards: { id: string; folder: string; there: boolean }[]) {
  const refs = load()
  const want = boards.filter((b) => b.there && (!fresh || refs[b.id]?.folder !== b.folder))
  fresh = true
  const live = new Set(boards.map((b) => b.id))
  const stale = Object.keys(refs).filter((id) => !live.has(id))
  if (!want.length && !stale.length) return
  const got = ask('ref', want.map((b) => b.folder))
  want.forEach((b, i) => {
    if (got[i]) refs[b.id] = { folder: b.folder, ref: got[i]! }
  })
  for (const id of stale) delete refs[id]
  mkdirSync(pelotaHome(), { recursive: true })
  const tmp = `${file()}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(refs, null, 1))
  renameSync(tmp, file())
}

/**
 * Where a board's folder is now, by its reference: a path (renamed or moved), 'deleted' (in the
 * Trash, or gone for good), or null when there's no reference to go by (another disk, or never
 * seen by the Pelota server).
 */
const asked = new Map<string, { at: number; now: string | 'deleted' | null }>()
export function whereNow(boxId: string, folder: string, trash: string): string | 'deleted' | null {
  const r = load()[boxId]
  if (!r || r.folder !== folder) return null
  const volume = folder.match(/^\/Volumes\/[^/]+/)?.[0]
  if (volume && !existsSync(volume)) return null // a disk that isn't connected
  // Asked at most every few seconds per board: readers come in bursts
  const key = `${boxId} ${r.ref}`
  const memo = asked.get(key)
  if (memo && Date.now() - memo.at < 3000) return memo.now
  const path = ask('path', [r.ref])[0]
  const now = !path ? 'deleted' : path === folder ? null : path.startsWith(trash + '/') || path.includes('/.Trash/') ? 'deleted' : path
  asked.set(key, { at: Date.now(), now })
  return now
}
