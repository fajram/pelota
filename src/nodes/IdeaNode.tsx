import { isCodeFile } from '../util'
import { BranchHandle } from './BranchHandle'
import { useBranch } from '../useBranch'
import type { NodeProps } from '@xyflow/react'
import { createPortal } from 'react-dom'
import { useCanvasMenu } from '../components/canvasMove'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { LinkPicker } from '../components/LinkPicker'
import { useNoteTargets } from '../noteLinks'
import { postItRefs } from '../noteRefs'
import { openTab } from '../tabs'
import { useGoToCard } from '../useGoToCard'
import { useStore } from '../store'
import type { AppNode, IdeaNode as IdeaNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'
import { CardFooter } from '../components/CardFooter'
import { CardMenu, PinMark } from '../components/CardMenu'
import { ChangedMark } from '../components/ChangedMark'
import { branchParents, daysUnchanged, isStale } from '../model'

/** Keep the compact preview readable even for long notes. */
const fontSize = (length: number) => (length <= 40 ? 14 : length <= 90 ? 12.5 : length <= 170 ? 11 : 10.5)

/** A post-it lying mostly on top of another (a pile) is overlapping it by more than half each way. */
const PILE = 80

// Share one lookup per immutable canvas snapshot instead of scanning every card
// twice per post-it on every drag frame. Only nearby cells can overlap.
type FileRef = { id: string; name: string }
let lastFiles = new Map<string, FileRef[]>()
const lookups = new WeakMap<AppNode[], { parents: Set<string>; piled: Set<string>; files: Map<string, FileRef[]> }>()
function noteLookup(nodes: AppNode[]) {
  const cached = lookups.get(nodes)
  if (cached) return cached
  const files = new Map<string, FileRef[]>()
  const parents = new Set<string>()
  const piled = new Set<string>()
  const grid = new Map<string, IdeaNodeType[]>()
  for (const n of nodes) {
    if (!n.parentId) continue
    if (n.type === 'file' && n.data.name && !isCodeFile(n.data.name)) {
      const group = files.get(n.parentId) ?? []
      group.push({ id: n.id, name: n.data.name })
      files.set(n.parentId, group)
    }
    if (n.type !== 'idea') continue
    const from = branchParents(n.data.branchFrom)
    if (from.length === 1 && !n.data.pinned) parents.add(from[0])
    const { x, y } = n.position
    const col = Math.floor(x / PILE), row = Math.floor(y / PILE)
    for (let i = col - 1; i <= col + 1; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        const cell = grid.get(n.parentId + ':' + i + ':' + j)
        if (!cell) continue
        const other = cell.find(o => Math.abs(o.position.x - x) < PILE && Math.abs(o.position.y - y) < PILE)
        if (other) {
          piled.add(n.id)
          piled.add(other.id)
        }
      }
    }
    const key = n.parentId + ':' + col + ':' + row
    const cell = grid.get(key) ?? []
    cell.push(n)
    grid.set(key, cell)
  }
  // Keep each board's link targets stable across drags and selection changes.
  for (const [box, refs] of files) {
    const prev = lastFiles.get(box)
    if (prev?.length === refs.length && refs.every((r, i) => r.id === prev[i]!.id && r.name === prev[i]!.name)) {
      files.set(box, prev)
    }
  }
  lastFiles = files
  const lookup = { parents, piled, files }
  lookups.set(nodes, lookup)
  return lookup
}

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
  const branch = useBranch()
  // React Flow's nokey class lets Shift-drag reach the node before box selection.
  const hasBranch = useStore(s => noteLookup(s.nodes).parents.has(id))
  const piled = useStore(s => noteLookup(s.nodes).piled.has(id))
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

  const files = useStore(s => noteLookup(s.nodes).files.get(parentId ?? ''))
  const content = useMemo(() => {
    const parts: ReactNode[] = []
    let offset = 0
    let length = data.text.length
    for (const r of postItRefs(data.text, files?.filter(f => data.text.includes(f.name)))) {
      const { start, value, url, github } = r
      const target = r.file ? targets?.get(r.file) : undefined
      const card = r.card ?? target?.card
      parts.push(data.text.slice(offset, start))
      const label = r.label ?? value
      if (url) {
        parts.push(<WebRef key={start} url={url} label={label} github={github} />)
      } else if (card) {
        parts.push(<CardRef key={start} card={card} label={label} onJump={() => setExpanded(undefined)} />)
      } else if (target && parentId) {
        parts.push(<button key={start} className="note-ref project-ref nodrag" data-tip={`Open ${target.file}`}
          onDoubleClick={e => e.stopPropagation()}
          onClick={e => {
            e.stopPropagation()
            setExpanded(undefined)
            openTab({ box: parentId, path: target.file })
          }}>{label}</button>)
      } else {
        parts.push(value)
      }
      if (url || card || target) length += label.length + (github ? 2 : 0) - value.length
      offset = start + value.length
    }
    parts.push(data.text.slice(offset))
    return { parts, length }
  }, [data.text, files, targets, parentId])

  const finish = () => {
    setExpanded(undefined)
    setEditing(null)
    if (!data.text.trim()) removeNode(id)
  }

  const note = (
    <div
      ref={expanded ? reader : undefined}
      className={expanded ? 'idea expanded-note nodrag nowheel' : `idea${hasBranch ? ' nokey' : ''}${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}${data.by ? ' by-agent' : ''}${isStale(data) ? ' is-stale' : ''}${piled ? ' is-piled' : ''}${data.pinned ? ' is-pinned' : ''}`}
      data-tip={!expanded && isStale(data) && !editing ? `Unchanged for ${daysUnchanged(data)} days` : undefined}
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
      {!expanded && !editing && data.text.trim() && <CardMenu id={id} selected={selected} pinned={data.pinned} onEdit={() => setEditing(id)}
        hasBranch={hasBranch} multipleParents={Array.isArray(data.branchFrom)} onBranch={() => branch(id)} onDisconnect={data.branchFrom ? () => useStore.getState().disconnectBranch(id) : undefined} />}
      {editing ? (
        <textarea
          ref={ref}
          className="nodrag nowheel"
          value={data.text}
          placeholder="An idea…"
          onChange={(e) => updateIdea(id, e.target.value)}
          onBlur={() => { if (!range) finish() }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            const from = e.key === 'Tab' ? id : e.key === 'Enter' && typeof data.branchFrom === 'string' ? data.branchFrom : undefined
            const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey
            if (from && plain && e.repeat) return e.preventDefault()
            if (from && plain && data.text.trim() && !range) {
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.blur()
              branch(from)
              return
            }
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
  return expanded ? <><div className="note-space" />{createPortal(note, document.body)}</> : (
    <>
      {note}
      {!editing && data.text.trim() && <BranchHandle id={id} />}
    </>
  )
}

function WebRef({ url, label, github }: { url: string; label: string; github?: 'pull' | 'issues' }) {
  return (
    <a className={github ? 'note-ref github-ref nodrag' : 'note-ref nodrag'} href={url} target="_blank" rel="noopener noreferrer"
      data-tip={url} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {label}
    </a>
  )
}

function CardRef({ card, label, onJump }: { card: string; label: string; onJump: () => void }) {
  const goTo = useGoToCard()
  return (
    <button className="note-ref card-ref nodrag" data-tip="Go to card"
      onDoubleClick={e => e.stopPropagation()}
      onClick={e => {
        e.stopPropagation()
        goTo(card)
        onJump()
      }}>
      {label}
    </button>
  )
}
