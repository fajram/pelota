export const newId = () => crypto.randomUUID()

/** Local date as yyyy-MM-dd. */
export const today = () => {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** "Claude Code" → "CC", "Claude (API)" → "CA". */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w.match(/[\p{L}\p{N}]/u)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase()

/** A stable color per agent name (known tools get their brand-ish color). */
export function agentColor(name: string): string {
  const known: Record<string, string> = { 'claude code': '#d97757', claude: '#d97757', 'claude.ai': '#d97757', chatgpt: '#10a37f', codex: '#5468ff', opencode: '#333', cursor: '#888', 'vs code': '#888', you: '#3b82f6' }
  const k = name.trim().toLowerCase()
  if (known[k]) return known[k]
  const palette = ['#8b5cf6', '#0ea5e9', '#f59e0b', '#ec4899', '#14b8a6', '#64748b']
  let h = 0
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return palette[h % palette.length]!
}

/** "just now", "5m ago", "3h ago", "Dec 6". */
export function ago(at: string): string {
  const s = (Date.now() - new Date(at).getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/** Last part of a path: "/Users/me/code/site" → "site". */
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** A saved conversation's title: when it happened. */
export const conversationTitle = (at?: string) =>
  at ? `Conversation — ${new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Conversation'

const SAMPLE_TIP_KEY = 'pelota.sampleTipClosed'
/** The sample board's banner was closed: it stays closed. */
export const sampleTipClosed = () => localStorage.getItem(SAMPLE_TIP_KEY) === '1'
export const closeSampleTip = () => localStorage.setItem(SAMPLE_TIP_KEY, '1')

const START_TIP_KEY = 'pelota.startTipDone'
/** The banner on a new board is over: closed, or an agent has been opened once. */
export const startTipDone = () => localStorage.getItem(START_TIP_KEY) === '1'
export const endStartTip = () => localStorage.setItem(START_TIP_KEY, '1')

const KEPT_KEY = 'primer-kept-in-home'
export const keptInHome = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEPT_KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}
/** The person chose to keep this board in ~/Pelota: stop asking for its project folder. */
export const keepInHome = (id: string) => localStorage.setItem(KEPT_KEY, JSON.stringify([...new Set([...keptInHome(), id])].slice(-500)))

/** A signature as cards show it, short to save room: "Claude Code" is just "Claude". */
export const shortAgent = (name: string) => (name.toLowerCase() === 'claude code' ? 'Claude' : name)
