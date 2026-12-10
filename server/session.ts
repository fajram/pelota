// What the session hooks (Claude Code and Codex) remember per session, one file each in
// ~/.pelota/sessions/: the board's folder, the last tool call looked at, the git working tree's
// fingerprint and the post-its'.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { jsonLines } from './conversations.ts'
import { pelotaHome } from './home.ts'

export type Use = { id: string; name: string; input: Record<string, unknown> }

/** A git working tree at one moment: the commit, and each changed file's status, size and time. */
export type Fingerprint = { head: string; files: Record<string, string> }

export type Session = { box?: string; folder?: string; seen?: string; fp?: Fingerprint; notes?: string; calls?: number }

const WEEK = 7 * 24 * 3600 * 1000
const dir = () => join(pelotaHome(), 'sessions')
const fileOf = (id: string) => join(dir(), `${id.replace(/[^\w.-]/g, '_')}.json`)

export function loadSession(id: string): Session {
  try {
    return JSON.parse(readFileSync(fileOf(id), 'utf8')) as Session
  } catch {
    return {}
  }
}

export function saveSession(id: string, s: Session) {
  mkdirSync(dir(), { recursive: true })
  writeFileSync(fileOf(id), JSON.stringify(s))
}

/** Forget sessions untouched for a week. */
export function pruneSessions() {
  try {
    for (const f of readdirSync(dir())) {
      const p = join(dir(), f)
      if (Date.now() - statSync(p).mtimeMs > WEEK) rmSync(p, { force: true })
    }
  } catch {
    // no sessions yet
  }
}

const CODEX_CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call'])

/** How many tools Codex has run in this session (its rollout file). */
export function codexCalls(file: string): number {
  let n = 0
  for (const line of jsonLines(file)) {
    const p = line.payload as { type?: string } | undefined
    if (line.type === 'response_item' && p && CODEX_CALLS.has(p.type ?? '')) n++
  }
  return n
}

/** Every tool call in the transcript's main thread, in order. */
export function toolUses(file: string): Use[] {
  const uses: Use[] = []
  for (const line of jsonLines(file)) {
    if (line.isSidechain || line.type !== 'assistant') continue
    const content = (line.message as { content?: unknown } | undefined)?.content
    for (const p of Array.isArray(content) ? (content as { type?: string; id?: string; name?: string; input?: Record<string, unknown> }[]) : []) {
      if (p.type === 'tool_use' && p.id && p.name) uses.push({ id: p.id, name: p.name, input: p.input ?? {} })
    }
  }
  return uses
}

/**
 * The folder's files as they are now, without pelota/: git's working tree (read-only, no index
 * refresh), or outside git a snapshot of the files. Null if the folder is too big to snapshot.
 */
export function fingerprint(folder: string): Fingerprint | null {
  const git = (args: string[]) =>
    execFileSync('git', ['--no-optional-locks', '-C', folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 })
  let root: string
  try {
    root = git(['rev-parse', '--show-toplevel']).trim()
  } catch {
    return snapshot(folder)
  }
  let head = ''
  try {
    head = git(['rev-parse', 'HEAD']).trim()
  } catch {
    // no commits yet
  }
  const files: Record<string, string> = {}
  const entries = git(['status', '--porcelain', '-z', '-uall', '--', '.', ':(exclude)pelota']).split('\0')
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e.length < 4) continue
    const status = e.slice(0, 2)
    const path = e.slice(3)
    if (status[0] === 'R' || status[0] === 'C') i++ // the next entry is the old name
    let sig = 'gone'
    try {
      const st = statSync(join(root, path))
      sig = `${st.size}:${Math.round(st.mtimeMs)}`
    } catch {
      // deleted
    }
    files[path] = `${status}:${sig}`
  }
  return { head, files }
}

const SNAPSHOT_MAX = 5000

/** Every file's size and time, leaving out pelota/, node_modules and hidden folders; null past SNAPSHOT_MAX files. */
function snapshot(folder: string): Fingerprint | null {
  const files: Record<string, string> = {}
  let count = 0
  const walk = (dir: string, rel: string): boolean => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return true // unreadable: skip it
    }
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || (!rel && e.name === 'pelota')) continue
        if (!walk(join(dir, e.name), path)) return false
      } else if (e.isFile()) {
        if (++count > SNAPSHOT_MAX) return false
        try {
          const st = statSync(join(dir, e.name))
          files[path] = `${st.size}:${Math.round(st.mtimeMs)}`
        } catch {
          // gone meanwhile
        }
      }
    }
    return true
  }
  return walk(folder, '') ? { head: '', files } : null
}

/** What changed between two fingerprints: the files, and whether commits were made. */
export function fingerprintDiff(a: Fingerprint, b: Fingerprint): { files: string[]; committed: boolean } {
  const files = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter((p) => a.files[p] !== b.files[p])
  return { files, committed: a.head !== b.head }
}

/** The board's post-its as files (name, size, time): any change means the board was updated. */
export function notesPrint(folder: string): string {
  const dir = join(folder, 'pelota', 'notes')
  try {
    return readdirSync(dir)
      .sort()
      .map((f) => {
        const st = statSync(join(dir, f))
        return `${f}:${st.size}:${Math.round(st.mtimeMs)}`
      })
      .join('\n')
  } catch {
    return '' // no post-its yet
  }
}

/** A Codex hook: its transcript is a Codex rollout file. */
export const fromCodex = (transcript: string | undefined) => !!transcript && /\/rollout-[^/]+\.jsonl$/.test(transcript)
