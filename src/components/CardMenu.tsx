import { MoreIcon } from './MoreIcon'
// The ⋯ on a card (shown on hover or when selected) and its menu: Edit and Branch where they
// apply, Pin, Archive, Delete. With other cards of the board selected too, it acts on all of them.
// And the small pin a pinned card shows in its corner.
import { PinIcon } from '@primer/octicons-react'
import { useReactFlow } from '@xyflow/react'
import { useCanvasMenu } from './canvasMove'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import { archiveCards, revealFile } from '../sync'
import type { AppNode } from '../types'

/** Cards the menu can act on: not boards, headings, a board's AGENTS.md, or images and sketches (they have no ⋯: nothing on a picture). */
const menuable = (n: AppNode) => n.type === 'idea' || n.type === 'source' || (n.type === 'file' && !n.data.guide && n.data.kind !== 'image')

/** `editOnly`: a board's AGENTS.md, which can be opened and pinned (just itself), never archived or deleted. */
export function CardMenu({ id, selected, pinned, onEdit, editLabel = 'Edit', editOnly, onBranch, onDisconnect, hasBranch, multipleParents }: { id: string; selected: boolean; pinned?: boolean; onEdit?: () => void; editLabel?: string; editOnly?: boolean; onBranch?: () => void; onDisconnect?: () => void; hasBranch?: boolean; multipleParents?: boolean }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useCanvasMenu(() => setMenu(null), { open: !!menu, trigger: button })
  const { deleteElements } = useReactFlow()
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
        data-tip={menu ? '' : 'More'}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          setMenu((m) => (m ? null : { x: r.left, y: r.bottom + 6 }))
        }}
      >
        <MoreIcon />
      </button>
      {menu &&
        createPortal(
          <div ref={list} className="menu card-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
            {onEdit && (
              <button role="menuitem" onClick={() => pick(onEdit)}>
                {editLabel}
              </button>
            )}
            {onBranch && these().length === 1 && (
              <button role="menuitem" onClick={() => pick(onBranch)}>Branch
                <svg className="branch-key" role="img" aria-label="Tab" width="13" height="10" viewBox="0 0 19 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1.5 7h12m-4.5-4.5L13.5 7 9 11.5M17.5 2v10" />
                </svg>
              </button>
            )}
            {hasBranch && these().length === 1 && (
              <button role="menuitem" onClick={() => pick(() => useStore.getState().tidyBranch(id))}>Tidy branch</button>
            )}
            {onDisconnect && these().length === 1 && (
              <button role="menuitem" onClick={() => pick(onDisconnect)}>{multipleParents ? 'Disconnect all incoming' : 'Disconnect'}</button>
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
