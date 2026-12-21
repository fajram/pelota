// Save agent conversations into their box as readable Markdown files.
//
//   Claude Code: the plugin's SessionEnd hook runs `pelota-session-end.mjs`, which reads the
//   session transcript (JSONL) and saves it.
//   Codex: when Pelota opens Codex on a box, the Terminal script runs
//   `pelota-codex-import.mjs <box> <started-at>` after Codex exits; it finds the session file(s)
//   Codex wrote in ~/.codex/sessions and saves them.
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { sessionKey, type BoxRef, type PrimerState } from '../src/model.ts'
import { canvasIndex, mutate, readState } from './db.ts'
import { archivedSession, ignoreInBoard, pathOfCard } from './folders.ts'
import { putFile } from './files.ts'
import { boxForFolder, findBox } from './ops.ts'

type Turn = { who: 'You' | string; text: string }
const MAX_CHARS = 400_000
const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** The box a session belongs to: PELOTA_BOX if set (Pelota opened it), else the folder's. */
export function boxForSession(state: PrimerState, cwd: string): BoxRef | null {
  if (process.env.PELOTA_BOX) {
    try {
      return findBox(state, process.env.PELOTA_BOX)
    } catch {
      // deleted box: fall back to the folder
    }
  }
  return boxForFolder(state, cwd)
}

export const jsonLines = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as Record<string, unknown>] : []
      } catch {
        return []
      }
    })

type Part = { type?: string; text?: string; name?: string; input?: Record<string, unknown> }

/** Claude Code transcript → turns: what you said, what Claude said, and a line per tool it used. */
export function claudeTurns(file: string): Turn[] {
  const turns: Turn[] = []
  for (const line of jsonLines(file)) {
    if (line.isSidechain || line.isMeta) continue
    const msg = line.message as { role?: string; content?: string | Part[] } | undefined
    if (!msg || (line.type !== 'user' && line.type !== 'assistant')) continue
    if (line.type === 'user') {
      const text = typeof msg.content === 'string' ? msg.content : (msg.content ?? []).filter((p) => p.type === 'text').map((p) => p.text).join('\n')
      // Skip tool results and command plumbing.
      if (text.trim() && !/^<(command-|local-command|system-reminder)/.test(text.trim())) turns.push({ who: 'You', text: text.trim() })
      continue
    }
    for (const p of Array.isArray(msg.content) ? msg.content : []) {
      if (p.type === 'text' && p.text?.trim()) turns.push({ who: 'Claude Code', text: p.text.trim() })
      else if (p.type === 'tool_use') {
        const detail = p.input?.file_path ?? p.input?.command ?? p.input?.path ?? p.input?.pattern ?? ''
        turns.push({ who: 'tool', text: `${p.name}${detail ? `: ${String(detail).slice(0, 160)}` : ''}` })
      }
    }
  }
  return turns
}

/** Codex session file → turns (defensive: Codex's format may change). Also returns its cwd. */
export function codexTurns(file: string): { cwd?: string; turns: Turn[] } {
  let cwd: string | undefined
  const turns: Turn[] = []
  for (const line of jsonLines(file)) {
    const p = (line.payload ?? line) as Record<string, unknown>
    if (typeof p.cwd === 'string') cwd ??= p.cwd
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const text = (Array.isArray(p.content) ? (p.content as Part[]) : [])
        .filter((c) => typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
        .trim()
      // Skip the instructions Codex injects as user messages.
      if (!text || /^<(user_instructions|environment_context|INSTRUCTIONS)/i.test(text) || text.startsWith('# AGENTS.md instructions')) continue
      turns.push({ who: p.role === 'user' ? 'You' : 'Codex', text })
    } else if (p.type === 'function_call' && typeof p.name === 'string') {
      let detail = ''
      try {
        const args = JSON.parse(String(p.arguments ?? '{}')) as { command?: string[] | string }
        detail = Array.isArray(args.command) ? args.command.join(' ') : (args.command ?? '')
      } catch {
        // keep just the name
      }
      turns.push({ who: 'tool', text: `${p.name}${detail ? `: ${detail.slice(0, 160)}` : ''}` })
    }
  }
  return { cwd, turns }
}

/** Turns → a Markdown file. Consecutive tool lines fold into one. */
export function toMarkdown(agent: string, started: Date, turns: Turn[]): string {
  const out = [`# ${agent} — ${started.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`, '']
  let tools: string[] = []
  const flushTools = () => {
    if (tools.length) out.push(`> ${agent} used ${tools.length === 1 ? 'a tool' : `${tools.length} tools`}: ${tools.join(' · ')}`, '')
    tools = []
  }
  for (const t of turns) {
    if (t.who === 'tool') {
      tools.push(t.text)
      continue
    }
    flushTools()
    out.push(`**${t.who}:** ${t.text}`, '')
  }
  flushTools()
  const md = out.join('\n')
  return md.length > MAX_CHARS ? `${md.slice(0, MAX_CHARS)}\n\n… (cut: the conversation was very long)\n` : md
}

const fileName = (agent: string, at: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${agent} ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.md`
}

/** Save (or update, for a resumed session) a conversation file in a box. */
export function saveConversation(boxId: string, agent: string, from: string, started: Date, turns: Turn[]) {
  const session = sessionKey(from)
  if (!turns.some((t) => t.who === 'You')) return null // nothing the person said: not worth a file
  const md = toMarkdown(agent, started, turns)
  // The person archived this session's conversation: it isn't saved onto the board again.
  const canvas = canvasIndex().canvases.find(c => c.boxes.some(b => b.id === boxId))
  if (!canvas || canvas.archived) return null
  const state = readState(canvas.id)
  if (archivedSession(findBox(state, boxId).box.data.folder, session)) return null
  // Already saved as it is (Pelota catching up after a restart): leave the file and card alone.
  const saved = findBox(state, boxId).board.nodes.find((n) => n.type === 'file' && n.data.session === session)
  const path = saved && pathOfCard(state, saved.id)
  try {
    if (path && readFileSync(path, 'utf8') === md) return null
  } catch {
    // not written yet, or gone: write it
  }
  // Kept out of git, whatever happened to the board's .gitignore since the folder was made
  ignoreInBoard(findBox(state, boxId).box.data.folder, 'conversations/')
  return mutate((s) => putFile(s, boxId, { name: fileName(agent, started), kind: 'conversation', by: agent, session }, md), canvas.id).result
}

/** Save the Codex sessions written since `since` (ms) in `folder` (where Pelota opened Codex). */
export function importCodex(boxId: string, since: number, folder = process.cwd()) {
  const root = join(homedir(), '.codex', 'sessions')
  const found: string[] = []
  const walk = (dir: string, depth: number) => {
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(dir, e)
      if (depth < 3) walk(p, depth + 1)
      else if (e.endsWith('.jsonl')) {
        try {
          if (statSync(p).mtimeMs >= since) found.push(p)
        } catch {
          // vanished
        }
      }
    }
  }
  walk(root, 0)
  const state = readState()
  const ref = findBox(state, boxId)
  let saved = 0
  for (const file of found) {
    const { cwd, turns } = codexTurns(file)
    if (cwd && folder && real(cwd) !== real(folder)) continue // another Codex session, elsewhere
    const started = new Date(statSync(file).birthtimeMs || since) // as the server names it (saveCodexSession)
    if (saveConversation(ref.box.id, 'Codex', file, started, turns)) saved++
  }
  return saved
}

const lastSaved = new Map<string, string>()
/**
 * Save one Codex session file to the board whose folder it ran in, if any. The Pelota server calls
 * this as Codex writes (`watchCodex` in watch.ts), so a session is saved even when its Terminal
 * window is closed and the importer that runs after Codex never gets to. Skips unchanged ones.
 */
export function saveCodexSession(file: string): boolean {
  const { cwd, turns } = codexTurns(file)
  if (!cwd) return false
  const entries = canvasIndex().canvases.flatMap(c => c.boxes.map(b => ({ canvas: c, folder: b.folder })))
  entries.sort((a, b) => b.folder.length - a.folder.length)
  const owner = (dir: string) => entries.find(e => dir === e.folder || dir.startsWith(e.folder + '/'))?.canvas
  const canvas = owner(real(cwd)) ?? owner(cwd)
  if (!canvas || canvas.archived) return false
  const state = readState(canvas.id)
  const ref = boxForFolder(state, real(cwd)) ?? boxForFolder(state, cwd)
  if (!ref || ref.box.data.missing) return false
  const key = JSON.stringify(turns)
  if (lastSaved.get(file) === key) return false
  let started: Date
  try {
    started = new Date(statSync(file).birthtimeMs || Date.now())
  } catch {
    return false
  }
  const saved = !!saveConversation(ref.box.id, 'Codex', file, started, turns)
  if (saved) lastSaved.set(file, key)
  return saved
}

