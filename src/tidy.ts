// Tidy the selected cards (or boards), like Figma's Tidy up: cards roughly in a row or a column are lined up
// and evenly spaced; anything else is packed into masonry columns where the selection is, in
// reading order. Pure: takes rectangles, returns new top-left corners.

export type Rect = { id: string; x: number; y: number; w: number; h: number }

export const TIDY_GAP = 16
/** Between boards on the canvas: they're bigger, so they get more room. */
export const BOARD_GAP = 40

/** New positions for `cards` (at least two), by id, `gap` apart. */
export function tidy(cards: Rect[], gap = TIDY_GAP): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const left = Math.min(...cards.map((c) => c.x))
  const top = Math.min(...cards.map((c) => c.y))
  const right = Math.max(...cards.map((c) => c.x + c.w))
  const minW = Math.min(...cards.map((c) => c.w))
  const minH = Math.min(...cards.map((c) => c.h))
  const colW = Math.max(...cards.map((c) => c.w))
  const cols = Math.round((right - left + gap) / (colW + gap))
  // Already tidied into columns: leave them, so pressing Tidy again changes nothing.
  const packed = masonryAsIs(cards, left, top, cols, undefined, gap)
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

  // Masonry, as many columns as fit the width the selection spans now, so it stays about where it was.
  return pack(cards, left, top, cols, undefined, gap)
}

/** The cards' own positions if they already are a masonry of `cols` columns from (left, top), else null. */
function masonryAsIs(cards: Rect[], left: number, top: number, cols: number, first?: string, gap = TIDY_GAP) {
  const placed = [...cards].sort((a, b) => a.y - b.y || a.x - b.x)
  if (first && placed[0]!.id !== first) return null
  const same = masonry(placed, left, top, cols, gap)
  return cards.every((c) => same.get(c.id)!.x === c.x && same.get(c.id)!.y === c.y) ? same : null
}

/**
 * Masonry for `cards` in reading order (`first` leading, if given), unless they already are one:
 * then where they are, so tidying twice changes nothing. (Masonry places each card no higher than
 * the one before, leftmost first, so sorting by top then left gives back its order.)
 */
export function pack(cards: Rect[], left: number, top: number, cols: number, first?: string, gap = TIDY_GAP): Map<string, { x: number; y: number }> {
  const same = masonryAsIs(cards, left, top, cols, first, gap)
  if (same) return same
  const order = readingOrder(cards)
  const at = order.findIndex((c) => c.id === first)
  if (at > 0) order.unshift(...order.splice(at, 1))
  return masonry(order, left, top, cols, gap)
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
export function masonry(order: Rect[], left: number, top: number, cols: number, gap = TIDY_GAP): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const n = Math.max(1, Math.min(order.length, cols))
  const colW = Math.max(...order.map((c) => c.w))
  const heights = Array<number>(n).fill(top)
  for (const c of order) {
    const col = heights.indexOf(Math.min(...heights))
    out.set(c.id, { x: left + col * (colW + gap), y: heights[col]! })
    heights[col]! += c.h + gap
  }
  return out
}
