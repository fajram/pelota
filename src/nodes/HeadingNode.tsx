import type { NodeProps } from '@xyflow/react'
import { useRef } from 'react'
import { useStore } from '../store'
import type { HeadingNode as HeadingNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'

/**
 * A heading: plain text on a board ("Todo", "In progress", "Done"), no card around it. It holds the
 * cards below it in its column (headingOf in model.ts), which is how agents see the board's sections.
 * Double-click to rename; Enter or Esc to finish; an empty heading disappears.
 */
export function HeadingNode({ id, data, selected }: NodeProps<HeadingNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const { setEditing, updateHeading, removeNode } = useStore.getState()
  const ref = useRef<HTMLInputElement>(null)
  useFocusWhenVisible(ref, editing)

  const finish = () => {
    setEditing(null)
    if (!data.text.trim()) removeNode(id)
  }

  return (
    <div
      className={`heading${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}`}
      onDoubleClick={(e) => {
        e.stopPropagation()
        setEditing(id)
      }}
    >
      {editing ? (
        <input
          ref={ref}
          className="nodrag"
          value={data.text}
          placeholder="Heading"
          maxLength={80}
          onChange={(e) => updateHeading(id, e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            }
          }}
        />
      ) : (
        <h3>{data.text}</h3>
      )}
    </div>
  )
}
