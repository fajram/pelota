// Where agent-added cards go inside a board: the first free slot in its grid.
import { childrenOf, type Board, type StoredNode } from '../src/model.ts'

const PAD = 24
const HEADER = 64

/** Post-its are squares, like FigJam's. Keep in step with NOTE_SIZE in src/store.ts. */
export const NOTE = 160
export const estimateSize = (n: StoredNode) => {
  if (n.type === 'source') return { w: 200, h: 58 }
  if (n.type === 'idea') return { w: NOTE, h: NOTE }
  if (n.type === 'file' || n.type === 'drawing') return { w: n.width ?? 200, h: n.height ?? 132 }
  return { w: n.width ?? 420, h: n.height ?? 260 }
}

/** First free slot in the box's grid; grows the box if it's full. */
export function place(board: Board, boxId: string, node: StoredNode): StoredNode {
  const box = board.nodes.find((n) => n.id === boxId)!
  const size = estimateSize(node)
  const cell = NOTE + 16
  const cols = Math.max(1, Math.floor(((box.width ?? 420) - PAD) / cell))
  const taken = childrenOf(board, boxId).map((c) => ({ ...c.position, ...estimateSize(c) }))
  const free = (x: number, y: number) =>
    !taken.some((t) => x < t.x + t.w + 12 && t.x < x + size.w + 12 && y < t.y + t.h + 12 && t.y < y + size.h + 12)
  let position = { x: PAD, y: HEADER }
  search: for (let row = 0; row < 200; row++) {
    for (let col = 0; col < cols; col++) {
      const p = { x: PAD + col * cell, y: HEADER + row * 44 }
      if (free(p.x, p.y)) {
        position = p
        break search
      }
    }
  }
  box.width = Math.max(box.width ?? 420, position.x + size.w + PAD)
  box.height = Math.max(box.height ?? 260, position.y + size.h + PAD)
  return { ...node, parentId: boxId, position }
}

const GAP = 16
const MIN_W = 420
const MIN_H = 260

/**
 * Tidy up, like Figma's: lay a board's cards out in an even grid, keeping their reading order
 * (top to bottom, then left to right) with AGENTS.md first. Columns fit the board's width; each
 * column is as wide as its widest card and each row as tall as its tallest. The board grows to fit
 * and its height fits them. Returns how many cards moved.
 */
export function arrange(board: Board, boxId: string): number {
  const box = board.nodes.find((n) => n.id === boxId)!
  const cards = childrenOf(board, boxId)
  if (!cards.length) return 0
  const size = (n: StoredNode) => estimateSize(n)
  // Reading order: cards whose tops are within half a post-it of each other share a row.
  const byY = [...cards].sort((a, b) => a.position.y - b.position.y)
  const rows: StoredNode[][] = []
  for (const n of byY) {
    const row = rows.at(-1)
    if (row && n.position.y - row[0]!.position.y < NOTE / 2) row.push(n)
    else rows.push([n])
  }
  const order = rows.flatMap((r) => r.sort((a, b) => a.position.x - b.position.x))
  const guide = order.findIndex((n) => n.type === 'file' && n.data.guide)
  if (guide > 0) order.unshift(...order.splice(guide, 1))

  // As many columns as fit the board's inner width (at least one).
  const inner = (box.width ?? 420) - PAD * 2
  const widths = (cols: number) => {
    const w = Array<number>(cols).fill(0)
    order.forEach((n, i) => (w[i % cols] = Math.max(w[i % cols]!, size(n).w)))
    return w
  }
  let cols = order.length
  while (cols > 1 && widths(cols).reduce((a, b) => a + b, 0) + GAP * (cols - 1) > inner) cols--
  const colW = widths(cols)
  const colX = colW.map((_, c) => PAD + colW.slice(0, c).reduce((a, b) => a + b + GAP, 0))

  let moved = 0
  let y = HEADER
  for (let r = 0; r * cols < order.length; r++) {
    const row = order.slice(r * cols, r * cols + cols)
    row.forEach((n, c) => {
      const p = { x: colX[c]!, y }
      if (n.position.x !== p.x || n.position.y !== p.y) moved++
      n.position = p
    })
    y += Math.max(...row.map((n) => size(n).h)) + GAP
  }
  // Asked for by the person, so the board may shrink to its cards' height (it keeps its width).
  box.width = Math.max(box.width ?? 420, colX.at(-1)! + colW.at(-1)! + PAD)
  box.height = Math.max(MIN_H, y - GAP + PAD)
  return moved
}

/** Where each post-it lands in a messy pile, as if dropped by hand: never two in a row alike. */
const SCATTER = [
  [14, 12], [30, 2], [2, 26], [34, 30], [8, 0], [24, 34], [0, 10], [36, 16], [18, 28], [6, 36], [28, 20], [12, 4],
]

/** What each pile holds, in the order piles are laid out. AGENTS.md stays on its own. */
const PILES: [string, (n: StoredNode) => boolean][] = [
  ['AGENTS.md', (n) => n.type === 'file' && !!n.data.guide],
  ['post-its', (n) => n.type === 'idea'],
  ['conversations', (n) => n.type === 'file' && n.data.kind === 'conversation'],
  ['files', (n) => n.type === 'file' && (n.data.kind === 'text' || n.data.kind === 'other')],
  ['images and sketches', (n) => n.type === 'drawing' || (n.type === 'file' && n.data.kind === 'image')],
  ['links and MCP servers', (n) => n.type === 'source'],
]
const SPREAD = 36
const DECK = 6

/**
 * Consolidate a board into piles, one per kind of card: post-its in a messy pile (each a little
 * off), conversations, files, images and
 * sketches, and links in neat decks, AGENTS.md on its own first. Piles go left to right and wrap
 * at the board's width; the board then fits them snugly. Returns the piles made (kind and count).
 */
export function pile(board: Board, boxId: string): { kind: string; count: number }[] {
  const box = board.nodes.find((n) => n.id === boxId)!
  const cards = childrenOf(board, boxId)
  // Each card goes in the first pile that takes it (so AGENTS.md isn't also a file).
  const piles = PILES.map(([kind]) => ({ kind, cards: [] as StoredNode[] }))
  for (const n of cards) piles[PILES.findIndex(([, is]) => is(n))]?.cards.push(n)
  const made = piles.filter((p) => p.cards.length)
  const inner = (box.width ?? 420) - PAD
  let x = PAD
  let y = HEADER
  let rowH = 0
  let right = 0
  for (const p of made) {
    const extra = p.kind === 'post-its' ? SPREAD : Math.min(p.cards.length - 1, 4) * DECK
    const w = Math.max(...p.cards.map((n) => estimateSize(n).w)) + extra
    const h = Math.max(...p.cards.map((n) => estimateSize(n).h)) + extra
    if (x > PAD && x + w > inner) {
      x = PAD
      y += rowH + GAP * 2
      rowH = 0
    }
    // Cards later in the board are drawn on top: in a deck each sits a step further down and right.
    p.cards.forEach((n, i) => {
      const [sx, sy] = SCATTER[i % SCATTER.length]!
      const off = p.kind === 'post-its' ? { x: sx, y: sy } : { x: Math.min(i, 4) * DECK, y: Math.min(i, 4) * DECK }
      n.position = { x: x + off.x, y: y + off.y }
    })
    right = Math.max(right, x + w)
    x += w + GAP * 2
    rowH = Math.max(rowH, h)
  }
  // Consolidating is for saving room: the board shrinks to fit its piles.
  box.width = Math.max(MIN_W, right + PAD)
  box.height = Math.max(MIN_H, y + rowH + PAD)
  return made.map((p) => ({ kind: p.kind, count: p.cards.length }))
}
