type Point = { x: number; y: number }
type Card = { position: Point; width?: number; height?: number; type?: string }

// Keep the original layout untouched. Test the openings immediately above
// and below obstacles, then the next column if the first is crowded.
function branchPosition(start: Point, cards: Card[]) {
  const size = 160
  const gap = 24
  const obstacles = cards.map(({ position, width, height, type }) => ({
    ...position,
    right: position.x + (width ?? (type === 'idea' ? size : 200)),
    bottom: position.y + (height ?? (type === 'source' ? 58 : size)),
  }))
  const first = start.x + size + 64
  let best = { x: first, y: start.y }
  let score = Infinity
  for (const x of [first, first + size + 64]) {
    const column = obstacles.filter(r => r.x < x + size + gap && r.right + gap > x)
      .sort((a, b) => a.y - b.y)
    let top = 52
    for (const r of [...column, { y: Infinity, bottom: Infinity }]) {
      const last = r.y - size - gap
      if (last >= top) {
        const y = Math.max(top, Math.min(start.y, last))
        const cost = Math.abs(y - start.y) + (x - first) * 1.5
        if (cost < score) {
          best = { x, y }
          score = cost
        }
      }
      top = Math.max(top, r.bottom + gap)
    }
  }
  return best
}

type BranchCard = Card & { id: string; parents: string[]; pinned?: boolean }

// Only rebalance an intact automatic column of leaf notes.
export function planBranch(parent: { id: string; position: Point }, cards: BranchCard[]) {
  const start = parent.position
  const moves = new Map<string, Point>()
  const children = cards.filter(c => c.parents.includes(parent.id)).sort((a, b) => a.position.y - b.position.y)
  const roots = new Set(cards.flatMap(c => c.parents))
  const slot = (count: number, i: number) => ({
    x: start.x + 224, y: Math.max(52, start.y - (count - 1) * 92) + i * 184,
  })
  const intact = children.every((c, i) => {
    const at = slot(children.length, i)
    return !c.pinned && c.parents.length === 1 && !roots.has(c.id) &&
      c.position.x === at.x && c.position.y === at.y
  })
  if (children.length && intact) {
    const others = cards.filter(c => !c.parents.includes(parent.id))
    const slots = Array.from({ length: children.length + 1 }, (_, i) => slot(children.length + 1, i))
    if (slots.every(at => {
      const free = branchPosition({ x: start.x, y: at.y }, others)
      return free.x === at.x && free.y === at.y
    })) {
      children.forEach((c, i) => moves.set(c.id, slots[i]))
      return { position: slots[children.length], moves }
    }
  }
  return { position: branchPosition(start, cards), moves }
}

// Work along the axis between facing edges. A common stem stays close
// to the parent even if one of its children is dragged farther away.
export function branchPath(a: Point, b: Point, size: number, siblings: Point[] = []) {
  const vertical = Math.abs(b.x - a.x) <= size
  const u = vertical ? 'y' : 'x'
  const v = vertical ? 'x' : 'y'
  const delta = b[u] - a[u]
  if (Math.abs(delta) <= size) return ''
  const dir = Math.sign(delta)
  const start = a[u] + (dir > 0 ? size : 0)
  const end = b[u] + (dir < 0 ? size : 0)
  const y = a[v] + size / 2
  const finish = b[v] + size / 2
  const point = (x: number, y: number) => vertical ? y + ',' + x : x + ',' + y
  const move = 'M' + point(start, y)
  const last = ' L' + point(end, finish)
  if (y === finish) return move + last
  let gap = Math.abs(delta) - size
  const turn = Math.sign(finish - y)
  let nearestTurn = Math.abs(finish - y)
  for (const other of siblings) {
    if ((Math.abs(other.x - a.x) <= size) !== vertical) continue
    const space = dir * (other[u] - a[u]) - size
    if (space <= 0) continue
    gap = Math.min(gap, space)
    const offset = turn * (other[v] - a[v])
    if (offset > 0) nearestTurn = Math.min(nearestTurn, offset)
  }
  const stem = start + dir * Math.min(size / 5, gap / 2)
  // All paths turning the same way must trace exactly the same first bend.
  const limit = Math.min(size / 10, gap / 2)
  const entry = Math.min(limit, nearestTurn / 2)
  const exit = Math.min(limit, Math.abs(finish - y) - entry)
  return move + ' L' + point(stem - dir * entry, y) + ' Q' + point(stem, y) + ' ' + point(stem, y + turn * entry) +
    ' L' + point(stem, finish - turn * exit) + ' Q' + point(stem, finish) + ' ' + point(stem + dir * exit, finish) + last
}
