import type { NodeProps } from '@xyflow/react'
import { useRef } from 'react'
import { useStore } from '../store'
import type { IdeaNode as IdeaNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'
import { ago, shortAgent } from '../util'
import { AgentIcon } from '../components/AgentIcon'
import { CardMenu, PinMark } from '../components/CardMenu'
import { ChangedMark } from '../components/ChangedMark'
import { daysUnchanged, isStale } from '../model'

/** Text shrinks as it grows, so a note always fits its square (like FigJam stickies). */
const fontSize = (text: string) => (text.length <= 40 ? 14 : text.length <= 90 ? 12.5 : text.length <= 170 ? 11 : 10.5)

/** A post-it lying mostly on top of another (a pile) is overlapping it by more than half each way. */
const PILE = 80

/**
 * A square post-it. Double-click to edit; Enter or Esc to finish; an empty note disappears.
 * Notes written by an agent are signed at the bottom; editing one makes it yours. One unchanged
 * for a week fades (until hovered), so stale ones stand out; agents are asked to tidy them.
 * In a pile (lying mostly on another post-it) a stale one doesn't fade, so the pile stays solid.
 */
export function IdeaNode({ id, data, selected }: NodeProps<IdeaNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const piled = useStore((s) => {
    const me = s.nodes.find((n) => n.id === id)
    return !!me && s.nodes.some((o) => o.id !== id && o.type === 'idea' && o.parentId === me.parentId && Math.abs(o.position.x - me.position.x) < PILE && Math.abs(o.position.y - me.position.y) < PILE)
  })
  const { setEditing, updateIdea, removeNode } = useStore.getState()
  const ref = useRef<HTMLTextAreaElement>(null)
  useFocusWhenVisible(ref, editing)

  const finish = () => {
    setEditing(null)
    if (!data.text.trim()) removeNode(id)
  }

  return (
    <div
      className={`idea${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}${data.by ? ' by-agent' : ''}${isStale(data) ? ' is-stale' : ''}${piled ? ' is-piled' : ''}${data.pinned ? ' is-pinned' : ''}`}
      title={isStale(data) && !editing ? `Unchanged for ${daysUnchanged(data)} days` : undefined}
      style={{ fontSize: fontSize(data.text) }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        setEditing(id)
      }}
    >
      <ChangedMark id={id} />
      {data.pinned && !editing && <PinMark />}
      {!editing && data.text.trim() && <CardMenu id={id} selected={selected} pinned={data.pinned} onEdit={() => setEditing(id)} copy={data.text} />}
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
      {!editing && (data.by || data.text.trim()) && (
        // Signed by the agent that wrote it, or "You": an edit by the person clears an agent's signature.
        <footer title={(data.at ?? data.edited) ? new Date((data.at ?? data.edited)!).toLocaleString() : undefined}>
          <AgentIcon name={data.by ?? 'You'} tiny />
          <span className="idea-by">{shortAgent(data.by ?? 'You')}</span>
          {(data.at ?? data.edited) && <span className="idea-at">{ago((data.at ?? data.edited)!)}</span>}
        </footer>
      )}
    </div>
  )
}
