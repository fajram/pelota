// Where agent-added cards go inside a board: the first free slot in its grid.
import { childrenOf, headingOf, HEADING_H, type Board, type StoredNode } from '../src/model.ts'
import { pack, stack, tidy } from '../src/tidy.ts'

const PAD = 24
const HEADER = 64
const GAP = 16

/** Post-its are squares, like FigJam's. Keep in step with NOTE_SIZE in src/store.ts. */
export const NOTE = 160
export const estimateSize = (n: StoredNode) => {
  if (n.type === 'source') return { w: 200, h: 58 }
  if (n.type === 'idea') return { w: NOTE, h: NOTE }
  if (n.type === 'file' || n.type === 'drawing') return { w: n.width ?? 200, h: n.height ?? 132 }
  if (n.type === 'heading') return { w: n.width ?? 200, h: n.height ?? HEADING_H }
  return { w: n.width ?? 420, h: n.height ?? 260 }
}

type Rect = { x: number; y: number; w: number; h: number }
const rectOf = (n: StoredNode): Rect => ({ ...n.position, ...estimateSize(n) })

/** What a card is, for keeping like with like: a post-it, a conversation, a document, an image, a link… */
const kindOf = (n: StoredNode) => (n.type === 'file' ? (n.data.guide ? 'guide' : n.data.kind) : n.type)

/** A heading that names a kind of card ("Conversations", "Documents") is where new ones of that kind go. */
const HOME: Record<string, RegExp> = {
  conversation: /^(conversations?|chats?|sessions?)$/i,
  text: /^(documents?|docs|files|notes? ?&? ?docs)$/i,
  image: /^(images?|pictures?|screenshots?)$/i,
  source: /^(links?|sources?|references?)$/i,
  drawing: /^(sketch(es)?|drawings?)$/i,
}

/** Under a heading: at the bottom of the cards in its column. */
export function below(board: Board, boxId: string, heading: StoredNode, node: StoredNode): { x: number; y: number } {
  const heads = childrenOf(board, boxId).filter((n) => n.type === 'heading')
  const under = childrenOf(board, boxId).filter((n) => n.id !== node.id && n.type !== 'heading' && headingOf(heads, n, estimateSize(n).w) === heading)
  const bottom = under.length ? Math.max(...under.map((n) => n.position.y + estimateSize(n).h)) : heading.position.y + estimateSize(heading).h - 8
  return { x: heading.position.x, y: bottom + GAP }
}

/**
 * Where a card an agent adds goes, so a board fills in a way that makes sense:
 * 1. under the heading asked for (`heading`), or one named for its kind ("Conversations");
 * 2. beside its own kind: below the newest card of that kind, or, when the board ends there, at
 *    the top of a new column next to them (the highest free spot beside any of them), so a group
 *    fills the board's height before anything grows;
 * 3. with none of its kind yet, or no room beside them, the first free slot in reading order,
 *    growing the board downward when it's full.
 */
export function place(board: Board, boxId: string, node: StoredNode, heading?: StoredNode): StoredNode {
  const box = board.nodes.find((n) => n.id === boxId)!
  const size = estimateSize(node)
  const others = childrenOf(board, boxId).filter((n) => n.id !== node.id)
  const taken = others.map(rectOf)
  const free = (x: number, y: number) =>
    !taken.some((t) => x < t.x + t.w + 12 && t.x < x + size.w + 12 && y < t.y + t.h + 12 && t.y < y + size.h + 12)
  const width = box.width ?? 420
  const height = box.height ?? 260
  const inside = (x: number, y: number) => x >= PAD && y >= HEADER && x + size.w + PAD <= width && y + size.h + PAD <= height
  const put = (position: { x: number; y: number }) => {
    box.width = Math.max(width, position.x + size.w + PAD)
    box.height = Math.max(height, position.y + size.h + PAD)
    return { ...node, parentId: boxId, position }
  }

  const kind = kindOf(node)
  const home = heading ?? (HOME[kind] && others.find((n) => n.type === 'heading' && HOME[kind]!.test(String(n.data.text ?? '').trim())))
  if (home) return put(below(board, boxId, home, node))

  // Its own kind, the newest last (post-its come oldest first; files in the order they were read)
  const kin = others.filter((n) => kindOf(n) === kind).map(rectOf)
  const newest = kin.at(-1)
  if (newest) {
    const under = { x: newest.x, y: newest.y + newest.h + GAP }
    if (free(under.x, under.y) && inside(under.x, under.y)) return put(under)
    // Beside or below any of them: the highest, then leftmost, free spot inside the board
    const spots = kin
      .flatMap((k) => [
        { x: k.x + k.w + GAP, y: k.y },
        { x: k.x, y: k.y + k.h + GAP },
        { x: k.x - size.w - GAP, y: k.y },
      ])
      .filter((p) => inside(p.x, p.y) && free(p.x, p.y))
      .sort((a, b) => a.y - b.y || a.x - b.x)
    if (spots[0]) return put(spots[0])
  }

  const cell = NOTE + 16
  const cols = Math.max(1, Math.floor((width - PAD) / cell))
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
  return put(position)
}

const MIN_W = 420
const MIN_H = 260

/**
 * Tidy a whole board: the same masonry as Tidy on the canvas (src/tidy.ts), in reading order with
 * AGENTS.md first, as many columns as fit the board's width. The board grows to fit, and its height
 * fits them. With `only` (the cards the person selected on the canvas), just those, where they are,
 * exactly as Tidy does there. Returns how many cards moved.
 */
export function arrange(board: Board, boxId: string, only?: Set<string>): number {
  const box = board.nodes.find((n) => n.id === boxId)!
  // Headings stay where they are (arranging by heading comes later)
  // and so do pinned cards: the person put them there
  const cards = childrenOf(board, boxId).filter((n) => n.type !== 'heading' && !(n.data as { pinned?: boolean }).pinned && (!only || only.has(n.id)))
  if (!cards.length) return 0
  const rects = cards.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y, ...estimateSize(n) }))
  if (only) {
    if (cards.length < 2) return 0
    const at = tidy(rects, GAP)
    let moved = 0
    for (const n of cards) {
      const p = at.get(n.id)!
      if (n.position.x !== p.x || n.position.y !== p.y) moved++
      n.position = p
      const { w, h } = estimateSize(n)
      box.width = Math.max(box.width ?? 420, p.x + w + PAD)
      box.height = Math.max(box.height ?? 260, p.y + h + PAD)
    }
    return moved
  }
  const colW = Math.max(...rects.map((r) => r.w))
  const inner = (box.width ?? 420) - PAD * 2
  const guide = cards.find((n) => n.type === 'file' && n.data.guide)?.id
  const at = pack(rects, PAD, HEADER, Math.floor((inner + GAP) / (colW + GAP)), guide)
  let moved = 0
  let right = 0
  let bottom = HEADER
  for (const n of cards) {
    const p = at.get(n.id)!
    if (n.position.x !== p.x || n.position.y !== p.y) moved++
    n.position = p
    const { w, h } = estimateSize(n)
    right = Math.max(right, p.x + w)
    bottom = Math.max(bottom, p.y + h)
  }
  // Asked for by the person, so the board may shrink to its cards' height (it keeps its width).
  box.width = Math.max(box.width ?? 420, right + PAD)
  box.height = Math.max(MIN_H, bottom + PAD)
  return moved
}

/**
 * Stack a board's cards, one stack per kind (`stack` in src/tidy.ts): post-its in a messy pile,
 * the rest in neat stacks, AGENTS.md on its own first; the board then fits them snugly. With
 * `only` (the cards the person selected on the canvas), just those, where they are now.
 * Returns the stacks made (kind and count).
 */
export function stackBoard(board: Board, boxId: string, only?: Set<string>): { kind: string; count: number }[] {
  const box = board.nodes.find((n) => n.id === boxId)!
  const cards = childrenOf(board, boxId).filter((n) => !(n.data as { pinned?: boolean }).pinned && (!only || only.has(n.id)))
  const rects = cards.map((n) => ({ id: n.id, type: n.type, data: n.data as { kind?: string; guide?: boolean }, x: n.position.x, y: n.position.y, ...estimateSize(n) }))
  const left = only ? Math.min(...rects.map((r) => r.x)) : PAD
  const top = only ? Math.min(...rects.map((r) => r.y)) : HEADER
  const r = stack(rects, left, top, (box.width ?? 420) - PAD, GAP)
  for (const n of cards) n.position = r.at.get(n.id) ?? n.position
  if (only) {
    // Stacking a few: the board only grows to fit them
    box.width = Math.max(box.width ?? 420, r.right + PAD)
    box.height = Math.max(box.height ?? 260, r.bottom + PAD)
  } else {
    // Stacking it all is for saving room: the board shrinks to fit its stacks
    box.width = Math.max(MIN_W, r.right + PAD)
    box.height = Math.max(MIN_H, r.bottom + PAD)
  }
  return r.stacks
}
