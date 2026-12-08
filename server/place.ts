// Where agent-added cards go inside a board: the first free slot in its grid.
import { childrenOf, type Board, type StoredNode } from '../src/model.ts'

const PAD = 24
const HEADER = 64

/** Post-its are squares, like FigJam's. Keep in step with NOTE_SIZE in src/store.ts. */
export const NOTE = 160
const estimateSize = (n: StoredNode) => {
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

