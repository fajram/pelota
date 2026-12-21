import { branchPath } from '../branch'
import { useViewportStore } from '@xyflow/react'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { branchParents, branchValue } from '../model'
import { useStore } from '../store'

function destination(from: string, to: string) {
  const { nodes } = useStore.getState()
  const source = nodes.find(n => n.id === from)
  const target = nodes.find(n => n.id === to)
  if (from === to || source?.type !== 'idea' || target?.type !== 'idea' ||
      !source.parentId || source.parentId !== target.parentId ||
      !target.data.text.trim() || branchParents(target.data.branchFrom).includes(from) ||
      branchParents(source.data.branchFrom).includes(to)) return
  return target
}

function connect(from: string, to: string) {
  const target = destination(from, to)
  if (!target) return
  const { nodes, checkpoint, setNodes } = useStore.getState()
  const branchFrom = branchValue([...branchParents(target.data.branchFrom), from])
  checkpoint()
  setNodes(nodes.map(n => n === target ? { ...target, data: { ...target.data, branchFrom } } : n))
}

export function BranchHandle({ id }: { id: string }) {
  // Keep the hit area usable when zoomed out without covering a whole small note.
  const zoom = useViewportStore(s => s.transform[2])
  const scale = Math.min(2, 1 / zoom)
  const [stroke, setStroke] = useState<ReturnType<typeof branchPath>>()
  const drag = useRef<{ pointer: number; target?: HTMLElement } | null>(null)

  function cancel() {
    drag.current?.target?.classList.remove('branch-target')
    drag.current = null
    setStroke(undefined)
  }

  const dragging = !!stroke
  useEffect(() => {
    if (!dragging) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel() }
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('blur', cancel)
      drag.current?.target?.classList.remove('branch-target')
    }
  }, [dragging])

  function move(e: PointerEvent<HTMLSpanElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const active = drag.current
    if (!active) {
      const proximity = Math.max(0, 1 - Math.hypot(e.clientX - x, e.clientY - y) / (rect.width * 0.7))
      e.currentTarget.style.setProperty('--near', String(proximity))
      return
    }
    if (active.pointer !== e.pointerId) return
    const node = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.react-flow__node-idea')
    const target = node?.dataset.id && destination(id, node.dataset.id) ? node : undefined
    if (active.target !== target) {
      active.target?.classList.remove('branch-target')
      target?.classList.add('branch-target')
      active.target = target
    }
    if (target) {
      const start = e.currentTarget.closest('.react-flow__node-idea')!.getBoundingClientRect()
      const { nodes } = useStore.getState()
      const source = nodes.find(n => n.id === id)!
      const siblings = nodes.flatMap(n => n.type === 'idea' && branchParents(n.data.branchFrom).includes(id)
        ? [{ x: start.x + (n.position.x - source.position.x) * zoom, y: start.y + (n.position.y - source.position.y) * zoom }]
        : [])
      setStroke(branchPath(start, target.getBoundingClientRect(), start.width, siblings))
    } else {
      setStroke(`M${x},${y} L${e.clientX},${e.clientY}`)
    }
  }

  const handle = (side: 'left' | 'right') => (
    <span className="branch-handle nodrag nopan" data-side={side}
      style={{ [side]: 0, transform: `translate(${side === 'left' ? '-50%' : '50%'}, -50%) scale(${scale})` }}
      onDoubleClick={e => e.stopPropagation()}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0 || e.metaKey || e.altKey) return
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { pointer: e.pointerId }
        move(e)
      }}
      onPointerMove={move}
      onPointerUp={e => {
        if (drag.current?.pointer !== e.pointerId) return
        move(e)
        const to = drag.current.target?.dataset.id
        cancel()
        if (to) connect(id, to)
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
    />
  )
  return <>
    {handle('left')}
    {handle('right')}
    {stroke && createPortal(
      <svg className="branch-preview" aria-hidden="true" strokeWidth={zoom}>
        <path d={stroke} />
      </svg>, document.body)}
  </>
}
