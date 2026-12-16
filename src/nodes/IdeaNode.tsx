import { GitPullRequestIcon } from '@primer/octicons-react'
import type { NodeProps } from '@xyflow/react'
import { createPortal } from 'react-dom'
import { useCanvasMenu } from '../components/canvasMove'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { LinkPicker } from '../components/LinkPicker'
import { useNoteTargets } from '../noteLinks'
import { postItRefs } from '../codeRefs'
import { useGoToCard } from '../useGoToCard'
import { openEditor } from '../sync'
import { useStore } from '../store'
import type { FileNode, IdeaNode as IdeaNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'
import { CardFooter } from '../components/CardFooter'
import { CardMenu, PinMark } from '../components/CardMenu'
import { useFloatingTip } from '../components/FloatingTip'
import { ChangedMark } from '../components/ChangedMark'
import { daysUnchanged, isStale } from '../model'

/** Keep the compact preview readable even for long notes. */
const fontSize = (length: number) => (length <= 40 ? 14 : length <= 90 ? 12.5 : length <= 170 ? 11 : 10.5)

/** A post-it lying mostly on top of another (a pile) is overlapping it by more than half each way. */
const PILE = 80

function focusReader(el: HTMLParagraphElement | null) {
  el?.focus({ preventScroll: true })
}

/**
 * Double-click to edit, or read first if the preview overflows.
 * Notes written by an agent are signed at the bottom; editing one makes it yours. One unchanged
 * for a week fades (until hovered), so stale ones stand out; agents are asked to tidy them.
 * In a pile (lying mostly on another post-it) a stale one doesn't fade, so the pile stays solid.
 */
export function IdeaNode({ id, data, selected, parentId }: NodeProps<IdeaNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const piled = useStore((s) => {
    const me = s.nodes.find((n) => n.id === id)
    return !!me && s.nodes.some((o) => o.id !== id && o.type === 'idea' && o.parentId === me.parentId && Math.abs(o.position.x - me.position.x) < PILE && Math.abs(o.position.y - me.position.y) < PILE)
  })
  const { setEditing, updateIdea, removeNode } = useStore.getState()
  const ref = useRef<HTMLTextAreaElement>(null)
  const [range, setRange] = useState<{ start: number; end: number }>()
  const [expanded, setExpanded] = useState<{ left: number; top: number; scale: number; height: number; fontSize: number }>()
  const reader = useCanvasMenu(() => {
    if (editing) ref.current?.blur()
    setExpanded(undefined)
  }, { open: !!expanded && !range })
  const targets = useNoteTargets(parentId)
  useFocusWhenVisible(ref, editing)
  const closePicker = (link?: string) => {
    if (!range) return
    setRange(undefined)
    if (link) updateIdea(id, data.text.slice(0, range.start) + link + data.text.slice(range.end))
    requestAnimationFrame(() => {
      ref.current?.focus({ preventScroll: true })
      const cursor = range.start + (link?.length ?? 0)
      ref.current?.setSelectionRange(cursor, link ? cursor : range.end)
    })
  }

  const files = useStore(useShallow((s) => s.nodes.filter((n): n is FileNode =>
    n.type === 'file' && n.parentId === parentId && !!n.data.name && data.text.includes(n.data.name),
  )))
  const content = useMemo(() => {
    const parts: ReactNode[] = []
    let offset = 0
    let length = data.text.length
    for (const r of postItRefs(data.text, files.map(n => ({ name: n.data.name, id: n.id })))) {
      const { start, value, url, github } = r
      const target = r.file && targets?.get(r.file)
      const card = r.card || (target && !r.line ? target.card : undefined)
      parts.push(data.text.slice(offset, start))
      const label = r.label ?? value
      if (url) {
        parts.push(<WebRef key={start} url={url} label={label} github={github} />)
      } else if (card || target) {
        parts.push(<CodeRef key={start} note={id} card={card} value={value} label={label} onJump={() => setExpanded(undefined)} />)
      } else {
        parts.push(value)
      }
      if (url || card || target) length += label.length + (github ? 2 : 0) - value.length
      offset = start + value.length
    }
    parts.push(data.text.slice(offset))
    return { parts, length }
  }, [data.text, id, files, targets])

  const finish = () => {
    setExpanded(undefined)
    setEditing(null)
    if (!data.text.trim()) removeNode(id)
  }

  const note = (
    <div
      ref={expanded ? reader : undefined}
      className={expanded ? 'idea expanded-note nodrag nowheel' : `idea${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}${data.by ? ' by-agent' : ''}${isStale(data) ? ' is-stale' : ''}${piled ? ' is-piled' : ''}${data.pinned ? ' is-pinned' : ''}`}
      title={!expanded && isStale(data) && !editing ? `Unchanged for ${daysUnchanged(data)} days` : undefined}
      style={expanded ?? { fontSize: fontSize(editing ? data.text.length : content.length) }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (editing || expanded) return
        const preview = e.currentTarget.querySelector('p')
        if (!preview || preview.scrollHeight <= preview.clientHeight) return setEditing(id)
        const rect = e.currentTarget.getBoundingClientRect()
        const right = document.querySelector('.board')?.getBoundingClientRect().right ?? window.innerWidth
        // Keep the canvas scale and wrapping. Grow down, shifting up only at the bottom edge.
        const scale = rect.width / e.currentTarget.offsetWidth
        const fullHeight = e.currentTarget.offsetHeight + preview.scrollHeight - preview.clientHeight + 1
        const height = Math.min(fullHeight, (window.innerHeight - 24) / scale)
        setExpanded({
          scale, height, fontSize: fontSize(content.length),
          left: Math.max(0, Math.min(right - rect.width, rect.left)),
          top: Math.max(12, Math.min(window.innerHeight - height * scale - 12, rect.top)),
        })
      }}
    >
      {!expanded && <ChangedMark id={id} />}
      {!expanded && data.pinned && !editing && <PinMark />}
      {!expanded && !editing && data.text.trim() && <CardMenu id={id} selected={selected} pinned={data.pinned} onEdit={() => setEditing(id)} copy={data.text} />}
      {editing ? (
        <textarea
          ref={ref}
          className="nodrag nowheel"
          value={data.text}
          placeholder="An idea…"
          onChange={(e) => updateIdea(id, e.target.value)}
          onBlur={() => { if (!range) finish() }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && parentId) {
              e.preventDefault()
              e.stopPropagation()
              setRange({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd })
              return
            }
            if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
              e.preventDefault()
              e.currentTarget.blur()
            }
          }}
        />
      ) : expanded ? (
        <p
          tabIndex={0}
          ref={focusReader}
          onClick={e => {
            if (e.target === e.currentTarget && !window.getSelection()?.toString()) setEditing(id)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') return
            e.stopPropagation()
            if (e.key === 'Enter' && e.target === e.currentTarget) {
              e.preventDefault()
              setEditing(id)
            }
          }}
        >{content.parts}</p>
      ) : (
        <p>{content.parts}</p>
      )}
      {range && editing && parentId && <LinkPicker box={parentId} note={id} selection={data.text.slice(range.start, range.end)} close={closePicker} />}
      {!editing && (data.by || data.text.trim()) && (
        <CardFooter id={id} agent={data.by} at={data.at} edited={data.edited} />
      )}
    </div>
  )
  // Keep React Flow's measured card in place while the reader floats above the canvas.
  return expanded ? <><div className="note-space" />{createPortal(note, document.body)}</> : note
}

function WebRef({ url, label, github }: { url: string; label: string; github?: 'pull' | 'issues' }) {
  const tip = useFloatingTip(url)
  return (
    <>
      <a className={github ? 'code-ref github-ref nodrag' : 'code-ref nodrag'} href={url} target="_blank" rel="noopener noreferrer"
        {...tip.props} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {github && <GitPullRequestIcon size={16} />}{label}
      </a>
      {tip.tip}
    </>
  )
}

function CodeRef({ note, value, card, label, onJump }: { label: string; note: string; value: string; card?: string; onJump: () => void }) {
  const goTo = useGoToCard()
  const tip = useFloatingTip(card ? 'Go to card' : 'Open in Editor')
  return (
    <>
      <button
        className="code-ref nodrag"
        title=""
        {...tip.props}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          tip.hide()
          if (e.detail > 1) return
          if (card) {
            goTo(card)
            onJump()
            return
          }
          void openEditor({ note, value }).catch((err: Error) => useStore.getState().showToast(err.message, { tone: 'error' }))
        }}
      >
        {label}
      </button>
      {tip.tip}
    </>
  )
}
