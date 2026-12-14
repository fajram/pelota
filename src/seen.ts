// What changed since you last looked: what each card said when you last saw its board, per
// board, in localStorage. By content, not time, so agents, git and Finder all count.
import type { AppNode } from './types'

/** boxId → cardId → what the card said when last seen. */
export type Seen = Record<string, Record<string, string>>

const KEY = 'pelota-seen'

// A local shortcut back to a card, independent of whether its changes were cleared.
export function rememberCard(box: string, id: string) {
  try {
    localStorage.setItem(`pelota.lastCard.${box}`, id)
  } catch {
    // Storage is optional.
  }
}

export function lastCard(box: string) {
  try {
    return localStorage.getItem(`pelota.lastCard.${box}`)
  } catch {
    return null
  }
}

export function previousNote(box: Seen[string] | undefined, card: AppNode) {
  const sig = box?.[card.id]
  return card.type === 'idea' && typeof sig === 'string' && sig.startsWith('i:') && isChanged(box, card) ? sig.slice(2) : null
}

/** What a card says, for comparing; null for an empty post-it. */
export function sigOf(n: AppNode): string | null {
  switch (n.type) {
    case 'idea':
      return n.data.text.trim() ? `i:${n.data.text.trim()}` : null
    case 'file':
      return `f:${n.data.name}:${n.data.size ?? ''}:${n.data.preview ?? ''}:${n.data.diagram ?? ''}`
    case 'drawing':
      return `d:${n.data.paths.length}:${n.data.paths.at(-1) ?? ''}`
    case 'source':
      return `s:${JSON.stringify(n.data)}`
    default:
      return null
  }
}

export function loadSeen(): Seen {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    return s && typeof s === 'object' && !Array.isArray(s) ? (s as Seen) : {}
  } catch {
    return {}
  }
}

export function saveSeen(seen: Seen) {
  try {
    localStorage.setItem(KEY, JSON.stringify(seen))
  } catch {
    // storage full or off: marks don't persist
  }
}

const cardsOf = (nodes: AppNode[], boxId: string) => nodes.filter((n) => n.parentId === boxId)

/** Everything on a board as it is now. */
export function snapshot(nodes: AppNode[], boxId: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of cardsOf(nodes, boxId)) {
    const sig = sigOf(n)
    if (sig !== null) out[n.id] = sig
  }
  return out
}

/** A card is new or different since its board (`box`) was last seen. */
export function isChanged(box: Record<string, string> | undefined, n: AppNode): boolean {
  if (!box) return false
  const sig = sigOf(n)
  return sig !== null && box[n.id] !== sig
}

/** A board's cards added, changed and removed since it was last seen. */
export function changesIn(seen: Seen, nodes: AppNode[], boxId: string): { added: number; changed: number; removed: number } {
  const box = seen[boxId]
  if (!box) return { added: 0, changed: 0, removed: 0 }
  const cards = cardsOf(nodes, boxId)
  const ids = new Set(cards.map((n) => n.id))
  let added = 0
  let changed = 0
  for (const n of cards) {
    if (!isChanged(box, n)) continue
    if (n.id in box) changed++
    else added++
  }
  return { added, changed, removed: Object.keys(box).filter((id) => !ids.has(id)).length }
}
