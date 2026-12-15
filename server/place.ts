// Where agent-added cards go inside a board: use the space between cards before growing the board.
import { childrenOf, headingOf, HEADING_COLUMN, HEADING_H, type Board, type StoredNode } from '../src/model.ts'
import { PrimerError } from './errors.ts'
import { byKind, mixedKinds, stack, tidy } from '../src/tidy.ts'

const PAD = 24
const HEADER = 64
const GAP = 16
// Prefer a slightly wider board when growth is unavoidable. Never resize to force this ratio.
const TARGET_ASPECT = 1.25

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

/** First gap at or below y. Obstacles must be sorted from top to bottom. */
function firstGap(obstacles: Rect[], x: number, y: number, { w, h }: Pick<Rect, 'w' | 'h'>) {
  for (const t of obstacles) {
    if (t.y >= y + h + GAP) break
    if (x < t.x + t.w + GAP && t.x < x + w + GAP) y = Math.max(y, t.y + t.h + GAP)
  }
  return y
}

/** Append within this section. If the next heading blocks the bottom, try an earlier gap. */
function sectionSpot(cards: StoredNode[], heading: StoredNode, node: StoredNode) {
  const heads = cards.filter((n) => n.type === 'heading')
  const under = cards.filter((n) => n.type !== 'heading' && headingOf(heads, n, estimateSize(n).w)?.id === heading.id)
  const top = heading.position.y + estimateSize(heading).h + 8
  const bottom = Math.max(top, ...under.map((n) => n.position.y + estimateSize(n).h + GAP))
  const size = estimateSize(node)
  const x = heading.position.x
  const obstacles = cards.filter((n) => n.id !== heading.id).map(rectOf).sort((a, b) => a.y - b.y)
  for (const start of bottom === top ? [top] : [bottom, top]) {
    const position = { x, y: firstGap(obstacles, x, start, size) }
    // Section membership is geometric. Clearing a lower heading can silently
    // put the new card in Done even though the caller requested Todo.
    if (headingOf(heads, { position }, size.w)?.id === heading.id) return position
  }
}

export function below(board: Board, boxId: string, heading: StoredNode, node: StoredNode) {
  const spot = sectionSpot(childrenOf(board, boxId).filter((n) => n.id !== node.id), heading, node)
  if (spot) return spot
  const name = heading.type === 'heading' ? heading.data.text : 'this heading'
  throw new PrimerError(`No room under “${name}”. Make space in that section or choose another heading.`)
}

function beside(k: Rect, size: Pick<Rect, 'w' | 'h'>) {
  return [
    { x: k.x + k.w + GAP, y: k.y },
    { x: k.x, y: k.y + k.h + GAP },
    { x: k.x - size.w - GAP, y: k.y },
    { x: k.x, y: k.y - size.h - GAP },
  ]
}

/**
 * Where a card an agent adds goes, so a board fills in a way that makes sense:
 * 1. under the heading asked for (`heading`), or one named for its kind ("Conversations");
 * 2. beside a requested visual when there is space, otherwise beside its own kind: below the newest card of that kind, or, when the board ends there, at
 *    the top of a new column next to them (the highest free spot beside any of them), so a group
 *    fills the board's height before anything grows;
 * 3. with none of its kind yet, or no room beside them, fill gaps in reading order, then grow
 *    the shorter side when possible, keeping clear of neighbouring boards.
 */
export function place(board: Board, boxId: string, node: StoredNode, heading?: StoredNode, near?: string): StoredNode {
  const box = board.nodes.find((n) => n.id === boxId)!
  const size = estimateSize(node)
  const others = childrenOf(board, boxId).filter((n) => n.id !== node.id)
  const taken = others.map(rectOf)
  // A loose card under a heading would silently join that section in get_board.
  const heads = others.filter((n) => n.type === 'heading')
  const loose = (x: number, y: number) => !headingOf(heads, { position: { x, y } }, size.w)
  const free = (x: number, y: number) => loose(x, y) &&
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
  if (heading) return put(below(board, boxId, heading, node))
  const home = HOME[kind] && heads.find((n) => HOME[kind]!.test(n.data.text.trim()))
  // Automatic filing is best effort. A full section must not block a folder read.
  const spot = home && sectionSpot(others, home, node)
  if (spot) return put(spot)

  if (near && node.type === 'idea') {
    const anchor = others.find((n) => n.id === near && (n.type === 'drawing' || (n.type === 'file' && n.data.kind === 'image')))
    if (anchor) {
      const adjacent = beside(rectOf(anchor), size).find(({ x, y }) => inside(x, y) && free(x, y))
      if (adjacent) return put(adjacent)
    }
  }

  // Its own kind, the newest last (post-its come oldest first; files in the order they were read)
  const kin = others.filter((n) => kindOf(n) === kind && !headingOf(heads, n, estimateSize(n).w)).map(rectOf)
  const newest = kin.at(-1)
  if (newest) {
    const under = { x: newest.x, y: newest.y + newest.h + GAP }
    if (free(under.x, under.y) && inside(under.x, under.y)) return put(under)
    // Beside or below any of them: the highest, then leftmost, free spot inside the board
    const spots = kin
      .flatMap((k) => beside(k, size))
      .filter((p) => inside(p.x, p.y) && free(p.x, p.y))
      .sort((a, b) => a.y - b.y || a.x - b.x)
    if (spots[0]) return put(spots[0])
  }

  // Every gap starts at the left margin or just beyond a card. Sweep each
  // candidate column from the top, jumping past obstacles instead of scanning
  // fixed-size cells (a conversation is wider and shorter than a post-it).
  const columns = new Set([PAD])
  for (const t of taken) {
    columns.add(Math.max(PAD, t.x))
    columns.add(Math.max(PAD, t.x + t.w + GAP))
  }
  for (const head of heads) columns.add(Math.max(PAD, head.position.x + Math.max(head.width ?? 0, HEADING_COLUMN) + GAP))
  taken.sort((a, b) => a.y - b.y)
  const neighbours = board.nodes.filter((n) => n.type === 'primer' && n.id !== boxId).map(rectOf)
  const options = Array.from(columns, (x) => {
    const y = firstGap(taken, x, HEADER, size)
    const w = Math.max(width, x + size.w + PAD)
    const h = Math.max(height, y + size.h + PAD)
    const right = box.position.x + w
    const bottom = box.position.y + h
    const overlaps = neighbours.some((t) =>
      t.x < right && t.y < bottom && t.x + t.w > box.position.x && t.y + t.h > box.position.y &&
      (t.x >= box.position.x + width || t.y >= box.position.y + height))
    // For equally compact placements, keep related cards together even across
    // irregular gaps where their edges cannot line up exactly.
    let distance = kin.length ? Infinity : 0
    for (const k of kin) {
      const dx = Math.max(0, k.x - x - size.w, x - k.x - k.w)
      const dy = Math.max(0, k.y - y - size.h, y - k.y - k.h)
      distance = Math.min(distance, dx + dy)
    }
    return { x, y, distance, overlaps, growth: w * h - width * height, span: Math.max(w, h * TARGET_ASPECT) }
  }).filter((p) => loose(p.x, p.y))
  options.sort((a, b) => Number(a.overlaps) - Number(b.overlaps) ||
    a.span - b.span || a.growth - b.growth || a.distance - b.distance || a.y - b.y || a.x - b.x)
  const { x, y } = options[0]!
  return put({ x, y })
}

const MIN_W = 420
const MIN_H = 260

/**
 * Tidy a whole board: like with like, a band of masonry columns per kind of card (`byKind` in
 * src/tidy.ts: AGENTS.md at the top left, post-its first, saved conversations last), each in its
 * reading order, in the board's width. Headings stay as they are, with the cards under them: they
 * only move down, together, when the cards above need the room. The board grows to fit, and its
 * height fits them. With `only` (the cards the person selected on the canvas), just those, where
 * they are, exactly as Tidy does there. Returns how many cards moved.
 */
export function arrange(board: Board, boxId: string, only?: Set<string>): number {
  const box = board.nodes.find((n) => n.id === boxId)!
  const all = childrenOf(board, boxId)
  const heads = all.filter((n) => n.type === 'heading')
  const under = (n: StoredNode) => !!headingOf(heads, n, estimateSize(n).w)
  const kinded = (n: StoredNode) => ({ id: n.id, type: n.type, data: n.data as { kind?: string; guide?: boolean }, x: n.position.x, y: n.position.y, ...estimateSize(n) })
  // Pinned cards stay: the person put them there
  let cards = all.filter((n) => n.type !== 'heading' && !(n.data as { pinned?: boolean }).pinned && (!only || only.has(n.id)))
  if (!cards.length) return 0
  if (only) {
    if (cards.length < 2) return 0
    // As on the canvas: loose cards of different kinds are grouped, and the ones under a heading stay
    const loose = cards.filter((n) => !under(n))
    if (loose.length >= 2 && loose.length < cards.length && mixedKinds(loose.map(kinded))) cards = loose
    const at = tidy(cards.map(kinded), GAP)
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
  // A heading's cards go with it, pinned ones too
  const held = all.filter((n) => n.type !== 'heading' && under(n))
  cards = cards.filter((n) => !under(n))
  let moved = 0
  // Loose pinned cards stay where they are, and the others are laid out around them
  const pinned = all.filter((n) => n.type !== 'heading' && (n.data as { pinned?: boolean }).pinned && !under(n)).map((n) => ({ x: n.position.x, y: n.position.y, ...estimateSize(n) }))
  const r = byKind(cards.map(kinded), PAD, HEADER, (box.width ?? 420) - PAD * 2, GAP, pinned)
  for (const n of cards) {
    const p = r.at.get(n.id)!
    if (n.position.x !== p.x || n.position.y !== p.y) moved++
    n.position = p
  }
  // The sections below make room, each heading with its cards
  const down = heads.length && cards.length ? r.bottom + GAP * 2 - Math.min(...heads.map((h) => h.position.y)) : 0
  if (down > 0) {
    for (const n of [...heads, ...held]) n.position = { x: n.position.x, y: n.position.y + down }
    moved += held.length
  }
  let right = 0
  let bottom = HEADER
  for (const n of all) {
    const { w, h } = estimateSize(n)
    right = Math.max(right, n.position.x + w)
    bottom = Math.max(bottom, n.position.y + h)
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
