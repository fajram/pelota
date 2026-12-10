// What changed on a board since an agent's last session there: the SessionStart hook keeps each
// agent's view of the post-its (~/.pelota/seen/<board>.json) and tells the agent what's new,
// changed or gone since, leaving out what the agent itself wrote.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { childrenOf, type BoxRef } from '../src/model.ts'
import { pelotaHome } from './home.ts'

type Seen = { at: string; notes: Record<string, { text: string; by?: string }> }

const MAX_LISTED = 8
const fileOf = (box: string) => join(pelotaHome(), 'seen', `${box.replace(/[^\w.-]/g, '_')}.json`)
const short = (t: string) => {
  const line = t.replace(/\s+/g, ' ').trim()
  return line.length > 120 ? line.slice(0, 120) + '…' : line
}
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** The change summary for `agent` ('' the first time, or when nothing changed), and remember the board as it is now. */
export function sinceLastSession({ board, box }: BoxRef, agent: string, now = new Date()): string {
  const file = fileOf(box.id)
  let all: Record<string, Seen> = {}
  try {
    all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Seen>
  } catch {
    // never seen
  }
  const notes: Seen['notes'] = {}
  for (const n of childrenOf(board, box.id)) if (n.type === 'idea' && n.data.text.trim()) notes[n.id] = { text: n.data.text, by: n.data.by }
  const last = all[agent]
  try {
    mkdirSync(join(pelotaHome(), 'seen'), { recursive: true })
    writeFileSync(file, JSON.stringify({ ...all, [agent]: { at: now.toISOString(), notes } }))
  } catch {
    // can't remember: still report
  }
  if (!last) return ''

  const lines: string[] = []
  const signer = (by?: string) => (by ? by : 'the person')
  for (const [id, n] of Object.entries(notes)) {
    if (n.by === agent) continue
    const was = last.notes[id]
    if (!was) lines.push(`- New, by ${signer(n.by)}: ${short(n.text)} [id ${id}]`)
    else if (was.text !== n.text) lines.push(`- Changed, by ${signer(n.by)}: ${short(n.text)} [id ${id}]`)
  }
  for (const [id, n] of Object.entries(last.notes)) {
    if (!notes[id] && n.by !== agent) lines.push(`- Removed: ${short(n.text)}`)
  }
  if (!lines.length) return ''
  const more = lines.length - MAX_LISTED
  return [
    `## Since your last session here (${when(last.at)})`,
    '',
    ...lines.slice(0, MAX_LISTED),
    ...(more > 0 ? [`- …and ${more} more`] : []),
  ].join('\n')
}
