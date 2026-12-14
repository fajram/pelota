// The ⋯ on a card (shown on hover or when selected) and its menu: Edit and Copy text where they
// apply, Pin, Archive, Delete. With other cards of the board selected too, it acts on all of them.
// And the small pin a pinned card shows in its corner.
import { PinIcon } from '@primer/octicons-react'
import { useReactFlow } from '@xyflow/react'
import { useOnCanvasMove } from './canvasMove'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import { archiveCards, revealFile } from '../sync'
import type { AppNode } from '../types'
import { useFloatingTip } from './FloatingTip'

/** Cards the menu can act on: not boards, headings, a board's AGENTS.md, or images and sketches (they have no ⋯: nothing on a picture). */
const menuable = (n: AppNode) => n.type === 'idea' || n.type === 'source' || (n.type === 'file' && !n.data.guide && n.data.kind !== 'image')

/** `editOnly`: a board's AGENTS.md, which can be opened and pinned (just itself), never archived or deleted. */
export function CardMenu({ id, selected, pinned, onEdit, editLabel = 'Edit', copy, editOnly }: { id: string; selected: boolean; pinned?: boolean; onEdit?: () => void; editLabel?: string; copy?: string; editOnly?: boolean }) {
  const tip = useFloatingTip('More')
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { deleteElements } = useReactFlow()
  // The canvas moves under it: close (React Flow keeps wheel events to itself, so this is its own signal)
  useOnCanvasMove(() => setMenu(null))
  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (!list.current?.contains(t) && !button.current?.contains(t)) setMenu(null)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
    }
  }, [menu])
  const these = () => {
    const nodes = useStore.getState().nodes
    const me = nodes.find((n) => n.id === id)
    const picked = nodes.filter((n) => n.selected && n.parentId === me?.parentId && menuable(n)).map((n) => n.id)
    return selected && picked.length > 1 ? picked : [id]
  }
  const pick = (run: () => void) => {
    setMenu(null)
    run()
  }
  return (
    <>
      <button
        ref={button}
        className="card-more nodrag"
        aria-label="More"
        aria-expanded={!!menu}
        {...(menu ? {} : tip.props)}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          tip.hide()
          const r = e.currentTarget.getBoundingClientRect()
          setMenu((m) => (m ? null : { x: r.left, y: r.bottom + 6 }))
        }}
      >
        {/* The same three dots as the agents' menu in the top bar */}
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
          <circle cx="3.25" cy="8" r="1.5" />
          <circle cx="8" cy="8" r="1.5" />
          <circle cx="12.75" cy="8" r="1.5" />
        </svg>
      </button>
      {!menu && tip.tip}
      {menu &&
        createPortal(
          <div ref={list} className="menu card-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
            {onEdit && (
              <button role="menuitem" onClick={() => pick(onEdit)}>
                {editLabel}
              </button>
            )}
            {copy !== undefined && (
              <button role="menuitem" onClick={() => pick(() => void navigator.clipboard.writeText(copy).then(() => useStore.getState().showToast('Copied the text')))}>
                Copy text
              </button>
            )}
            {!editOnly && these().length === 1 && (
              <button role="menuitem" onClick={() => pick(() => void revealFile(id).catch((err: Error) => useStore.getState().showToast(err.message, { tone: 'error' })))}>
                Show in Finder
              </button>
            )}
            <button role="menuitem" onClick={() => pick(() => useStore.getState().togglePin(editOnly ? [id] : these()))}>
              {pinned ? 'Unpin' : 'Pin'}
            </button>
            {!editOnly && (
              <>
                <button role="menuitem" onClick={() => pick(() => void archiveCards(these()))}>
                  Archive
                </button>
                <button role="menuitem" className="danger" onClick={() => pick(() => void deleteElements({ nodes: these().map((n) => ({ id: n })) }))}>
                  Delete
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}

/** Pinned by the person: a small pin in the card's corner. */
export const PinMark = () => (
  <span className="card-pin" aria-label="Pinned">
    <PinIcon size={12} />
  </span>
)
