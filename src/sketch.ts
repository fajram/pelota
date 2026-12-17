export type Pt = { x: number; y: number }

/** Shift-drag projects the endpoint onto the nearest horizontal, vertical or 45° line. */
export function straightLine(start: Pt, end: Pt): Pt[] {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const threshold = Math.SQRT2 - 1
  if (Math.abs(dy) <= Math.abs(dx) * threshold) return [start, { x: end.x, y: start.y }]
  if (Math.abs(dx) <= Math.abs(dy) * threshold) return [start, { x: start.x, y: end.y }]
  const distance = (Math.abs(dx) + Math.abs(dy)) / 2
  return [start, { x: start.x + Math.sign(dx) * distance, y: start.y + Math.sign(dy) * distance }]
}

/** A smooth path through points (quadratic curves through the midpoints). */
export function pathOf(pts: Pt[], dx = 0, dy = 0): string {
  const r = (v: number) => Math.round(v * 10) / 10
  const p = pts.map((q) => ({ x: r(q.x - dx), y: r(q.y - dy) }))
  if (p.length === 1) return `M ${p[0]!.x} ${p[0]!.y} L ${p[0]!.x + 0.1} ${p[0]!.y}`
  let d = `M ${p[0]!.x} ${p[0]!.y}`
  for (let i = 1; i < p.length - 1; i++) {
    const mid = { x: r((p[i]!.x + p[i + 1]!.x) / 2), y: r((p[i]!.y + p[i + 1]!.y) / 2) }
    d += ` Q ${p[i]!.x} ${p[i]!.y} ${mid.x} ${mid.y}`
  }
  const last = p[p.length - 1]!
  return `${d} L ${last.x} ${last.y}`
}
