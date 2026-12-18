// Line hints belong to this Mac, never the note or board layout. Keep only
// fingerprints so the cache doesn't become another copy of project source.
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { postItRefs } from '../src/codeRefs.ts'

export function projectFile(root: string, name: string) {
  try {
    const target = realpathSync(resolve(root, name))
    const rel = relative(root, target)
    if (rel !== '..' && !rel.startsWith('..' + sep) && statSync(target).isFile()) return target
  } catch {
    // A missing or unreadable reference stays plain text.
  }
}

const digest = (s: string) => createHash('sha256').update(s).digest('base64url')
export type Anchor = { fileHash: string; lineHash: string; length: number; before?: string; after?: string; unique: boolean; distinctContext: boolean }
export type LineLinks = Record<string, Anchor | null>
export const linkKey = (note: string, value: string) => digest(note + '\0' + value)

// Avoid unbounded work on generated files, binaries or a pasted list of links.
function source(path: string) {
  try {
    const st = statSync(path)
    if (st.size > 1024 * 1024) return
    const text = readFileSync(path, 'utf8')
    if (text.includes('\0') || text.includes('\uFFFD')) return
    const lines = text.split(/\r\n?|\n/, 50001)
    if (lines.length <= 50000) return { modified: Math.floor(st.mtimeMs), fileHash: digest(text), lines: lines.map(s => s.trim()) }
  } catch {
    // The file may have disappeared between validation and the read.
  }
}

const neighbor = (line?: string) => line ? digest(line) : undefined

function capture(src: ReturnType<typeof source>, line: number, latest: number): Anchor | null {
  if (!src || src.modified > latest) return null
  const i = line - 1
  const { fileHash, lines } = src
  const text = lines[i]
  if (!text) return null
  const unique = lines.indexOf(text) === lines.lastIndexOf(text)
  const distinctContext = unique || !lines.some((s, j) => j !== i && s === text &&
    (!lines[i - 1] || lines[i - 1] === lines[j - 1]) && (!lines[i + 1] || lines[i + 1] === lines[j + 1]))
  return {
    fileHash, lineHash: digest(text), length: text.length,
    before: neighbor(lines[i - 1]), after: neighbor(lines[i + 1]),
    unique, distinctContext,
  }
}

// Capture once, on save. Never replace an existing anchor just because the
// code changed, the board was rearranged or the agent appended an outcome.
export function rememberLines(folder: string, previous: LineLinks = {}) {
  const links: LineLinks = {}
  // One read per distinct file for this save, never on a canvas refresh.
  const files = new Map<string, ReturnType<typeof source>>()
  let budget = 256
  function remember(note: string, text: string, latest = Infinity) {
    if (!/:\d/.test(text)) return
    for (const { file, line, value } of postItRefs(text)) {
      if (!file || !line) continue
      const key = linkKey(note, value)
      if (key in links) continue
      if (key in previous) {
        links[key] = previous[key] ?? null
        continue
      }
      if (budget-- <= 0) continue
      if (!files.has(file)) {
        if (files.size >= 32) continue
        let target
        try { target = projectFile(realpathSync(folder), file) } catch { /* disconnected volume */ }
        files.set(file, target ? source(target) : undefined)
      }
      links[key] = capture(files.get(file), line, latest)
    }
  }
  return { links, remember }
}

export function resolveLine(path: string, line: number, anchor?: Anchor | null): number | undefined {
  if (!anchor) return
  const src = source(path)
  if (!src) return
  if (src.fileHash === anchor.fileHash) return line
  const { lines } = src
  const matches: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!
    if (text.length === anchor.length && digest(text) === anchor.lineHash) matches.push(i)
  }
  // A distinct statement can move on its own. Repeated or very short
  // lines need matching context, even if one is still at the old number.
  if (anchor.unique && matches.length === 1 && /[\w$]{3}/.test(lines[matches[0]!]!)) return matches[0]! + 1
  if (!anchor.distinctContext || (!anchor.before && !anchor.after)) return
  const contextual = matches.filter(i =>
    (!anchor.before || neighbor(lines[i - 1]) === anchor.before) &&
    (!anchor.after || neighbor(lines[i + 1]) === anchor.after))
  if (contextual.length === 1) return contextual[0]! + 1
}
