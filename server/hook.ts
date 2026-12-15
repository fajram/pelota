// SessionStart hook (Claude Code and Codex): if the agent is working in a Pelota board's folder,
// load that box (AGENTS.md, post-its, sources) into the session's context.
// Reads the hook input (JSON with `cwd`) on stdin; prints the hook output on stdout.
import { existsSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { allBoxes, childrenOf, type BoxRef } from '../src/model.ts'
import { boxMarkdown } from './files.ts'
import { readState } from './db.ts'
import { boxForFolder, findBox } from './ops.ts'
import { agentPid, codexCalls, fingerprint, fromCodex, notesPrint, pruneSessions, saveSession, toolUses, workingHere } from './session.ts'
import { selectionGuide } from './selection.ts'
import { codeReferenceGuide } from '../src/codeRefs.ts'
import { sinceLastSession } from './since.ts'

// Claude Code shows about 10,000 characters of hook context inline; more goes to a file.
const BUDGET = 9000

/**
 * The agent loads the guide itself: the session is in the board's folder, and the guide is the file
 * it reads (Codex: AGENTS.md; Claude Code: CLAUDE.md, or a CLAUDE.md with `@AGENTS.md`).
 */
function agentLoadsGuide({ board, box }: BoxRef, cwd: string, codex: boolean): boolean {
  const folder = box.data.folder
  if (!folder || box.data.missing || (cwd !== folder && !cwd.startsWith(folder + sep))) return false
  const guide = childrenOf(board, box.id).find((n) => n.type === 'file' && n.data.guide)
  if (!guide || guide.type !== 'file') return false
  if (guide.data.name === (codex ? 'AGENTS.md' : 'CLAUDE.md')) return true
  if (codex) return false
  const claude = join(folder, 'CLAUDE.md')
  try {
    return existsSync(claude) && /^@\.?\/?AGENTS\.md\b/m.test(readFileSync(claude, 'utf8'))
  } catch {
    return false
  }
}

/** The session's starting point, for the Stop hook. */
function remember(input: { session_id?: string; transcript_path?: string }, box: string, folder: string | undefined) {
  const id = input.session_id ?? input.transcript_path
  if (!id) return
  try {
    pruneSessions()
    let seen: string | undefined
    let calls: number | undefined
    try {
      if (fromCodex(input.transcript_path)) calls = codexCalls(input.transcript_path!)
      else if (input.transcript_path) seen = toolUses(input.transcript_path).at(-1)?.id
    } catch {
      // a new session has no transcript yet
    }
    saveSession(id, { box, folder, seen, calls, agent: fromCodex(input.transcript_path) ? 'Codex' : 'Claude Code', fp: (folder && fingerprint(folder)) || undefined, notes: folder ? notesPrint(folder) : undefined, pid: agentPid() })
  } catch (e) {
    process.stderr.write(`Pelota: ${e instanceof Error ? e.message : String(e)}\n`)
  }
}

function main() {
  let cwd = process.cwd()
  let input: { cwd?: string; session_id?: string; transcript_path?: string } = {}
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}') as typeof input
    if (input.cwd) cwd = input.cwd
  } catch {
    // no input: use the process's folder
  }
  const state = readState()
  // PELOTA_BOX (set when Pelota opens Claude Code on a box) wins over the folder link.
  let ref = boxForFolder(state, cwd)
  if (process.env.PELOTA_BOX) {
    try {
      ref = findBox(state, process.env.PELOTA_BOX)
    } catch {
      // the box was deleted; fall back to the folder
    }
  }

  let context: string
  if (ref) {
    remember(input, ref.box.id, ref.box.data.folder)
    context = [
      `This session is for the Pelota board "${ref.box.data.title}" (id ${ref.box.id}). Its context is below; follow its AGENTS.md.`,
      selectionGuide,
      codeReferenceGuide,
      `Keep this board current as you work, so the next agent (any tool) can continue: check existing post-its first. Skip unchanged points, use update_note on the original id for a revised decision, and add_note only for a new decision or agreed next step. Respect pins, human corrections and headings. When a post-it's step is finished, move it to the board’s Done or Completed section with move_note if present, otherwise archive it (archive_note: it's kept, off the board) and add a follow-up only if agreed: a post-it is one point, never a log of what was done. Do it before you finish a meaningful piece of work; leave the board alone after a question or a trivial change, and keep your own suggestions for next steps in your reply (with no next step agreed, write none: don't note that there isn't one).`,
    ].join('\n')
    const codex = fromCodex(input.transcript_path)
    let since = ''
    try {
      since = sinceLastSession(ref, codex ? 'Codex' : 'Claude Code')
    } catch {
      // only a summary: load the board anyway
    }
    if (since) context += `\n\n${since}`
    try {
      const others = workingHere(ref.box.data.folder, input.session_id ?? input.transcript_path)
      if (others) context += `\n\n${others}`
    } catch {
      // only a notice: load the board anyway
    }
    const loaded = agentLoadsGuide(ref, cwd, codex)
    let board = boxMarkdown(state, ref, { guide: loaded ? 'loaded' : 'inline' })
    // Too big: guide and text files as paths, fewer conversations.
    if (context.length + board.length > BUDGET) board = boxMarkdown(state, ref, { guide: loaded ? 'loaded' : 'path', inlineText: 0, conversations: 3 })
    context += `\n\n${board}`
  } else {
    const n = allBoxes(state).length
    if (!n) return
    context = `Pelota is connected (${n} ${n === 1 ? 'board' : 'boards'}), but no board has ${cwd} as its folder. If the person's work here belongs to a project, offer to link a board to this folder (pelota link_folder, or create_board with folder set) so its context loads automatically; ${fromCodex(input.transcript_path) ? '$pelota-tidy' : '/pelota:tidy'} does this too.`
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }))
}

try {
  main()
} catch (e) {
  // Never block a session because Pelota couldn't be read.
  process.stderr.write(`Pelota: ${e instanceof Error ? e.message : String(e)}\n`)
}
