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

export type Session = {
  box?: string
  folder?: string
  seen?: string
  fp?: Fingerprint
  notes?: string
  calls?: number
  /** Claude Code or Codex. */
  agent?: string
  /** The files this session's turns changed, each as it was left (its fingerprint then, or `clean` once committed). */
  touched?: Record<string, string>
  /** The commits this session's turns made. */
  heads?: string[]
  /** When the session ended. Starting or stopping a turn saves it without this, so a resumed session counts again. */
  ended?: string
  /** The agent's process. Once it's gone the session is over, whether or not a hook said so (Codex has none for that). */
  pid?: number
}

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

/**
 * The agent process this hook runs under: the nearest ancestor named claude or codex. PELOTA_AGENT_PID
 * overrides it (tests). Undefined when there's none to find; the session then counts by time alone.
 */
export function agentPid(): number | undefined {
  if (process.env.PELOTA_AGENT_PID) return Number(process.env.PELOTA_AGENT_PID) || undefined
  try {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 })
    const procs = new Map<number, { ppid: number; comm: string }>()
    for (const line of rows.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
      if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), comm: m[3].trim() })
    }
    let pid = process.ppid
    for (let i = 0; i < 8 && pid > 1; i++) {
      const p = procs.get(pid)
      if (!p) return undefined
      if (/(^|\/)(claude|codex)$/.test(p.comm)) return pid
      pid = p.ppid
    }
  } catch {
    // no ps: count by time
  }
  return undefined
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Another session's claim on these files is dropped: this one's own transcript shows it wrote them. */
export function disown(folder: string, self: string, files: string[]) {
  if (!files.length) return
  const mine = fileOf(self)
  try {
    for (const f of readdirSync(dir())) {
      const p = join(dir(), f)
      if (p === mine) continue
      const s = JSON.parse(readFileSync(p, 'utf8')) as Session
      if (s.folder !== folder || !s.touched || !files.some((x) => x in s.touched!)) continue
      for (const x of files) delete s.touched[x]
      writeFileSync(p, JSON.stringify(s))
    }
  } catch {
    // no sessions yet
  }
}

/** The session is over: it's no longer working in its folder, so the next one isn't told to leave its files alone. */
export function endSession(id: string) {
  const s = loadSession(id)
  if (s.folder && !s.ended) saveSession(id, { ...s, ended: new Date().toISOString() })
}

/**
 * Codex has no hook for a session ending. When one that Pelota opened in a Terminal exits, its
 * sessions in that folder are ended; another Codex still running there counts again at its next turn.
 */
export function endSessionsIn(folder: string, agent: string) {
  try {
    for (const f of readdirSync(dir())) {
      const s = JSON.parse(readFileSync(join(dir(), f), 'utf8')) as Session
      if (s.folder === folder && s.agent === agent && !s.ended) writeFileSync(join(dir(), f), JSON.stringify({ ...s, ended: new Date().toISOString() }))
    }
  } catch {
    // no sessions yet
  }
}

/** How long after its last turn a session still counts as working in its folder. */
const ACTIVE_MS = 30 * 60 * 1000

export type Other = { agent: string; at: number; touched: Record<string, string>; heads: string[] }

/**
 * The other agent sessions working in a board's folder: those whose last turn there (or start) was
 * in the last half hour. `self` is the asking session's id, left out; without it, every session.
 */
/** `over`: also the ones that ended in that time, whose files are still theirs (for telling whose a change is). */
export function sessionsIn(folder: string, self?: string, now = Date.now(), over = false): Other[] {
  const out: Other[] = []
  const mine = self ? fileOf(self) : ''
  try {
    for (const f of readdirSync(dir())) {
      const p = join(dir(), f)
      if (p === mine) continue
      const at = statSync(p).mtimeMs
      if (now - at > ACTIVE_MS) continue
      const s = JSON.parse(readFileSync(p, 'utf8')) as Session
      if (s.folder === folder && s.agent && (over || (!s.ended && !(s.pid && !alive(s.pid))))) out.push({ agent: s.agent, at, touched: s.touched ?? {}, heads: s.heads ?? [] })
    }
  } catch {
    // no sessions yet
  }
  return out.sort((a, b) => b.at - a.at)
}

const listed = (files: string[], max = 6) => (files.length > max ? `${files.slice(0, max).join(', ')} and ${files.length - max} more` : files.join(', '))
const minutesAgo = (at: number, now: number) => {
  const m = Math.round((now - at) / 60000)
  return m < 1 ? 'just now' : `${m} min ago`
}

/**
 * For an agent: who else is working in this folder and which files they changed, so it doesn't take
 * their uncommitted work for its own. Empty when nobody is.
 */
export function workingHere(folder: string, self?: string, now = Date.now()): string {
  const others = sessionsIn(folder, self, now)
  if (!others.length) return ''
  const lines = others.map((o) => {
    const files = Object.keys(o.touched)
    return `- ${o.agent}, active ${minutesAgo(o.at, now)}${files.length ? `: changed ${listed(files)}` : ''}`
  })
  const whose = self ? 'Other agent sessions are working in this folder' : 'Agent sessions working in this folder in the last half hour (one may be yours)'
  return `## Also working here\n\n${whose}. Changes to these files may be theirs: don't revert, rewrite or commit them as your own without asking the person.\n\n${lines.join('\n')}`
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

/** How long a background command is waited for before the board is asked about anyway (a dev server never finishes). */
const WAIT_MS = 20 * 60 * 1000

/**
 * Claude Code is still waiting for a background command it started (it's invoked again when that
 * finishes, so it isn't done yet): one started in the last 20 minutes with no notification since.
 */
export function waiting(file: string, now = Date.now()): boolean {
  const started = new Map<string, number>()
  for (const line of jsonLines(file)) {
    if (line.isSidechain) continue
    const content = (line.message as { content?: unknown } | undefined)?.content
    if (line.type === 'assistant' && Array.isArray(content)) {
      for (const p of content as { type?: string; id?: string; input?: Record<string, unknown> }[]) {
        if (p.type === 'tool_use' && p.id && p.input?.run_in_background === true) started.set(p.id, Date.parse(String(line.timestamp ?? '')) || now)
      }
    } else if (line.type === 'user' && started.size) {
      const text = typeof content === 'string' ? content : JSON.stringify(content ?? '')
      if (!text.includes('<task-notification>')) continue
      for (const m of text.matchAll(/<tool-use-id>([^<]+)<\/tool-use-id>/g)) started.delete(m[1])
    }
  }
  return [...started.values()].some((at) => now - at < WAIT_MS)
}

/** Files nobody writes by hand, whatever the project: lockfiles, source maps, minified bundles. */
const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|composer\.lock)$|\.map$|\.min\.(js|css)$/

/**
 * The changed files that are build outputs, not work to note on the board: the usual ones by name,
 * and in git those the project marks `linguist-generated` in .gitattributes (as GitHub reads it).
 */
export function generated(folder: string, files: string[]): Set<string> {
  const out = new Set(files.filter((f) => GENERATED.test(f)))
  const rest = files.filter((f) => !out.has(f))
  if (!rest.length) return out
  try {
    const root = execFileSync('git', ['--no-optional-locks', '-C', folder, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim()
    // -z: path, attribute, value, each ended by NUL
    const parts = execFileSync('git', ['--no-optional-locks', '-C', root, 'check-attr', '-z', '--stdin', 'linguist-generated'], { encoding: 'utf8', input: rest.join('\0') + '\0', stdio: ['pipe', 'pipe', 'ignore'], timeout: 4000 }).split('\0')
    for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i + 2] === 'set' || parts[i + 2] === 'true') out.add(parts[i])
  } catch {
    // not in git, or no git: the names are all there is to go by
  }
  return out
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
/** A turn that changed this little isn't asked about the board: a typo, a renamed word. Added plus removed lines. */
const SMALL_LINES = 6

/**
 * Were these files' changes a small edit? True when every one is a tracked file whose whole
 * difference from the last commit is a few lines. The caller passes files that were unchanged
 * when the turn began, so that difference is the turn's. A new file, a binary one or no git: no.
 */
export function smallEdit(folder: string, files: string[]): boolean {
  if (!files.length) return false
  try {
    const out = execFileSync('git', ['--no-optional-locks', '-C', folder, 'diff', 'HEAD', '--numstat', '-z', '--', ...files.map((f) => `:(top)${f}`)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 })
    const rows = out.split('\0').filter(Boolean).map((r) => r.split('\t'))
    if (rows.length !== files.length) return false // one isn't tracked (new), or was renamed
    let lines = 0
    for (const [added, removed] of rows) {
      if (added === '-' || removed === '-') return false // binary
      lines += Number(added) + Number(removed)
    }
    return lines <= SMALL_LINES
  } catch {
    return false
  }
}

export function fingerprintDiff(a: Fingerprint, b: Fingerprint): { files: string[]; committed: boolean } {
  const files = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter((p) => a.files[p] !== b.files[p])
  return { files, committed: a.head !== b.head }
}

/** What an agent writes on a board: post-its, documents, images, files, sketches, links, MCP servers. Not conversations (saved by themselves) or the layout (moving cards). */
const BOARD_DIRS = ['notes', 'documents', 'images', 'files', 'sketches', 'links', 'mcp']

/** The board's cards as files (name, size, time): any change means the board was updated. */
export function notesPrint(folder: string): string {
  const lines: string[] = []
  for (const d of BOARD_DIRS) {
    const dir = join(folder, 'pelota', d)
    try {
      for (const f of readdirSync(dir).sort()) {
        const st = statSync(join(dir, f))
        if (st.isFile()) lines.push(`${d}/${f}:${st.size}:${Math.round(st.mtimeMs)}`)
      }
    } catch {
      // none of that kind yet
    }
  }
  return lines.join('\n')
}

/** A Codex hook: its transcript is a Codex rollout file. */
export const fromCodex = (transcript: string | undefined) => !!transcript && /\/rollout-[^/]+\.jsonl$/.test(transcript)
