import { useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'
import { branchParents } from './model'
import { planBranch } from './branch'
import { DEFAULT_SIZE, NOTE_SIZE, useStore } from './store'

export function useBranch() {
  const { getViewport, setViewport } = useReactFlow()
  return useCallback((id: string) => {
    const { nodes, addIdea } = useStore.getState()
    const parent = nodes.find(n => n.id === id)
    if (parent?.type !== 'idea' || !parent.data.text.trim()) return
    const box = nodes.find(n => n.id === parent.parentId)
    if (!box || box.type !== 'primer' || box.data.missing) return
    const cards = nodes.flatMap(n => {
      if (n.parentId !== box.id || n.type === 'primer') return []
      const size = DEFAULT_SIZE[n.type]
      return [{ id: n.id, parents: n.type === 'idea' ? branchParents(n.data.branchFrom) : [],
        pinned: n.type === 'idea' && n.data.pinned, position: n.position, width: n.measured?.width ?? n.width ?? size.w, height: n.measured?.height ?? n.height ?? size.h }]
    })
    const { position, moves } = planBranch(parent, cards)
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    const view = getViewport()
    if (pane) {
      const dx = Math.min(0, pane.width - 32 - view.x - (box.position.x + position.x + NOTE_SIZE) * view.zoom)
      const top = view.y + (box.position.y + position.y) * view.zoom
      const dy = Math.max(72 - top, Math.min(0, pane.height - 32 - top - NOTE_SIZE * view.zoom))
      if (dx || dy) void setViewport({ ...view, x: view.x + dx, y: view.y + dy })
    }
    addIdea(position, box.id, id, moves)
  }, [getViewport, setViewport])
}
