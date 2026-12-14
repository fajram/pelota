// Tidy the selected cards (or boards), like Figma's Tidy up: cards roughly in a row or a column are lined up
// and evenly spaced; anything else is packed into masonry columns where the selection is, in
// reading order, and cards of different kinds are grouped, a band per kind (byKind).
// Pure: takes rectangles, returns new top-left corners.

export type Rect = { id: string; x: number; y: number; w: number; h: number }

export const TIDY_GAP = 16
/** Between boards on the canvas: they're bigger, so they get more room. */
export const BOARD_GAP = 40

/** A card as Tidy and Stack see it: its kind decides its group. */
type Card = { type: string; data: { kind?: string; guide?: boolean } }

/** New positions for `cards` (at least two), by id, `gap` apart. Cards that come with their kind are grouped by it. */
export function tidy(cards: (Rect & Partial<Card>)[], gap = TIDY_GAP): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const left = Math.min(...cards.map((c) => c.x))
  const top = Math.min(...cards.map((c) => c.y))
  const right = Math.max(...cards.map((c) => c.x + c.w))
  const minW = Math.min(...cards.map((c) => c.w))
  const minH = Math.min(...cards.map((c) => c.h))
  const colW = Math.max(...cards.map((c) => c.w))
  const cols = Math.round((right - left + gap) / (colW + gap))
  const mixed = mixedKinds(cards)
  // Already tidied into columns: leave them, so pressing Tidy again changes nothing.
  const packed = mixed ? null : masonryAsIs(cards, left, top, cols, undefined, gap)
  if (packed) return packed

  // A row: their tops lie within half the shortest card of each other.
  if (Math.max(...cards.map((c) => c.y)) - top < minH / 2) {
    let x = left
    for (const c of [...cards].sort((a, b) => a.x - b.x)) {
      out.set(c.id, { x, y: top })
      x += c.w + gap
    }
    return out
  }
  // A column: their left edges lie within half the narrowest card of each other.
  if (Math.max(...cards.map((c) => c.x)) - left < minW / 2) {
    let y = top
    for (const c of [...cards].sort((a, b) => a.y - b.y)) {
      out.set(c.id, { x: left, y })
      y += c.h + gap
    }
    return out
  }

  // Different kinds of card: like with like, a band per kind, in the width the selection spans now
  if (mixed) return byKind(cards as (Rect & Card)[], left, top, right - left, gap).at
  // Masonry, as many columns as fit the width the selection spans now, so it stays about where it was.
  return pack(cards, left, top, cols, undefined, gap)
}

const isGuide = (n: Card) => n.type === 'file' && !!n.data.guide
/** Tidy's groups, in the order they're laid out: what's read first at the top, saved conversations last. */
const KINDS: ((n: Card) => boolean)[] = [
  (n) => n.type === 'idea',
  (n) => n.type === 'file' && !n.data.guide && (n.data.kind === 'text' || n.data.kind === 'other'),
  (n) => n.type === 'drawing' || (n.type === 'file' && n.data.kind === 'image'),
  (n) => n.type === 'source',
  (n) => n.type === 'file' && n.data.kind === 'conversation',
]
/** A card's group: 'guide', its place in KINDS, or undefined for what Tidy doesn't group (boards, headings). */
const kindOf = (n: Partial<Card>) => {
  if (!n.type || !n.data) return undefined
  if (isGuide(n as Card)) return 'guide'
  const k = KINDS.findIndex((is) => is(n as Card))
  return k < 0 ? undefined : k
}
/** Whether every card has a kind Tidy groups by, and they aren't all one kind. */
export function mixedKinds(cards: Partial<Card>[]): boolean {
  const kinds = cards.map(kindOf)
  return kinds.every((k) => k !== undefined) && new Set(kinds).size > 1
}

/**
 * Like with like: a band of masonry columns per kind of card (KINDS), each in its own reading order
 * and as many columns as fit `span`, one band under the other, two gaps apart. AGENTS.md sits at the
 * top left with the first band beside it, when there's room for a column there. Cards in `avoid`
 * (pinned ones, which stay) are stepped over.
 */
export function byKind<T extends Rect & Card>(cards: T[], left: number, top: number, span: number, gap = TIDY_GAP, avoid: Omit<Rect, 'id'>[] = []) {
  const at = new Map<string, { x: number; y: number }>()
  const guide = cards.find(isGuide)
  const bands = KINDS.map((is) => cards.filter((c) => c !== guide && is(c))).filter((b) => b.length)
  let y = top
  let right = left
  const lay = (band: T[], x: number, width: number) => {
    const colW = Math.max(...band.map((c) => c.w))
    const placed = pack(band, x, y, Math.max(1, Math.floor((width + gap) / (colW + gap))), undefined, gap, avoid)
    let bottom = y
    for (const c of band) {
      const p = placed.get(c.id)!
      at.set(c.id, p)
      bottom = Math.max(bottom, p.y + c.h)
      right = Math.max(right, p.x + c.w)
    }
    return bottom
  }
  if (guide) {
    at.set(guide.id, { x: left, y: top })
    right = left + guide.w
    let bottom = top + guide.h
    const beside = span - guide.w - gap
    const first = bands[0]
    if (first && beside >= Math.max(...first.map((c) => c.w))) bottom = Math.max(bottom, lay(bands.shift()!, left + guide.w + gap, beside))
    y = bottom + gap * 2
  }
  for (const band of bands) y = lay(band, left, span) + gap * 2
  return { at, right, bottom: cards.length ? y - gap * 2 : top }
}

/** The cards' own positions if they already are a masonry of `cols` columns from (left, top), else null. */
function masonryAsIs(cards: Rect[], left: number, top: number, cols: number, first?: string, gap = TIDY_GAP, avoid: Omit<Rect, 'id'>[] = []) {
  const placed = [...cards].sort((a, b) => a.y - b.y || a.x - b.x)
  if (first && placed[0]!.id !== first) return null
  const same = masonry(placed, left, top, cols, gap, avoid)
  return cards.every((c) => same.get(c.id)!.x === c.x && same.get(c.id)!.y === c.y) ? same : null
}

/**
 * Masonry for `cards` in reading order (`first` leading, if given), unless they already are one:
 * then where they are, so tidying twice changes nothing. (Masonry places each card no higher than
 * the one before, leftmost first, so sorting by top then left gives back its order.)
 */
export function pack(cards: Rect[], left: number, top: number, cols: number, first?: string, gap = TIDY_GAP, avoid: Omit<Rect, 'id'>[] = []): Map<string, { x: number; y: number }> {
  const same = masonryAsIs(cards, left, top, cols, first, gap, avoid)
  if (same) return same
  const order = readingOrder(cards)
  const at = order.findIndex((c) => c.id === first)
  if (at > 0) order.unshift(...order.splice(at, 1))
  return masonry(order, left, top, cols, gap, avoid)
}

/** Top to bottom, then left to right: cards whose tops are within half the shortest card share a row. */
export function readingOrder<T extends Rect>(cards: T[]): T[] {
  const minH = Math.min(...cards.map((c) => c.h))
  const rows: T[][] = []
  for (const c of [...cards].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1)
    if (row && c.y - row[0]!.y < minH / 2) row.push(c)
    else rows.push([c])
  }
  return rows.flatMap((r) => r.sort((a, b) => a.x - b.x))
}

/**
 * Masonry: each card in turn goes to the shortest column (leftmost first), columns as wide as the
 * widest card, from (left, top). Used by Tidy and by agents' arrange_board.
 */
export function masonry(order: Rect[], left: number, top: number, cols: number, gap = TIDY_GAP, avoid: Omit<Rect, 'id'>[] = []): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const n = Math.max(1, Math.min(order.length, cols))
  const colW = Math.max(...order.map((c) => c.w))
  const heights = Array<number>(n).fill(top)
  for (const c of order) {
    // Cards that stay where they are (pinned ones) are stepped over: the column goes on below them
    for (let moved = true; moved; ) {
      moved = false
      const col = heights.indexOf(Math.min(...heights))
      const x = left + col * (colW + gap)
      const hit = avoid.find((a) => x < a.x + a.w + gap && a.x < x + c.w + gap && heights[col]! < a.y + a.h + gap && a.y < heights[col]! + c.h + gap)
      if (hit) {
        heights[col] = hit.y + hit.h + gap
        moved = true
      }
    }
    const col = heights.indexOf(Math.min(...heights))
    out.set(c.id, { x: left + col * (colW + gap), y: heights[col]! })
    heights[col]! += c.h + gap
  }
  return out
}

// ---------- Stack: a stack per kind of card ----------

/** What each stack holds, in the order stacks are laid out. AGENTS.md stays on its own. */
export const STACKS: [string, (n: Card) => boolean][] = [
  ['AGENTS.md', (n) => n.type === 'file' && !!n.data.guide],
  ['post-its', (n) => n.type === 'idea'],
  ['conversations', (n) => n.type === 'file' && n.data.kind === 'conversation'],
  ['files', (n) => n.type === 'file' && (n.data.kind === 'text' || n.data.kind === 'other')],
  ['images and sketches', (n) => n.type === 'drawing' || (n.type === 'file' && n.data.kind === 'image')],
  ['links and MCP servers', (n) => n.type === 'source'],
]
/** How far a messy pile of post-its spreads, each card's step in a neat stack, and how many a stack holds. */
const SPREAD = 36
const DECK = 6
const PER_STACK = 10
/** Where each post-it lands in a messy pile, as if dropped by hand: never two in a row alike. */
const SCATTER = [
  [14, 12], [30, 2], [2, 26], [34, 30], [8, 0], [24, 34], [0, 10], [36, 16], [18, 28], [6, 36], [28, 20], [12, 4],
]

/**
 * Stack cards, one stack per kind (STACKS): post-its in a messy pile (each a little off), the
 * rest in neat stacks, each card a step further down and right (later ones on top), every card's
 * edge showing: past 10, another stack of the same kind starts beside it. Stacks go left to right
 * from (left, top), wrapping before `right`. Cards of no kind (headings) are left out.
 */
export function stack<T extends Rect & Card>(cards: T[], left: number, top: number, right: number, gap = TIDY_GAP) {
  const groups = STACKS.map(([kind]) => ({ kind, cards: [] as T[] }))
  for (const n of cards) groups[STACKS.findIndex(([, is]) => is(n))]?.cards.push(n)
  const made = groups.filter((g) => g.cards.length)
  const at = new Map<string, { x: number; y: number }>()
  let x = left
  let y = top
  let rowH = 0
  let maxX = left
  for (const g of made) {
    const messy = g.kind === 'post-its'
    // A messy pile takes them all; a neat stack holds 10, then the next starts beside it
    const runs: T[][] = []
    for (let i = 0; i < g.cards.length; i += messy ? g.cards.length : PER_STACK) runs.push(g.cards.slice(i, i + (messy ? g.cards.length : PER_STACK)))
    for (const run of runs) {
      const extra = messy ? SPREAD : (run.length - 1) * DECK
      const w = Math.max(...run.map((n) => n.w)) + extra
      const h = Math.max(...run.map((n) => n.h)) + extra
      if (x > left && x + w > right) {
        x = left
        y += rowH + gap * 2
        rowH = 0
      }
      run.forEach((n, i) => {
        const [sx, sy] = SCATTER[i % SCATTER.length]!
        const off = messy ? { x: sx!, y: sy! } : { x: i * DECK, y: i * DECK }
        at.set(n.id, { x: x + off.x, y: y + off.y })
      })
      maxX = Math.max(maxX, x + w)
      x += w + gap * 2
      rowH = Math.max(rowH, h)
    }
  }
  return { at, stacks: made.map((g) => ({ kind: g.kind, count: g.cards.length })), right: maxX, bottom: y + rowH }
}
