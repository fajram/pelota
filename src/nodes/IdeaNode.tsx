import type { NodeProps } from '@xyflow/react'
import { useRef } from 'react'
import { useStore } from '../store'
import type { IdeaNode as IdeaNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'
import { agentColor, ago, initials } from '../util'

/** Text shrinks as it grows, so a note always fits its square (like FigJam stickies). */
const fontSize = (text: string) => (text.length <= 40 ? 17 : text.length <= 90 ? 14.5 : text.length <= 170 ? 12.5 : 11.5)

/**
 * A square post-it. Double-click to edit; Enter or Esc to finish; an empty note disappears.
 * Notes written by an agent are signed at the bottom; editing one makes it yours.
 */
export function IdeaNode({ id, data, selected }: NodeProps<IdeaNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const { setEditing, updateIdea, removeNode } = useStore.getState()
  const ref = useRef<HTMLTextAreaElement>(null)
  useFocusWhenVisible(ref, editing)

  const finish = () => {
    setEditing(null)
    if (!data.text.trim()) removeNode(id)
  }

  return (
    <div
      className={`idea${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}${data.by ? ' by-agent' : ''}`}
      style={{ fontSize: fontSize(data.text) }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        setEditing(id)
      }}
    >
      {editing ? (
        <textarea
          ref={ref}
          className="nodrag nowheel"
          value={data.text}
          placeholder="An idea…"
          onChange={(e) => updateIdea(id, e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
              e.preventDefault()
              e.currentTarget.blur()
            }
          }}
        />
      ) : (
        <p>{data.text}</p>
      )}
      {data.by && !editing && (
        <footer title={data.at ? new Date(data.at).toLocaleString() : undefined}>
          <span className="avatar tiny" style={{ background: agentColor(data.by) }}>
            {initials(data.by)}
          </span>
          <span className="idea-by">{data.by}</span>
          {data.at && <span className="idea-at">{ago(data.at)}</span>}
        </footer>
      )}
    </div>
  )
}
