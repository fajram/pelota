import { NodeResizer, useReactFlow, type NodeProps } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CARD_PAD, DEFAULT_SIZE, useStore } from '../store'
import type { PrimerNode as PrimerNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'
import { chooseFolder, revealFolder, unlinkFolder } from '../sync'
import { agentColor, folderName, initials } from '../util'

/**
 * A project box, like a desktop: post-its, files (AGENTS.md first), images, sketches, sources and
 * saved conversations inside belong to it. Agents read it through Primer's MCP server and keep
 * its post-its current, so the next agent picks up from there.
 */
export function PrimerNode({ id, data, selected }: NodeProps<PrimerNodeType>) {
  const editing = useStore((s) => s.editingId === id)
  const isDropTarget = useStore((s) => s.dropTargetId === id)
  // Agents that have worked here: the names signed on its post-its (a string, so it's stable).
  const signers = useStore((s) =>
    [...new Set(s.nodes.flatMap((n) => (n.parentId === id && (n.type === 'idea' || n.type === 'file') && n.data.by ? [n.data.by] : [])))].join('\n'),
  )
  // The smallest the box can be: its content must always fit (a string, so it's stable).
  const fit = useStore((s) => {
    let w = 240
    let h = 140
    for (const n of s.nodes) {
      if (n.parentId !== id || n.type === 'primer') continue
      const d = DEFAULT_SIZE[n.type]
      w = Math.max(w, n.position.x + (n.measured?.width ?? n.width ?? d.w) + CARD_PAD)
      h = Math.max(h, n.position.y + (n.measured?.height ?? n.height ?? d.h) + CARD_PAD)
    }
    return `${Math.ceil(w)},${Math.ceil(h)}`
  })
  const [minWidth, minHeight] = fit.split(',').map(Number) as [number, number]
  const { setEditing, updatePrimer, addIdea, showToast } = useStore.getState()
  // The folder menu renders above the whole canvas (post-its draw above their box).
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const badgeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!folderMenu) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && !badgeRef.current?.contains(t)) setFolderMenu(null)
    }
    const closeNow = () => setFolderMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('wheel', closeNow, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('wheel', closeNow)
    }
  }, [folderMenu])
  const toggleMenu = () => {
    const r = badgeRef.current?.getBoundingClientRect()
    setFolderMenu((m) => (m || !r ? null : { x: r.left, y: r.bottom + 6 }))
  }
  const fail = (e: Error) => showToast(e.message, { tone: 'error' })
  const pick = () => {
    setFolderMenu(null)
    chooseFolder(id).catch(fail)
  }
  const { screenToFlowPosition, getInternalNode } = useReactFlow()
  const ref = useRef<HTMLInputElement>(null)
  useFocusWhenVisible(ref, editing)

  const classes = ['primer', selected && 'is-selected', isDropTarget && 'is-drop-target']
    .filter(Boolean)
    .join(' ')

  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={minWidth}
        minHeight={minHeight}
        lineClassName="frame-resize-line"
        handleClassName="frame-resize-handle"
      />
      <div
        className={classes}
        onDoubleClick={(e) => {
          // Double-click inside the box adds an idea there.
          if (!(e.target as HTMLElement).classList.contains('primer')) return
          e.stopPropagation()
          const at = screenToFlowPosition({ x: e.clientX, y: e.clientY })
          const origin = getInternalNode(id)?.internals.positionAbsolute ?? { x: 0, y: 0 }
          addIdea({ x: at.x - origin.x - 20, y: at.y - origin.y - 16 }, id)
        }}
      >
        <header>
          {editing ? (
            <input
              ref={ref}
              className="primer-title-input nodrag"
              value={data.title}
              placeholder="Project name"
              onChange={(e) => updatePrimer(id, { title: e.target.value })}
              onBlur={() => setEditing(null)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && e.currentTarget.blur()}
            />
          ) : (
            <span className="primer-title" onDoubleClick={() => setEditing(id)}>
              {data.title || <span className="placeholder">Untitled</span>}
            </span>
          )}
          {signers && (
            <span className="box-agents" title={`Worked on by ${signers.split('\n').join(', ')}`}>
              {signers.split('\n').slice(0, 4).map((name) => (
                <span key={name} className="avatar tiny" style={{ background: agentColor(name) }}>
                  {initials(name)}
                </span>
              ))}
            </span>
          )}
          {data.folders.length > 0 ? (
            <span className="folder-wrap">
              <button
                ref={badgeRef}
                className="nodrag folder-badge"
                title={data.folders[0]}
                aria-expanded={!!folderMenu}
                onClick={toggleMenu}
              >
                {folderName(data.folders[0]!)}
              </button>
              {folderMenu &&
                createPortal(
                <div ref={menuRef} className="menu folder-menu" role="menu" style={{ left: folderMenu.x, top: folderMenu.y }}>
                  <span className="menu-path">{data.folders[0]}</span>
                  <button role="menuitem" onClick={pick}>
                    Choose another folder…
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setFolderMenu(null)
                      revealFolder(id, data.folders[0]!).catch(fail)
                    }}
                  >
                    Show in Finder
                  </button>
                  <button
                    role="menuitem"
                    className="danger"
                    onClick={() => {
                      setFolderMenu(null)
                      unlinkFolder(id, data.folders[0]!).catch(fail)
                    }}
                  >
                    Unlink
                  </button>
                </div>,
                document.body,
              )}
            </span>
          ) : (
            <button className="nodrag chip add-folder" onClick={pick} title="Link a folder, like your repo. Agents opened on this board work there.">
              Folder…
            </button>
          )}
        </header>
      </div>
    </>
  )
}
