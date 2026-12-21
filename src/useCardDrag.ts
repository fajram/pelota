import { branchOrigins, branchTree } from './branchTree'
import { useCallback, useRef, type PointerEvent } from 'react'
import { useReactFlow, type OnNodeDrag, type XYPosition } from '@xyflow/react'
import { duplicate, origin, startCopyDrag } from './duplicate'
import { isChanged, rememberCard } from './seen'
import { DEFAULT_SIZE, fitBoxes, useStore } from './store'
import type { AppNode } from './types'
import type { CanvasPlacement } from './useCanvasPlacement'

export function useCardDrag({ boxRect, boxAt }: CanvasPlacement) {
  const { screenToFlowPosition } = useReactFlow<AppNode>()
  /** Absolute rect of a dragged node from its own current position (internal positions lag a frame). */
  const liveRect = useCallback(
    (node: AppNode) => {
      const parent = node.parentId ? boxRect(node.parentId) : null
      return {
        x: node.position.x + (parent?.x ?? 0),
        y: node.position.y + (parent?.y ?? 0),
        w: node.measured?.width ?? DEFAULT_SIZE.idea.w,
        h: node.measured?.height ?? DEFAULT_SIZE.idea.h,
      }
    },
    [boxRect],
  )

  /** The box containing the center of a node, if any. */
  const boxUnder = useCallback(
    (node: AppNode) => {
      const r = liveRect(node)
      return boxAt(r.x + r.w / 2, r.y + r.h / 2)
    },
    [boxAt, liveRect],
  )

  const dragStart = useRef(new Map<string, XYPosition>())
  const movingBranch = useRef(false)
  const onNodeDragStart: OnNodeDrag<AppNode> = useCallback((event, node, dragged) => {
    useStore.getState().checkpoint() // a move is one step for ⌘Z
    movingBranch.current = false
    if (event.shiftKey && dragged.length === 1 && node.type === 'idea') {
      const tree = branchTree(useStore.getState().nodes, node.id)
      if (tree?.children.length) {
        movingBranch.current = true
        dragStart.current = branchOrigins(tree)
        return
      }
    }
    dragStart.current = new Map(dragged.map((d) => [d.id, { ...d.position }]))
  }, [])
  const moveBranch = useCallback((node: AppNode, finish: boolean) => {
    const store = useStore.getState()
    const starts = dragStart.current
    const origin = starts.get(node.id)!
    const dx = node.position.x - origin.x
    const dy = node.position.y - origin.y
    const invalid = node.type !== 'idea' || node.data.pinned || (finish && (boxUnder(node)?.id !== node.parentId ||
      [...starts.values()].some(p => p.x + dx < 0 || p.y + dy < 0)))
    const moved = store.nodes.map(n => {
      const start = starts.get(n.id)
      if (!start || n.parentId !== node.parentId) return n
      const position = invalid ? start : { x: start.x + dx, y: start.y + dy }
      return { ...n, position }
    })
    store.setNodes(finish ? fitBoxes(moved, [node.parentId!]) : moved)
  }, [boxUnder])
  const onNodeDrag: OnNodeDrag<AppNode> = useCallback(
    (_, node) => {
      if (movingBranch.current) return moveBranch(node, false)
      if (node.type !== 'primer') useStore.getState().setDropTarget(boxUnder(node)?.id ?? null)
    },
    [boxUnder, moveBranch],
  )

  const onNodeDragStop: OnNodeDrag<AppNode> = useCallback(
    (_, node, dragged) => {
      if (movingBranch.current) {
        movingBranch.current = false
        return moveBranch(node, true)
      }
      const store = useStore.getState()
      store.setDropTarget(null)
      let nodes = store.nodes
      let changed = false
      for (const d of dragged) {
        if (d.type === 'primer') continue
        const target = boxUnder(d)
        const current = nodes.find((n) => n.id === d.id)
        if (!current || target?.id === current.parentId) continue
        // Every card belongs to a board, and a board's AGENTS.md stays in it: dropped outside
        // (or AGENTS.md elsewhere), the card goes back where it was.
        if (!target || (current.type === 'file' && current.data.guide)) {
          const start = dragStart.current.get(d.id)
          if (start) {
            nodes = nodes.map((n) => (n.id === d.id ? { ...n, position: start } : n))
            changed = true
          }
          if (!target) store.showToast('Cards live on a board', { tone: 'error' })
          continue
        }
        const abs = liveRect(d)
        const parent = boxRect(target.id)
        const moved: AppNode = {
          ...current,
          parentId: target.id,
          position: parent ? { x: abs.x - parent.x, y: abs.y - parent.y } : { x: abs.x, y: abs.y },
        }
        // Children must come after their parent in the array.
        nodes = [...nodes.filter((n) => n.id !== d.id), moved]
        changed = true
      }
      // Boxes grow to fit cards dropped near their edges.
      const fitted = fitBoxes(nodes, dragged.map((d) => nodes.find((n) => n.id === d.id)?.parentId).filter((id): id is string => !!id))
      if (changed || fitted !== nodes) store.setNodes(fitted)
    },
    [boxUnder, boxRect, liveRect, moveBranch],
  )

  const onPointerDownCapture = (e: PointerEvent<HTMLDivElement>) => {
    const id = (e.target as HTMLElement).closest?.('.react-flow__node')?.getAttribute('data-id')
    if (!id) return
    const st = useStore.getState()
    st.bringToFront(id)
    // Pressing a card that changed since you last looked: now you have.
    const card = st.nodes.find((n) => n.id === id)
    if (card?.parentId && e.altKey && e.button === 0 && !(e.target as HTMLElement).closest('input, textarea, button, .nodrag')) {
      startCopyDrag(e, card, (cards, from, to) => {
        const a = screenToFlowPosition(from)
        const b = screenToFlowPosition(to)
        const start = origin(cards)
        duplicate(cards, boxAt(b.x, b.y)?.id ?? null, { x: start.x + b.x - a.x, y: start.y + b.y - a.y })
      })
    }
    if (card?.parentId && card.type !== 'heading' && e.button === 0 && !e.altKey && !e.metaKey && !e.shiftKey && !e.ctrlKey &&
      !(e.target as HTMLElement).closest('button, input, textarea, [role="menu"]')) rememberCard(card.parentId, id)
    if (card?.parentId && isChanged(st.seen[card.parentId], card)) st.markSeen(card.parentId, [id])
  }

  return { onPointerDownCapture, onNodeDragStart, onNodeDrag, onNodeDragStop }
}
