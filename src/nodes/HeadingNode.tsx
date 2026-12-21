import type { NodeProps } from '@xyflow/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { fitBoxes, useStore } from '../store'
import type { HeadingNode as HeadingNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'

export function HeadingNode({ id, data, selected }: NodeProps<HeadingNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const { setEditing, updateHeading, removeNode } = useStore.getState()
  const ref = useRef<HTMLTextAreaElement>(null)
  const label = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState(data.text)
  useFocusWhenVisible(ref, editing)

  // Measure the longest line and overall height at the actual font and width, independent of canvas zoom.
  useLayoutEffect(() => {
    if (editing) return
    const el = label.current!
    const measure = () => {
      const height = el.offsetHeight
      const width = el.offsetWidth
      const { nodes, setNodes } = useStore.getState()
      const node = nodes.find((n) => n.id === id)
      if (!node?.parentId || (height === node.height && width === node.width) || !height) return
      setNodes(fitBoxes(nodes.map((n) => n === node ? { ...n, width, height, measured: { width, height } } : n), [node.parentId]))
    }
    // Resizing the board during observer delivery can trigger another layout in the same frame.
    let frame = 0
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    })
    resize.observe(el)
    return () => {
      resize.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [editing, id])

  return (
    <div
      ref={label}
      style={data.wrap ? { width: '100%' } : undefined}
      className={`heading${data.wrap ? ' wrap' : ''}${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}`}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (!editing) {
          setDraft(data.text)
          setEditing(id)
        }
      }}
    >
      <h3 aria-hidden={editing}>{editing ? draft + '\u200b' : data.text}</h3>
      {editing && (
        <textarea
          ref={ref}
          className="nodrag"
          value={draft}
          placeholder="Heading"
          wrap={data.wrap ? 'soft' : 'off'}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            setEditing(null)
            if (draft.trim()) updateHeading(id, draft.trim())
            else removeNode(id)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
            e.preventDefault()
            setEditing(null)
            if (!data.text) removeNode(id)
          }}
        />
      )}
      {(selected || editing) && (
        <span className="heading-grip nodrag nopan" data-tip="Drag to wrap text"
          onDoubleClick={e => e.stopPropagation()}
          onPointerDown={e => {
            if (e.button !== 0) return
            e.preventDefault()
            e.stopPropagation()
            const el = label.current!
            const scale = el.getBoundingClientRect().width / el.offsetWidth
            const start = el.offsetWidth
            const grip = e.currentTarget
            grip.setPointerCapture(e.pointerId)
            let changed = false
            grip.onpointermove = move => {
              const width = Math.max(100, Math.round(start + (move.clientX - e.clientX) / scale))
              const { nodes, checkpoint, setNodes } = useStore.getState()
              const node = nodes.find(n => n.id === id)
              if (node?.type !== 'heading' || !node.parentId || width === node.width) return
              if (!changed) checkpoint()
              changed = true
              setNodes(fitBoxes(nodes.map(n => n === node ? { ...node, width, measured: { ...node.measured, width }, data: { ...node.data, wrap: true } } : n), [node.parentId]))
            }
            grip.onlostpointercapture = () => { grip.onpointermove = null }
          }}
        />
      )}
    </div>
  )
}
