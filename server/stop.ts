// Stop hook (Claude Code and Codex): if this turn changed files but not the board's post-its,
// send the agent back once to update them. Changes come from git, or a snapshot of the folder's
// files outside git; for a folder too big to snapshot, from Claude Code's Edit/Write calls and
// shell commands that look like writes.
import { readFileSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { childrenOf, type StoredNode } from '../src/model.ts'
import { boxForSession } from './conversations.ts'
import { readState } from './db.ts'
import type { PrimerState } from '../src/model.ts'
import { fingerprint, fingerprintDiff, fromCodex, loadSession, notesPrint, saveSession, toolUses, type Use } from './session.ts'

type Input = { transcript_path?: string; cwd?: string; session_id?: string; stop_hook_active?: boolean }

/** Tools that change post-its, under any name Pelota's MCP server has. */
const BOARD_TOOL = /^mcp__.*pelota.*__(add_note|update_note|remove_note)$/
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
  // Codex runs its tools through code, so its transcript can't say what changed: git does.
  const codex = fromCodex(input.transcript_path)
  const uses = codex ? [] : toolUses(input.transcript_path)
  // This turn: the tool calls after the last one looked at.
  const seen = uses.findIndex((u) => u.id === before.seen)
  const turn = uses.slice(seen + 1)
  // Only turns where Claude could have written (the person's own edits aren't its to note).
  const wrote = codex || turn.some((u) => EDIT_TOOLS.has(u.name) || u.name === 'Bash')
  if (!wrote && !before.folder) return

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
  // The next turn is compared with now.
  saveSession(id, { box, folder, seen: uses.at(-1)?.id ?? before.seen, fp: fp ?? undefined, notes: notesNow })
  const updated = turn.some((u) => BOARD_TOOL.test(u.name)) || (before.notes !== undefined && before.notes !== notesNow)
  // Already sent back once, nothing written, or the board was updated: let it stop.
  if (input.stop_hook_active || !wrote || updated) return

  const what = new Set(turn.map((u) => edited(u, folder)).filter(Boolean))
  let committed = false
  if (fp && before.fp) {
    const diff = fingerprintDiff(before.fp, fp)
    for (const f of diff.files) what.add(basename(f))
    committed = diff.committed
  }
  const shell = !(fp && before.fp) && turn.some(shellWrites)
  if (!what.size && !committed && !shell) return

  state ??= readState()
  const ref = boxForSession(state, input.cwd ?? process.cwd())
  if (!ref || ref.box.data.missing) return
  const notes = childrenOf(ref.board, ref.box.id).filter((n): n is Extract<StoredNode, { type: 'idea' }> => n.type === 'idea' && !!n.data.text.trim())
  const names = [...what]
  const listed = names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ')
  const files = [listed && `changed ${listed}`, committed && 'made commits', shell && 'ran commands that change files'].filter(Boolean).join(', ')
  const reason = [
    `Before you stop: this turn you ${files}, and the Pelota board "${ref.box.data.title}" wasn't updated. Update its post-its so the next agent can continue: add_note (board "${ref.box.id}") for each decision or next step, update_note for ones that changed, remove_note for ones that are done or wrong. One short point each.`,
    notes.length ? `Its post-its now:\n${notes.map((n) => `- ${n.data.text.trim().replace(/\s+/g, ' ').slice(0, 200)} [id ${n.id}]`).join('\n')}` : 'It has no post-its yet.',
    "If nothing here matters to the next agent (a typo, an experiment you undid), don't add a post-it; just finish.",
  ].join('\n\n')
  process.stdout.write(JSON.stringify({ decision: 'block', reason }))
}

try {
  main()
} catch (e) {
  // Never keep a session from stopping.
  process.stderr.write(`Pelota: ${e instanceof Error ? e.message : String(e)}\n`)
}
