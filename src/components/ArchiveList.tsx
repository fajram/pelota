// A board's archived cards (opened from the ⋯ beside its title, BoardMore) (pelota/archive/), the latest first, each
// with Restore. They're archived on the canvas (Archive in a card's ⋯ menu) or by agents (archive_note).
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import { bringBack, archiveList, type Archived } from '../sync'
import { ago, shortAgent } from '../util'
import { useOnCanvasMove } from './canvasMove'

const KIND: Record<string, string> = { text: 'Document', image: 'Image', conversation: 'Conversation', other: 'File', sketch: 'Sketch', link: 'Link', mcp: 'MCP server' }

export function ArchiveList({ box, count, at, onClose }: { box: string; count: number; at: { x: number; y: number }; onClose: () => void }) {
  const [notes, setNotes] = useState<Archived[] | null>(null)
  const list = useRef<HTMLDivElement>(null)
  // The canvas moves under it (scroll, pinch, drag, the zoom buttons): close, like the other menus.
  // React Flow keeps wheel events to itself, so this is its own signal, not a wheel listener.
  useOnCanvasMove(onClose)
  const fail = (e: Error) => useStore.getState().showToast(e.message, { tone: 'error' })
  // Open, or the count changed while open: read them again
  useEffect(() => {
    let stopped = false
    archiveList(box).then((n) => !stopped && setNotes(n), fail)
    return () => {
      stopped = true
    }
  }, [box, count])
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
  return (
    <>
      {createPortal(
          <div ref={list} className="menu archive-list nowheel" role="dialog" aria-label="Archived" style={{ left: at.x, top: at.y }}>
            {(notes ?? []).map((n) => (
              <div key={n.file} className="archived-note">
                <p>{n.kind === 'note' ? n.text : n.name}</p>
                <span className="archived-meta">
                  {n.kind === 'note' ? shortAgent(n.by ?? 'You') : KIND[n.kind] ?? 'File'} · archived {ago(n.archived)}
                </span>
                <button onClick={() => bringBack(box, n.file).catch(fail)}>Restore</button>
              </div>
            ))}
            {notes && !notes.length && <span className="archived-meta">Nothing archived.</span>}
          </div>,
          document.body,
        )}
    </>
  )
}
