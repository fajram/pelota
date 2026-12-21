import { branchParents } from './model.ts'
import type { AppNode, IdeaNode } from './types.ts'

type Point = { x: number; y: number }
type Tree = { note: IdeaNode; children: Tree[] }

// Stop at shared or pinned notes so another branch never comes along.
export function branchTree(nodes: AppNode[], id: string) {
  const root = nodes.find(n => n.id === id)
  if (root?.type !== 'idea' || !root.parentId) return
  const byParent = new Map<string, IdeaNode[]>()
  for (const n of nodes) {
    if (n.type !== 'idea' || n.parentId !== root.parentId || n.data.pinned || n.id === id) continue
    const parents = branchParents(n.data.branchFrom)
    if (parents.length !== 1) continue
    const list = byParent.get(parents[0]) ?? []
    list.push(n)
    byParent.set(parents[0], list)
  }
  // Each descendant has one incoming link and the root is excluded above,
  // so a cycle back to the root cannot revisit it.
  const tree: Tree = { note: root, children: [] }
  const pending = [tree]
  while (pending.length) {
    const branch = pending.pop()!
    const children = byParent.get(branch.note.id) ?? []
    children.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    for (const note of children) {
      const child: Tree = { note, children: [] }
      branch.children.push(child)
      pending.push(child)
    }
  }
  return tree
}

// Visit children before their parents without a call stack per level.
function* bottomUp(tree: Tree) {
  const pending = [{ tree, depth: 0 }]
  const order = []
  while (pending.length) {
    const item = pending.pop()!
    order.push(item)
    for (const child of item.tree.children) pending.push({ tree: child, depth: item.depth + 1 })
  }
  yield* order.reverse()
}

export function branchOrigins(tree: Tree) {
  const positions = new Map<string, Point>()
  const pending = [tree]
  while (pending.length) {
    const { note, children } = pending.pop()!
    positions.set(note.id, note.position)
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i])
  }
  return positions
}

// Reserve a row for each leaf and center each fork over its children.
export function treeLayout(tree: Tree, obstacles: { position: Point; width: number; height: number }[]) {
  const slots = new Map<string, Point>()
  const root = tree.note.position
  let row = 0
  let target = 52
  for (const { tree: { note, children }, depth } of bottomUp(tree)) {
    const y = children.length
      ? (slots.get(children[0].note.id)!.y + slots.get(children[children.length - 1].note.id)!.y) / 2
      : row++ * 184
    if (depth) slots.set(note.id, { x: root.x + depth * 224, y })
    else target = Math.max(52, root.y - y)
  }
  // Find the nearest free vertical translation of the entire tree.
  const blocked: [number, number][] = []
  for (const { x, y } of slots.values()) {
    for (const { position: p, width, height } of obstacles) {
      if (p.x >= x + 184 || p.x + width + 24 <= x) continue
      blocked.push([p.y - y - 184, p.y + height + 24 - y])
    }
  }
  let top = 52
  let offset = Infinity
  for (const [start, end] of blocked.sort((a, b) => a[0] - b[0])) {
    if (top <= start) {
      const at = Math.max(top, Math.min(start, target))
      if (Math.abs(at - target) < Math.abs(offset - target)) offset = at
    }
    top = Math.max(top, end)
  }
  if (Math.abs(Math.max(top, target) - target) < Math.abs(offset - target)) offset = Math.max(top, target)
  for (const p of slots.values()) p.y += offset
  return slots
}
