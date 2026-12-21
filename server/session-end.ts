// Claude Code SessionEnd hook: save the conversation into its Pelota box as a Markdown file.
// Reads the hook input (JSON with transcript_path, cwd, session_id) on stdin.
import { readFileSync, statSync } from 'node:fs'
import { readState } from './db.ts'
import { boxForSession, claudeTurns, saveConversation } from './conversations.ts'
import { endSession } from './session.ts'

try {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}') as { transcript_path?: string; cwd?: string; session_id?: string }
  // No longer working in the folder: the next session isn't told its files are someone else's
  if (input.session_id) endSession(input.session_id)
  const ref = input.transcript_path ? boxForSession(readState(), input.cwd ?? process.cwd()) : null
  if (ref && input.transcript_path) {
    const started = new Date(statSync(input.transcript_path).birthtimeMs || Date.now())
    saveConversation(ref.box.id, 'Claude Code', input.session_id ?? input.transcript_path, started, claudeTurns(input.transcript_path))
  }
} catch (e) {
  // Never get in the way of ending a session.
  process.stderr.write(`Pelota: couldn't save the conversation: ${e instanceof Error ? e.message : String(e)}\n`)
}
