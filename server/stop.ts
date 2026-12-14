// Stop hook (Claude Code and Codex): if this turn changed files but not the board (a post-it, or
// any card's file: a document counts), send the agent back once to update it. Not while Claude Code
// waits for a background command, and not for build outputs (lockfiles, `linguist-generated`). Changes come from git, or a snapshot of the folder's
// files outside git; for a folder too big to snapshot, from Claude Code's Edit/Write calls and
// shell commands that look like writes.
import { readFileSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { boxForSession } from './conversations.ts'
import { readState } from './db.ts'
import type { PrimerState } from '../src/model.ts'
import { agentPid, codexCalls, disown, fingerprint, fingerprintDiff, fromCodex, generated, loadSession, notesPrint, saveSession, sessionsIn, smallEdit, toolUses, waiting, type Use } from './session.ts'

type Input = { transcript_path?: string; cwd?: string; session_id?: string; stop_hook_active?: boolean }

/** Tools that change what's on the board, under any name Pelota's MCP server has. */
const BOARD_TOOL = /^mcp__.*pelota.*__(add_note|update_note|remove_note|move_note|write_file|add_source|add_heading)$/
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** No fingerprint (a huge folder): commands that likely write (`> f`, `sed -i`, `tee`, `mv`, `git commit`, `npm i`…). */
const SHELL_WRITE = /(^|[^0-9&<>])>>?\s*[^\s&|>]|\bsed\s+-i\b|\btee\b|\bwriteFileSync\b|\.write_text\(|open\([^)]*['"][wa]['"]|\b(mv|cp|rm|mkdir|touch)\s|\bgit\s+(commit|merge|rebase|apply|checkout\s+--)\b|\bnpm\s+(install|i)\b/
const SCRATCH = /^\/(private\/)?(tmp|var\/folders)\//

/** The file an Edit/Write call changed, unless it's the board's own or a scratch file. */
function edited(u: Use, folder: string | undefined): string {
  if (!EDIT_TOOLS.has(u.name)) return ''
  const path = String(u.input.file_path ?? u.input.notebook_path ?? '')
  const inProject = !!folder && path.startsWith(folder + sep)
  if (!path || (inProject && path.startsWith(join(folder, 'pelota') + sep)) || (!inProject && SCRATCH.test(path))) return ''
  return basename(path)
}
const shellWrites = (u: Use) => u.name === 'Bash' && SHELL_WRITE.test(String(u.input.command ?? '').replace(/\d?>&\d|&?\d?>\s*\/dev\/null/g, ''))

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}') as Input
  if (!input.transcript_path) return
  const id = input.session_id ?? input.transcript_path
  const before = loadSession(id)
  // Codex runs its tools through code, so its transcript can't say what changed (the folder can),
  // only whether it ran any: a turn that ran none didn't change the files, whoever else did.
  const codex = fromCodex(input.transcript_path)
  const uses = codex ? [] : toolUses(input.transcript_path)
  const calls = codex ? codexCalls(input.transcript_path) : undefined
  // This turn: the tool calls after the last one looked at.
  const seen = uses.findIndex((u) => u.id === before.seen)
  const turn = uses.slice(seen + 1)
  // Only turns where Claude could have written (the person's own edits aren't its to note).
  const wrote = codex ? calls! > (before.calls ?? 0) : turn.some((u) => EDIT_TOOLS.has(u.name) || u.name === 'Bash')
  if (!wrote && !before.folder) return
  // Still waiting for a background command (tests, a build): it's invoked again when that ends, and
  // this turn is looked at then, with whatever it changed.
  if (!codex && !input.stop_hook_active && waiting(input.transcript_path)) return

  let state: PrimerState | undefined
  let { box, folder } = before
  if (!folder && !box) {
    const ref = boxForSession((state = readState()), input.cwd ?? process.cwd())
    if (!ref) return
    box = ref.box.id
    folder = ref.box.data.folder
  }
  const fp = folder ? fingerprint(folder) : null
  const notesNow = folder ? notesPrint(folder) : undefined
  // What changed in the folder during this turn, through git or the snapshot. With another agent
  // working here too, a change is theirs if they left the file exactly as it is now (their own stop
  // recorded it first), and a commit is theirs if they recorded it.
  const mine: string[] = []
  let committed = false
  if (fp && before.fp && folder && wrote) {
    const diff = fingerprintDiff(before.fp, fp)
    const others = sessionsIn(folder, id, Date.now(), true)
    const built = generated(folder, diff.files)
    // Files this turn's own Edit and Write calls name are its own, whoever stopped first and took them
    const named = turn.filter((u) => EDIT_TOOLS.has(u.name)).map((u) => String(u.input.file_path ?? u.input.notebook_path ?? ''))
    const own = diff.files.filter((f) => !built.has(f) && named.some((p) => p === join(folder!, f) || p.endsWith(sep + f)))
    disown(folder, id, own)
    for (const f of diff.files) if (!built.has(f) && (own.includes(f) || !others.some((o) => o.touched[f] === (fp.files[f] ?? 'clean')))) mine.push(f)
    committed = diff.committed && !others.some((o) => o.heads.includes(fp.head))
  }
  const touched = { ...before.touched, ...Object.fromEntries(mine.map((f) => [f, fp!.files[f] ?? 'clean'])) }
  const heads = committed ? [...(before.heads ?? []), fp!.head].slice(-20) : before.heads
  // The next turn is compared with now.
  saveSession(id, { box, folder, seen: uses.at(-1)?.id ?? before.seen, calls, fp: fp ?? undefined, notes: notesNow, agent: codex ? 'Codex' : 'Claude Code', touched, heads, pid: before.pid ?? agentPid() })
  const updated = turn.some((u) => BOARD_TOOL.test(u.name)) || (before.notes !== undefined && before.notes !== notesNow)
  // Already sent back once, nothing written, or the board was updated: let it stop.
  if (input.stop_hook_active || !wrote || updated) return

  // A few lines in files that were unchanged before the turn (a typo, a renamed word): nothing the
  // next agent needs from the board, so no reminder. Known only through git.
  if (folder && fp && before.fp && !committed && mine.length && mine.every((f) => !(f in before.fp!.files)) && smallEdit(folder, mine)) return

  const what = new Set(turn.map((u) => edited(u, folder)).filter(Boolean))
  for (const f of mine) what.add(basename(f))
  if (folder) for (const f of generated(folder, [...what])) what.delete(f)
  const shell = !(fp && before.fp) && turn.some(shellWrites)
  if (!what.size && !committed && !shell) return

  state ??= readState()
  const ref = boxForSession(state, input.cwd ?? process.cwd())
  if (!ref || ref.box.data.missing) return
  const names = [...what]
  const listed = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
  const files = [listed && `changed ${listed}`, committed && 'made commits', shell && 'ran commands that change files'].filter(Boolean).join(', ')
  // Short: the agent has the board in its context (or get_board), so no post-its are repeated here.
  const reason =
    `You ${files} and didn't update the Pelota board "${ref.box.data.title}" (id ${ref.box.id}). ` +
    'If it matters to the next agent, check existing post-its first, update changed points in place and add only new points; if not, just finish.'
  process.stdout.write(JSON.stringify({ decision: 'block', reason }))
}

try {
  main()
} catch (e) {
  // Never keep a session from stopping.
  process.stderr.write(`Pelota: ${e instanceof Error ? e.message : String(e)}\n`)
}
