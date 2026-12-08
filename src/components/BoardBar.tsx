import { ChevronDownIcon, TrashIcon } from '@primer/octicons-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { api, deleteBoard, newBoard, renameBoard, switchBoard } from '../sync'

/** Top-left: the open canvas's name (click to rename) and a menu to switch, add or delete canvases. */
export function BoardBar() {
  const boards = useStore((s) => s.boards)
  const boardId = useStore((s) => s.boardId)
  const offline = useStore((s) => s.offline)
  const board = boards.find((b) => b.id === boardId)
  const [renaming, setRenaming] = useState(false)
  const [menu, setMenu] = useState(false)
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
      (r) => r.auto && useStore.getState().showToast('Pelota now starts when you log in, so it’s always running. To turn that off: npx pelota --uninstall'),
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
  const nameOf = (name: string, i = boards.findIndex((b) => b.id === board.id)) => name.trim() || `Canvas #${i + 1}`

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
            onBlur={() => setRenaming(false)}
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
      <button className="board-switch" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-label="Canvases">
        <ChevronDownIcon size={12} />
        {!menu && <span className="tip" role="tooltip">Canvases</span>}
      </button>
      {offline && <span className="offline">Not saving: Pelota isn't running</span>}
      {menu && (
        <div className="menu board-menu" role="menu">
          {boards.map((b, i) => (
            <div key={b.id} className={`board-row${b.id === boardId ? ' is-current' : ''}`}>
              <button
                role="menuitemradio"
                aria-checked={b.id === boardId}
                onClick={() => {
                  switchBoard(b.id)
                  setMenu(false)
                }}
              >
                {nameOf(b.name, i)}
              </button>
              {boards.length > 1 && (
                <button
                  className="board-delete"
                  aria-label={`Delete “${nameOf(b.name, i)}”`}
                  onClick={() => {
                    if (window.confirm(`Delete “${nameOf(b.name, i)}”? Its boards’ folders and files stay where they are.`)) deleteBoard(b.id)
                    setMenu(false)
                  }}
                >
                  <TrashIcon size={14} />
                  <span className="tip" role="tooltip">Delete canvas</span>
                </button>
              )}
            </div>
          ))}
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
