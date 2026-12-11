// Agents in a panel beside the canvas: each runs in a real terminal (a pseudo-terminal from macOS's
// own `script`, so there's nothing to compile), and the canvas shows it with xterm.js. The server
// keeps each session running and remembers its recent output, so closing the browser tab or
// reloading reattaches to it.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { join } from 'node:path'

export type TermInfo = { id: string; box: string; agent: string; title: string; exited: boolean }

type Term = TermInfo & {
  proc: ChildProcess
  tty?: string
  ttyFile: string
  size: { cols: number; rows: number }
  output: string
  listeners: Set<(event: { data?: string; exited?: boolean }) => void>
}

/** Enough recent output to redraw the screen when the canvas reattaches. */
const KEEP = 400_000
// Kept on globalThis: the dev server re-imports this module when server code changes, and a fresh
// Map would lose sessions that are still running (no tab, no way to close them).
const kept = globalThis as typeof globalThis & { pelotaTerms?: Map<string, Term>; pelotaTermsHooked?: boolean }
const terms = (kept.pelotaTerms ??= new Map<string, Term>())

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * Start `command` (a shell script's lines) in `folder` in a new terminal session, `cols` × `rows`.
 * `script` won't read Node's stdin (a socket), so `cat` passes input along through a real pipe.
 * The session first writes its terminal's path to a file, which is how the panel resizes it later.
 */
export function openTerm(opts: { box: string; agent: string; title: string; folder: string; command: string; cols: number; rows: number }): TermInfo {
  const id = randomUUID()
  const ttyFile = join(tmpdir(), `pelota-tty-${id}`)
  const file = join(tmpdir(), `pelota-${id}.sh`)
  const cols = clamp(opts.cols, 20, 500), rows = clamp(opts.rows, 5, 300)
  writeFileSync(
    file,
    `rm -f "$0"\ntty > ${quote(ttyFile)}\nstty rows ${rows} cols ${cols}\ncd ${quote(opts.folder)} || { echo "Pelota: couldn't open ${opts.folder.replace(/["$`\\]/g, '')}"; exit 1; }\n${opts.command}\n`,
  )
  chmodSync(file, 0o700)
  // The person's login shell, so the agent finds what it would in Terminal (Homebrew, nvm, …).
  // Tests keep their own PATH (a fake claude), so plain sh there.
  const shell = process.env.PELOTA_LAUNCH_LOG ? '/bin/sh' : `${quote(process.env.SHELL || '/bin/zsh')} -l`
  // When the agent exits, stop `cat` too, or it would wait for input forever and keep the output open.
  const proc = spawn('/bin/sh', ['-c', `cat | { script -q /dev/null ${shell} ${quote(file)}; pkill -P $$ -x cat; }`], {
    cwd: opts.folder,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Pelota' },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true, // its own process group, so closing the panel ends the agent and everything it started
  })
  const term: Term = { id, box: opts.box, agent: opts.agent, title: opts.title, exited: false, proc, ttyFile, size: { cols, rows }, output: '', listeners: new Set() }
  const emit = (event: { data?: string; exited?: boolean }) => {
    for (const fn of term.listeners) fn(event)
  }
  // A character can arrive split across two pieces of output: decode as a stream, not piece by piece.
  const reader = () => {
    const decoder = new StringDecoder('utf8')
    return (d: Buffer) => {
      const data = decoder.write(d)
      if (!data) return
      term.output = (term.output + data).slice(-KEEP)
      emit({ data })
    }
  }
  proc.stdout!.on('data', reader())
  proc.stderr!.on('data', reader()) // only script's own errors, rarely
  // The agent exited: once `script` and `cat` are gone, the output ends.
  proc.stdout!.on('end', () => {
    proc.stdin!.end()
    if (term.exited) return
    term.exited = true
    rmSync(ttyFile, { force: true })
    emit({ exited: true })
  })
  proc.stdin!.on('error', () => undefined)
  terms.set(id, term)
  endWithPelota()
  return info(term)
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(n) || lo)))
const info = (t: Term): TermInfo => ({ id: t.id, box: t.box, agent: t.agent, title: t.title, exited: t.exited })

export const listTerms = (): TermInfo[] => [...terms.values()].map(info)

/** The processes that run the panel's sessions: an agent under one of them is in the panel. */
export const panelPids = (): number[] => [...terms.values()].filter((t) => !t.exited && t.proc.pid).map((t) => t.proc.pid!)

function get(id: string): Term {
  const t = terms.get(id)
  if (!t) throw new Error('That terminal is gone. Drag the agent onto the board again.')
  return t
}

export function termInput(id: string, data: string) {
  const t = get(id)
  if (!t.exited) t.proc.stdin!.write(data)
}

/** Resize: set the size on the session's terminal, which tells the agent (SIGWINCH). */
export function termResize(id: string, cols: number, rows: number) {
  const t = get(id)
  const size = { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 300) }
  if (t.exited || (size.cols === t.size.cols && size.rows === t.size.rows)) return
  t.size = size
  try {
    t.tty ??= readFileSync(t.ttyFile, 'utf8').trim()
  } catch {
    return // not started yet: it starts at the size it was opened with
  }
  if (/^\/dev\/ttys\d+$/.test(t.tty)) execFile('stty', ['-f', t.tty, 'rows', String(size.rows), 'cols', String(size.cols)], () => undefined)
}

/** Follow a session: everything it showed so far, then each new piece. Returns a function that stops. */
export function followTerm(id: string, fn: (event: { data?: string; exited?: boolean }) => void): () => void {
  const t = get(id)
  if (t.output) fn({ data: t.output })
  if (t.exited) fn({ exited: true })
  t.listeners.add(fn)
  return () => t.listeners.delete(fn)
}

/** Close a session: end the agent (as closing a Terminal window would) and forget it. */
export function closeTerm(id: string) {
  const t = get(id)
  if (!t.exited) {
    try {
      process.kill(-t.proc.pid!, 'SIGHUP')
    } catch {
      // already gone
    }
  }
  rmSync(t.ttyFile, { force: true })
  terms.delete(id)
}

/** End every session when Pelota stops, so no agent is left running without a window. */
export function closeAllTerms() {
  for (const id of [...terms.keys()]) closeTerm(id)
}

/** When Pelota stops (Ctrl+C, logout, a crash), its agents stop with it, as a closed Terminal window's would. */
function endWithPelota() {
  if (kept.pelotaTermsHooked) return
  kept.pelotaTermsHooked = true
  // Through globalThis too, so the handlers close the sessions a re-imported module still keeps.
  process.once('exit', () => closeAllTerms())
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(sig, () => {
      closeAllTerms()
      process.exit(128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const)[sig])
    })
  }
}
