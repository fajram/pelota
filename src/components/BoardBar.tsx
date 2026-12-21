import { ChevronDownIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { api, deleteBoard, newBoard, renameBoard, saveBoardName, setCanvasArchived, switchBoard } from '../sync'

/** Top-left: the open canvas's name (click to rename) and a menu to switch, add or delete canvases. */
export function BoardBar() {
  const boards = useStore((s) => s.boards)
  const boardId = useStore((s) => s.boardId)
  const board = boards.find((b) => b.id === boardId)
  const [renaming, setRenaming] = useState(false)
  const [menu, setMenu] = useState(false)
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const barRef = useRef<HTMLDivElement>(null)

  // A new board starts with its name selected, ready to type over.
  const fresh = useStore((s) => s.freshBoardId === boardId)
  const [prevBoardId, setPrevBoardId] = useState(boardId)
  if (prevBoardId !== boardId) {
    setPrevBoardId(boardId)
    setRenaming(fresh || !board?.name)
  }
  useEffect(() => {
    if (renaming) inputRef.current?.select()
  }, [renaming])

  // Pelota turned starting at login on by itself (its first run): say so, once.
  useEffect(() => {
    void api<{ on: boolean; auto: boolean }>('/login-item').then(
      (r) => r.auto && useStore.getState().showToast('Pelota now starts when you log in, so it’s always running. To turn that off: npx pelota --no-login'),
      () => {},
    )
  }, [])

  // Close the menu on outside click.
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => !barRef.current?.contains(e.target as Node) && setMenu(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])

  if (!board) return null
  const nameOf = (name: string, i = boards.findIndex((b) => b.id === board.id)) => name.trim() || `Canvas — ${i + 1}`

  const active = boards.filter(b => !b.archived)
  const archived = boards.filter(b => b.archived)
  const search = query.trim().toLowerCase()
  const matches = (b: typeof board) => nameOf(b.name, boards.indexOf(b)).toLowerCase().includes(search)
  const visible = active.filter(matches)
  const hidden = archived.filter(matches)
  const label = (b: typeof board) => nameOf(b.name, boards.indexOf(b))

  return (
    <div className="board-bar" ref={barRef}>
      {renaming ? (
        // The field is as wide as its text (an invisible copy sizes it), like the name it replaces.
        <span className="board-name-wrap is-editing">
          <span className="board-name board-name-sizer" aria-hidden>
            {board.name || 'Name this canvas'}
          </span>
          <input
            ref={inputRef}
            className="board-name"
            value={board.name}
            placeholder="Name this canvas"
            aria-label="Canvas name"
            onChange={(e) => renameBoard(e.target.value)}
            onBlur={() => {
              setRenaming(false)
              saveBoardName()
            }}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && e.currentTarget.blur()}
          />
        </span>
      ) : (
        <span className="board-name-wrap">
          <button className="board-name" onClick={() => setRenaming(true)}>
            {nameOf(board.name)}
          </button>
          <span className="tip" role="tooltip">Rename canvas</span>
        </span>
      )}
      <button className="board-switch" onClick={() => {
        setQuery('')
        setShowArchived(false)
        setMenu(!menu)
      }} aria-expanded={menu} aria-label="Canvases">
        <ChevronDownIcon size={12} />
        {!menu && <span className="tip" role="tooltip">Canvases</span>}
      </button>
      {menu && (
        <div className="menu board-menu" role="menu" onKeyDown={e => {
          if (e.key === 'Escape') setMenu(false)
        }}>
          {boards.length >= 6 && <input type="search" className="canvas-search" aria-label="Search canvases"
            placeholder="Search canvases" value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && visible[0]) {
                void switchBoard(visible[0].id)
                setMenu(false)
              }
            }} />}
          <div className="canvas-list">
          {visible.map(b => (
            <div key={b.id} className={`board-row${b.id === boardId ? ' is-current' : ''}`}>
              <button
                role="menuitemradio"
                aria-checked={b.id === boardId}
                onClick={() => {
                  switchBoard(b.id)
                  setMenu(false)
                }}
              >
                {label(b)}
              </button>
              {active.length > 1 && <>
                <button className="board-archive" aria-label={`Archive “${label(b)}”`} onClick={() => {
                  void setCanvasArchived(b.id, true)
                  setMenu(false)
                }}>Archive</button>
                <button
                  className="board-delete"
                  aria-label={`Delete “${label(b)}”`}
                  onClick={() => {
                    if (window.confirm(`Delete “${label(b)}” and its boards? Their board files go to the Trash; your projects’ own files stay.`)) deleteBoard(b.id)
                    setMenu(false)
                  }}
                >
                  Delete
                </button>
              </>}
            </div>
          ))}
          {!visible.length && !hidden.length && <p className="canvas-none">No matching canvases</p>}
          {hidden.length > 0 && <>
            <button className="canvas-archived" aria-expanded={showArchived || !!search} onClick={() => setShowArchived(!showArchived)}>
              Archived ({hidden.length}) <ChevronDownIcon size={12} />
            </button>
            {(showArchived || search) && hidden.map(b => (
              <button key={b.id} className="canvas-restore" aria-label={`Restore “${label(b)}”`} onClick={() => {
                void setCanvasArchived(b.id, false)
                setMenu(false)
              }}>
                <span>{label(b)}</span> Restore
              </button>
            ))}
          </>}
          </div>
          <button
            className="board-new"
            onClick={() => {
              newBoard()
              setMenu(false)
            }}
          >
            New canvas
          </button>
        </div>
      )}
    </div>
  )
}
