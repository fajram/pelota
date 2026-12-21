import { branchPath } from '../branch'
import { branchParents } from '../model'
import { NOTE_SIZE, useStore } from '../store'
import type { AppNode, IdeaNode } from '../types'

type Pair = [IdeaNode, IdeaNode]
const cache = new WeakMap<AppNode[], Map<string, Pair[]>>()

// One lookup per canvas update, even when there are many boards.
function branches(nodes: AppNode[]) {
  const previous = cache.get(nodes)
  if (previous) return previous
  const byBoard = new Map<string, Pair[]>()
  const notes = new Map<string, IdeaNode>()
  for (const n of nodes) if (n.type === 'idea') notes.set(n.id, n)
  for (const n of notes.values()) {
    if (!n.parentId || !n.data.branchFrom) continue
    for (const id of branchParents(n.data.branchFrom)) {
      const parent = notes.get(id)
      if (!parent || parent.parentId !== n.parentId) continue
      const list = byBoard.get(n.parentId) ?? []
      list.push([parent, n])
      byBoard.set(n.parentId, list)
    }
  }
  cache.set(nodes, byBoard)
  return byBoard
}

export function Branches({ board }: { board: string }) {
  const pairs = useStore(s => branches(s.nodes).get(board))
  if (!pairs) return null
  const groups = new Map<string, IdeaNode[]>()
  for (const [parent, child] of pairs) {
    const list = groups.get(parent.id) ?? []
    list.push(child)
    groups.set(parent.id, list)
  }
  const lines = pairs.map(([parent, child]) =>
    branchPath(parent.position, child.position, NOTE_SIZE, groups.get(parent.id)?.map(n => n.position)))
  return (
    <svg className="branches">
      <path d={lines.join(' ')} />
      {pairs.map(([parent, child], i) => {
        const line = lines[i]
        return (
          <g key={JSON.stringify([parent.id, child.id])} className="branch nodrag nopan"
            data-from={parent.id} data-to={child.id} role="button" aria-label="Connection" tabIndex={-1}
            onPointerDown={e => {
              if (e.button !== 0) return
              e.preventDefault()
              e.stopPropagation()
              const { nodes, setNodes } = useStore.getState()
              setNodes(nodes.map(n => n.selected ? { ...n, selected: false } : n))
              e.currentTarget.focus({ preventScroll: true })
            }}
            onClick={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            onKeyDown={e => {
              if (e.key === 'Escape') return e.currentTarget.blur()
              if (e.key !== 'Delete' && e.key !== 'Backspace') return
              e.preventDefault()
              e.stopPropagation()
              useStore.getState().disconnectBranch(child.id, parent.id)
            }}
          >
            <path className="branch-hit" d={line} />
            <path className="branch-line" d={line} />
          </g>
        )
      })}
    </svg>
  )
}
