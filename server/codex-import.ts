// Run after a Codex session that Pelota opened: save its conversation into the box.
//   node codex-import.ts <box id> <started-at ms>
import { importCodex } from './conversations.ts'
import { readState } from './db.ts'
import { findBox } from './ops.ts'
import { endSessionsIn } from './session.ts'

const [box, since] = process.argv.slice(2)
try {
  if (box) {
    const n = importCodex(box, Number(since) || Date.now() - 60_000)
    if (n) process.stdout.write(`Pelota saved this conversation to the box.\n`)
    const folder = findBox(readState(), box)?.box.data.folder
    if (folder) endSessionsIn(folder, 'Codex')
  }
} catch (e) {
  process.stderr.write(`Pelota: couldn't save the conversation: ${e instanceof Error ? e.message : String(e)}\n`)
}
