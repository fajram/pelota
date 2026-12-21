// Which agents are running on the boards right now, in project folders: Claude
// Code and Codex processes whose working folder is a board's folder (or inside it). Read from the
// system (ps, then lsof for their folders), so agents started by hand in a board's folder count too.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename } from 'node:path'
import { existingTitle } from './folders.ts'
import { canvasIndex } from './db.ts'
import { sessionsIn } from './session.ts'

/** `changed`: the files its session's turns changed, from the session hooks (most recent session of that agent there). */
export type Running = { session: string; box: string; title: string; agent: 'Claude Code' | 'Codex' | 'OpenCode'; changed: string[] }

const AGENTS: Record<string, Running['agent']> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }

const output = (cmd: string, args: string[]) =>
  new Promise<string>((done) => execFile(cmd, args, { timeout: 3000, maxBuffer: 4_000_000 }, (_e, out) => done(String(out ?? ''))))

type Session = Running & { pid: number }

export async function runningAgents(): Promise<Running[]> {
  return (await sessions()).map(({ session, box, title, agent, changed }) => ({ session, box, title, agent, changed }))
}

// Resolve the live processes again on click. Never accept a PID or terminal device from the client.
export async function sessionDevices(box: string, agent: Running['agent'], session?: string) {
  const matches = (await sessions()).filter(s => s.box === box && s.agent === agent && (!session || s.session === session))
  if (!matches.length) return null
  const rows = await output('ps', ['-o', 'tty=', '-p', matches.map(s => s.pid).join(',')])
  return rows.trim().split(/\s+/).filter(tty => /^ttys?\d+$/.test(tty)).map(tty => '/dev/' + tty)
}

async function sessions(): Promise<Session[]> {
  if (process.platform !== 'darwin') return []
  // Every process with its parent, and the ones whose program is claude or codex.
  const parent = new Map<number, number>()
  const agents = new Map<number, Running['agent']>()
  for (const line of (await output('ps', ['-axo', 'pid=,ppid=,comm='])).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)
    if (!m) continue
    const pid = Number(m[1])
    parent.set(pid, Number(m[2]))
    const agent = AGENTS[basename(m[3]!.trim())]
    if (agent) agents.set(pid, agent)
  }
  if (!agents.size) return []
  // The Codex app's background service (`codex app-server`) is a codex process too, but no session.
  const codex = [...agents].filter(([, a]) => a === 'Codex').map(([p]) => p)
  if (codex.length) {
    for (const line of (await output('ps', ['-o', 'pid=,args=', '-p', codex.join(',')])).split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(.+)$/)
      if (m && /\sapp-server(\s|$)/.test(m[2]!)) agents.delete(Number(m[1]))
    }
    if (!agents.size) return []
  }
  // Their working folders.
  const cwd = new Map<number, string>()
  let pid = 0
  for (const line of (await output('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', [...agents.keys()].join(',')])).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid) cwd.set(pid, line.slice(1))
  }
  const boards = canvasIndex().canvases.filter(c => !c.archived).flatMap(c => c.boxes)
  // lsof gives real paths (/private/tmp/…), and a board's folder may be stored through a symlink.
  const folders = boards.map((box) => {
    try {
      return { box, folder: realpathSync(box.folder) }
    } catch {
      return { box, folder: box.folder }
    }
  })
  folders.sort((a, b) => b.folder.length - a.folder.length)
  // An agent's own helpers are claude processes too: count only the outermost one in each folder.
  const out: Session[] = []
  for (const [p, agent] of agents) {
    const dir = cwd.get(p)
    if (!dir) continue
    const box = folders.find((f) => dir === f.folder || dir.startsWith(f.folder + '/'))?.box
    if (!box) continue
    let up = parent.get(p), nested = false
    for (let hops = 0; up && up > 1 && hops < 30; up = parent.get(up), hops++) if (agents.get(up) === agent && cwd.get(up) === dir) nested = true
    if (nested) continue
    let changed: string[] = []
    try {
      changed = Object.keys(sessionsIn(box.folder).find((s) => s.agent === agent)?.touched ?? {})
    } catch {
      // only for the tooltip
    }
    const session = createHash('sha256').update(`${box.id}:${agent}:${p}`).digest('hex')
    out.push({ session, pid: p, box: box.id, title: existingTitle(box.folder) || 'Untitled', agent, changed })
  }
  return out
}
