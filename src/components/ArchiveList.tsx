// "12 archived" on a board's header: its archived cards (pelota/archive/), the latest first, each
// with Bring back. They're archived on the canvas (Archive in a card's ⋯ menu) or by agents (archive_note).
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import { bringBack, archiveList, type Archived } from '../sync'
import { ago, shortAgent } from '../util'
import { useFloatingTip } from './FloatingTip'

const KIND: Record<string, string> = { text: 'Document', image: 'Image', conversation: 'Conversation', other: 'File', sketch: 'Sketch', link: 'Link', mcp: 'MCP server' }

export function ArchiveList({ box, count }: { box: string; count: number }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [notes, setNotes] = useState<Archived[] | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const tip = useFloatingTip('Cards taken off the board, kept in pelota/archive/')
  const fail = (e: Error) => useStore.getState().showToast(e.message, { tone: 'error' })
  // Open, or the count changed while open: read them again
  useEffect(() => {
    if (!at) return
    let stopped = false
    archiveList(box).then((n) => !stopped && setNotes(n), fail)
    return () => {
      stopped = true
    }
  }, [at, box, count])
  useEffect(() => {
    if (!at) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (!list.current?.contains(t) && !button.current?.contains(t)) setAt(null)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAt(null)
    // The canvas scrolls or zooms under it: close, like the other menus (scrolling the list itself is fine)
    const wheel = (e: Event) => !list.current?.contains(e.target as Node) && setAt(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    window.addEventListener('wheel', wheel, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('wheel', wheel)
    }
  }, [at])
  return (
    <>
      <button
        ref={button}
        className="archived-count nodrag"
        aria-expanded={!!at}
        {...tip.props}
        onClick={() => {
          tip.hide()
          const r = button.current?.getBoundingClientRect()
          setAt((m) => (m || !r ? null : { x: r.left, y: r.bottom + 6 }))
        }}
      >
        {count} archived
      </button>
      {!at && tip.tip}
      {at &&
        createPortal(
          <div ref={list} className="menu archive-list nowheel" role="dialog" aria-label="Archived" style={{ left: at.x, top: at.y }}>
            {(notes ?? []).map((n) => (
              <div key={n.file} className="archived-note">
                <p>{n.kind === 'note' ? n.text : n.name}</p>
                <span className="archived-meta">
                  {n.kind === 'note' ? shortAgent(n.by ?? 'You') : KIND[n.kind] ?? 'File'} · archived {ago(n.archived)}
                </span>
                <button onClick={() => bringBack(box, n.file).catch(fail)}>Bring back</button>
              </div>
            ))}
            {notes && !notes.length && <span className="archived-meta">Nothing here anymore.</span>}
          </div>,
          document.body,
        )}
    </>
  )
}
