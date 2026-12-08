// Claude Code SessionStart hook: if the folder Claude is working in is a Primer board's folder,
// load that box (AGENTS.md, post-its, sources) into the session's context.
// Reads the hook input (JSON with `cwd`) on stdin; prints the hook output on stdout.
import { readFileSync } from 'node:fs'
import { allBoxes } from '../src/model.ts'
import { boxMarkdown } from './files.ts'
import { readState } from './db.ts'
import { boxForFolder, findBox } from './ops.ts'

function main() {
  let cwd = process.cwd()
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}') as { cwd?: string }
    if (input.cwd) cwd = input.cwd
  } catch {
    // no input: use the process's folder
  }
  const state = readState()
  // PRIMER_BOX (set when Primer opens Claude Code on a box) wins over the folder link.
  let ref = boxForFolder(state, cwd)
  if (process.env.PRIMER_BOX) {
    try {
      ref = findBox(state, process.env.PRIMER_BOX)
    } catch {
      // the box was deleted; fall back to the folder
    }
  }

  let context: string
  if (ref) {
    context = [
      `This session is for the Primer board "${ref.box.data.title}" (id ${ref.box.id}). Its context is below; follow its AGENTS.md.`,
      `Keep this board current as you work, so the next agent (any tool) can continue: add a post-it (primer add_note, board "${ref.box.id}") for each decision or next step, update ones that changed, and remove ones that are done. Do it before you finish.`,
      '',
      boxMarkdown(state, ref),
    ].join('\n')
  } else {
    const n = allBoxes(state).length
    if (!n) return
    context = `Primer is connected (${n} ${n === 1 ? 'board' : 'boards'}), but no board has ${cwd} as its folder. If the person's work here belongs to a project, suggest /primer:link to link it so its context loads automatically.`
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }))
}

try {
  main()
} catch (e) {
  // Never block a session because Primer couldn't be read.
  process.stderr.write(`Primer: ${e instanceof Error ? e.message : String(e)}\n`)
}
