// A board's changed cards, or its pinned ones (opened from the icons beside its title, BoardMore):
// a list of those cards, and pressing one takes you to it on the canvas. A change has Clear (it's
// seen), and the list Clear all; a pinned card has Unpin.
import { useReactFlow } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { isPinned, useStore } from '../store'
import { isChanged, lastCard, previousNote, rememberCard } from '../seen'
import type { AppNode } from '../types'
import { shortAgent } from '../util'
import { useOnCanvasMove } from './canvasMove'

const KIND: Record<string, string> = { text: 'Document', image: 'Image', conversation: 'Conversation', other: 'File' }

/** A card in a line: what it says, or its file's name. */
function titleOf(n: AppNode): string {
  if (n.type === 'idea') return n.data.text.trim()
  if (n.type === 'file') return n.data.name
  if (n.type === 'drawing') return 'Sketch'
  if (n.type === 'source') return n.data.kind === 'mcp' ? n.data.name || n.data.url : n.data.url
  return ''
}
/** Who wrote it, or what kind of card it is. */
function metaOf(n: AppNode): string {
  if (n.type === 'idea') return shortAgent(n.data.by ?? 'You')
  if (n.type === 'file') return n.data.guide ? 'Instructions' : (KIND[n.data.kind] ?? 'File')
  if (n.type === 'drawing') return 'Sketch'
  return n.type === 'source' && n.data.kind === 'mcp' ? 'MCP server' : 'Link'
}

// Keep changes to the work ahead of automatically saved transcripts.
function priority(n: AppNode) {
  if (n.type === 'file' && n.data.kind === 'conversation') return 3
  if (isPinned(n)) return 0
  return n.type === 'idea' ? 1 : 2
}

/** The list, at `at` on the screen; `onClose` when it should go (a click elsewhere, Escape, the canvas moving, going to a card). */
export function CardList({ box, kind, at, onClose }: { box: string; kind: 'changes' | 'pinned'; at: { x: number; y: number }; onClose: () => void }) {
  // The row under the pointer: its card is outlined on the board, so you see where it is before going
  const [pointed, setPointed] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const { getViewport, setCenter } = useReactFlow()
  const [lastId] = useState(() => kind === 'changes' ? lastCard(box) : null)
  const last = useStore((s) => lastId ? s.nodes.find((n) => n.id === lastId && n.parentId === box) : undefined)
  const cards = useStore(
    useShallow((s) => {
      const seen = s.seen[box]
      const rows = s.nodes.filter((n) => n.parentId === box && (kind === 'pinned' ? isPinned(n) : isChanged(seen, n)))
      return kind === 'changes' ? rows.sort((a, b) => priority(a) - priority(b)) : rows
    }),
  )
  // Cards that are gone since the board was last seen: counted, with nowhere to go to
  const removed = useStore((s) => (kind === 'changes' && s.seen[box] ? Object.keys(s.seen[box]!).filter((id) => !s.nodes.some((n) => n.id === id && n.parentId === box)).length : 0))
  const seenBox = useStore((s) => s.seen[box])
  const resume = last && !isChanged(seenBox, last) ? last : undefined
  const separate = last && (resume || cards.length + removed > 1)
  useOnCanvasMove(onClose)
  useEffect(() => {
    const close = (e: Event) => !list.current?.contains(e.target as Node) && onClose()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
    }
  }, [onClose])

  /** Select the card and bring it into view: the canvas only moves when it's off screen or too small to read. */
  const goTo = (card: AppNode) => {
    onClose()
    const { nodes, bringToFront } = useStore.getState()
    const board = nodes.find((n) => n.id === box)
    if (!board) return
    rememberCard(box, card.id)
    useStore.setState({ nodes: nodes.map((n) => (n.selected !== (n.id === card.id) ? { ...n, selected: n.id === card.id } : n)) })
    bringToFront(card.id)
    const w = card.measured?.width ?? card.width ?? 160
    const h = card.measured?.height ?? card.height ?? 160
    const x = board.position.x + card.position.x
    const y = board.position.y + card.position.y
    const view = getViewport()
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    const left = x * view.zoom + view.x
    const top = y * view.zoom + view.y
    const inView = !!pane && left >= 0 && top >= 60 && left + w * view.zoom <= pane.width && top + h * view.zoom <= pane.height
    if (inView && view.zoom >= 0.5) return
    void setCenter(x + w / 2, y + h / 2, { zoom: view.zoom >= 0.5 ? view.zoom : 1, duration: 300 })
  }
  const clear = (ids?: string[]) => useStore.getState().markSeen(box, ids)

  const row = (n: AppNode) => {
    const before = kind === 'changes' && n !== resume && previousNote(seenBox, n)
    return (
      <div
        key={n.id}
        className={`archived-note is-link${n === resume ? ' resume-card' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => goTo(n)}
        onPointerEnter={() => setPointed(n.id)}
        onPointerLeave={() => setPointed((p) => (p === n.id ? null : p))}
        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && goTo(n)}
      >
        <p>{titleOf(n)}</p>
        {before && <p className="previous-note" title={before}>Was “{before}”</p>}
        <span className="archived-meta">
          {n === last && 'Last viewed · '}
          {metaOf(n)}
          {kind === 'changes' && n !== resume && ` · ${seenBox && n.id in seenBox ? 'changed' : 'new'}`}
        </span>
        {kind === 'changes' && n !== resume && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              clear([n.id])
            }}
          >
            Clear
          </button>
        )}
        {kind === 'pinned' && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              setPointed(null)
              // One undo step (⌘Z), as from the card's own menu
              useStore.getState().togglePin([n.id])
            }}
          >
            Unpin
          </button>
        )}
      </div>
    )
  }

  return createPortal(
    <div ref={list} className={`card-list is-${kind} nowheel`} onPointerLeave={() => setPointed(null)} role="dialog" aria-label={kind === 'changes' ? 'Changes' : 'Pinned'} style={{ left: at.x, top: at.y }}>
      {pointed && (pointed === last?.id || cards.some((n) => n.id === pointed)) && (
        <style>{`.react-flow__node[data-id="${CSS.escape(pointed)}"] :is(.idea, .source, .file-card) { box-shadow: 0 0 0 1.5px var(--accent), var(--shadow) !important; border-color: transparent !important; opacity: 1 !important; } .react-flow__node[data-id="${CSS.escape(pointed)}"] .drawing path { stroke: var(--accent) !important; }`}</style>
      )}
      {separate && <div className="menu archive-list last-viewed-panel">{row(last)}</div>}
      <div className="menu archive-list">
        {cards.map((n) => separate && n === last ? null : row(n))}
        {!cards.length && !removed && <span className="archived-meta">{kind === 'changes' ? 'Nothing has changed since you last looked.' : 'Nothing pinned.\nPin a card from its ⋯ menu to keep it in view.'}</span>}
        {kind === 'changes' && (cards.length > 0 || removed > 0) && (
          <div className="card-list-foot">
            <span className="archived-meta">{removed > 0 ? `${removed} removed` : ''}</span>
            <button
              onClick={() => {
                onClose()
                clear()
              }}
            >
              Clear all
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
