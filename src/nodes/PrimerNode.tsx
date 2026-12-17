import { useBoardAgents } from '../installedAgents'
import { useBoardLinks } from '../noteLinks'
import { XIcon } from '@primer/octicons-react'
import { NodeResizer, useReactFlow, type NodeProps } from '@xyflow/react'
import { useCanvasMenu } from '../components/canvasMove'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BOX_HEADER, CARD_PAD, DEFAULT_SIZE, useStore } from '../store'
import type { PrimerNode as PrimerNodeType } from '../types'
import { useFocusWhenVisible } from '../useFocusWhenVisible'
import { BoardAgents } from '../components/BoardAgents'
import { BoardMore } from '../components/BoardMore'
import { changedLine, useRunning } from '../running'
import { boardGit, chooseFolder, keepOutOfGit, openEditor, revealFolder, type GitState } from '../sync'
import { closeSampleTip, endStartTip, folderName, keepInHome, keptInHome, sampleTipClosed, startTipDone } from '../util'
import { MoreIcon } from '../components/MoreIcon'
import { AgentIcon } from '../components/AgentIcon'
import { useFloatingTip } from '../components/FloatingTip'

/**
 * A project box, like a desktop: it is a folder, and the post-its, files (AGENTS.md first),
 * images, sketches, sources and saved conversations inside are files in it. Agents read it through Pelota's MCP server and keep
 * its post-its current, so the next agent picks up from there.
 */
/** Where the board stands with git. Pelota never commits it: sharing is the person's own `git add`. */
const GIT_NOTE: Record<GitState, string> = {
  none: '',
  untracked: 'Commit and push pelota/ to share.\nGit ignores conversations by default.',
  excluded: 'Git ignores this board on this Mac.',
  tracked: 'Board files are staged or tracked.\nGit ignores conversations by default.',
  ignored: 'This project’s Git rules ignore the board.',
}

export function PrimerNode({ id, data, selected }: NodeProps<PrimerNodeType>) {
  useBoardLinks(id, data.folder)
  const editing = useStore((s) => s.editingId === id)
  const isDropTarget = useStore((s) => s.dropTargetId === id)
  const choices = useBoardAgents()
  // Agents that have worked here: those opened on it from this board, and the names signed on its
  // cards (a string, so it's stable).
  const signers = useStore((s) =>
    [...new Set([...(data.agents ?? []), ...s.nodes.flatMap((n) => (n.parentId === id && (n.type === 'idea' || n.type === 'file') && n.data.by ? [n.data.by] : []))])].join('\n'),
  )
  // The ones running in its folder right now, each with the files its session has changed
  const running = useRunning().filter((r) => r.box === id)
  const agents = [...new Set([...running.map((r) => r.agent), ...(signers ? signers.split('\n') : [])])]
  const agentsTip = useFloatingTip(
    [...running.map((r) => `${r.agent} is working here${changedLine(r) ? `: ${changedLine(r)}` : ''}`), ...(signers ? [`Worked on by ${signers.split('\n').join(', ')}`] : [])].join('\n'),
  )
  const warning = data.missing ? 'Folder missing' : data.conflict ? 'Layout in conflict' : data.newer ? 'Needs a newer Pelota' : null
  const badgeTip = useFloatingTip(
    data.missing ? `${data.folder} isn't there anymore` : data.conflict ? `pelota/.board.json or board.canvas in ${data.folder} can't be read, usually a git merge conflict. Fix it in your editor and the board's layout comes back. Nothing is written over it.` : data.newer ? `This board was saved by a newer Pelota. Update (npx pelota@latest) and its layout is saved again; until then, moving cards here isn't kept.` : `Board options\n${data.folder}`,
  )
  const pathTip = useFloatingTip(data.folder ?? '', true) // above the path, clear of the menu's items
  // The smallest the box can be: its content must always fit (a string, so it's stable).
  // A board still in Pelota's own folder (~/Pelota) asks where its project lives, until it has cards
  // or the person chose to keep it there.
  const unplaced = !data.missing && (!data.folder || !!data.workspace)
  const empty = useStore((s) => !s.nodes.some((n) => n.parentId === id && !(n.type === 'file' && n.data.guide)))
  const [kept, setKept] = useState(() => keptInHome().includes(id))
  const askWhere = unplaced && empty && !kept
  // The sample board says what to try, until an agent has been opened on it or the person closes that.
  const [tipClosed, setTipClosed] = useState(sampleTipClosed)
  const sampleTip = !!data.sample && !data.agents?.length && !tipClosed
  // A new board says what comes next, once: start with the canvas. Shown while the board has no
  // post-its and no agent has worked anywhere on this canvas; closed for good by its ×, or by the
  // first agent (opened, running, or having signed a card).
  const [startDone, setStartDone] = useState(startTipDone)
  const agentsSeen = useStore((s) => s.nodes.some((n) => (n.type === 'primer' && !!n.data.agents?.length) || ((n.type === 'idea' || n.type === 'file') && !!n.data.by)))
  const anyRunning = useRunning().length > 0
  const hasNotes = useStore((s) => s.nodes.some((n) => n.parentId === id && n.type === 'idea'))
  useEffect(() => {
    // Remembered, so it stays away on a canvas where no agent has worked
    if (agentsSeen || anyRunning) endStartTip()
  }, [agentsSeen, anyRunning])
  const startTip = !startDone && !agentsSeen && !anyRunning && !data.sample && !data.missing && !!data.folder && !askWhere && !hasNotes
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
  // Whether the board is in git. Asked for when the board appears and again when the pointer reaches
  // its folder, so the menu opens whole (the switch doesn't arrive a moment after the rest), and once
  // more as it opens, for what changed in a terminal meanwhile.
  const [git, setGit] = useState<GitState>('none')
  const hasFolder = !data.missing && !!data.folder
  const menuOpen = !!folderMenu
  const askGit = () => {
    if (hasFolder) boardGit(id).then(setGit).catch(() => undefined)
  }
  useEffect(() => {
    if (hasFolder) boardGit(id).then(setGit).catch(() => undefined)
  }, [id, hasFolder, data.folder, menuOpen])
  const badgeRef = useRef<HTMLButtonElement>(null)
  const menuRef = useCanvasMenu(() => setFolderMenu(null), { open: menuOpen, trigger: badgeRef })
  const toggleMenu = () => {
    const r = badgeRef.current?.getBoundingClientRect()
    setFolderMenu((m) => (m || !r ? null : { x: Math.max(8, Math.min(r.right - 264, window.innerWidth - 272)), y: r.bottom + 6 }))
  }
  const fail = (e: Error) => showToast(e.message, { tone: 'error' })
  const pick = () => {
    setFolderMenu(null)
    chooseFolder(id)
      .then((r) => r?.how === 'shown' && showToast(`Showing the board in ${folderName(r.folder)}. The old folder keeps its files.`))
      .catch(fail)
  }
  const { screenToFlowPosition, getInternalNode, deleteElements } = useReactFlow()
  const ref = useRef<HTMLInputElement>(null)
  useFocusWhenVisible(ref, editing)

  const classes = ['primer', selected && 'is-selected', isDropTarget && 'is-drop-target']
    .filter(Boolean)
    .join(' ')

  return (
    <>
      <NodeResizer
        isVisible={selected}
        onResizeStart={() => useStore.getState().checkpoint()}
        minWidth={minWidth}
        minHeight={minHeight}
        lineClassName="frame-resize-line"
        handleClassName="frame-resize-handle"
      />
      {sampleTip && (
        <div className="sample-tip nodrag" role="note">
          <p>
            <b>A sample project:</b> a tiny tip calculator in ~/Pelota/{folderName(data.folder)}.
            <br />
            Change 15% on Claude Code’s post-it to what you’d tip.
            {choices.some((a) => a.installed) ? ' Choose an agent under ⋯ → Agents and ask it to build the next step.' : ' Double-click the board to add your own post-it.'}
          </p>
          <button
            className="sample-tip-close"
            aria-label="Close"
            onClick={() => {
              closeSampleTip()
              setTipClosed(true)
            }}
          >
            <XIcon size={16} />
          </button>
        </div>
      )}
      {startTip && (
        <div className="sample-tip start-tip nodrag" role="note">
          <p>Sketch an idea, drop a screenshot or double-click to write a post-it.</p>
          <button
            className="sample-tip-close"
            aria-label="Close"
            onClick={() => {
              endStartTip()
              setStartDone(true)
            }}
          >
            <XIcon size={16} />
          </button>
        </div>
      )}
      <div
        className={classes}
        onDoubleClick={(e) => {
          // Double-click inside the box adds an idea there.
          if (!(e.target as HTMLElement).classList.contains('primer')) return
          e.stopPropagation()
          const at = screenToFlowPosition({ x: e.clientX, y: e.clientY })
          const origin = getInternalNode(id)?.internals.positionAbsolute ?? { x: 0, y: 0 }
          addIdea({ x: Math.max(CARD_PAD, at.x - origin.x - 20), y: Math.max(BOX_HEADER, at.y - origin.y - 16) }, id)
        }}
      >
        <header>
          <span className="title-group">
            {editing ? (
              <input
                ref={ref}
                className="primer-title-input nodrag"
                value={data.title}
                placeholder="Board name"
                onChange={(e) => updatePrimer(id, { title: e.target.value })}
                onBlur={() => setEditing(null)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && e.currentTarget.blur()}
              />
            ) : (
              <span className="primer-title" onDoubleClick={() => setEditing(id)}>
                {data.title || <span className="placeholder">Untitled</span>}
              </span>
            )}
            {/* An icon each for what changed (with a blue dot), what's pinned and what's archived: there when it has something */}
            <BoardMore box={id} archived={data.archived ?? 0} />
          </span>
          {agents.length > 0 && (
            <span className="box-agents" {...agentsTip.props}>
              {agents.slice(0, 4).map((name) => (
                <span key={name} className={`box-agent${running.some((r) => r.agent === name) ? ' is-running' : ''}`}>
                  <AgentIcon name={name} tiny />
                </span>
              ))}
              {agentsTip.tip}
            </span>
          )}
          {askWhere && (
            <span className="board-where nodrag">
              <button
                className="link subtle"
                title={`Keep it in ${data.folder || '~/Pelota'}`}
                onClick={() => {
                  keepInHome(id)
                  setKept(true)
                }}
              >
                Keep in ~/Pelota
              </button>
              <button className="button primary small" onClick={pick} title="Put this board in your project's folder, next to its code">
                Choose folder…
              </button>
            </span>
          )}
          {(data.folder || unplaced) && !askWhere && (
            <span className="folder-wrap">
              <button
                ref={badgeRef}
                className={`nodrag folder-badge${warning ? ' is-missing' : ''}`}
                {...(folderMenu ? {} : badgeTip.props)}
                onPointerEnter={(e) => {
                  askGit()
                  if (!folderMenu) badgeTip.props.onPointerEnter(e)
                }}
                aria-label={warning ?? 'Board options'}
                aria-description={data.folder}
                aria-haspopup="menu"
                aria-expanded={!!folderMenu}
                onClick={() => {
                  badgeTip.hide()
                  toggleMenu()
                }}
              >
                {warning ?? <MoreIcon />}
              </button>
              {!folderMenu && badgeTip.tip}
              {folderMenu &&
                createPortal(
                  <div ref={menuRef} className="menu folder-menu" role="menu" aria-label="Board options" style={{ left: folderMenu.x, top: folderMenu.y }}>
                    {data.folder && (
                      // The end of the path is what tells folders apart: cut it at the front, the whole of it on hover
                      <span className="menu-path" {...pathTip.props}>
                        <bdi>{data.folder}</bdi>
                        {pathTip.tip}
                      </span>
                    )}
                    {!data.missing && data.folder && (
                      <BoardAgents boxId={id} agents={choices} close={() => setFolderMenu(null)} />
                    )}
                    {!data.missing && data.folder && (
                      <button role="menuitem" onClick={() => {
                        setFolderMenu(null)
                        openEditor({ box: id }).catch(fail)
                      }}>
                        Open in Editor
                      </button>
                    )}
                    {!data.missing && data.folder && (
                      <button
                        role="menuitem"
                        onClick={() => {
                          setFolderMenu(null)
                          revealFolder(id).catch(fail)
                        }}
                      >
                        Show in Finder
                      </button>
                    )}
                    <button role="menuitem" onClick={pick}>
                      {data.missing ? 'Find the folder…' : 'Change folder…'}
                    </button>
                    {!data.missing && (
                      <button role="menuitem" aria-keyshortcuts="S" onClick={() => {
                        setFolderMenu(null)
                        const width = getInternalNode(id)?.measured.width ?? 0
                        const x = Math.max(CARD_PAD, width - CARD_PAD - DEFAULT_SIZE.source.w)
                        useStore.getState().addSource({ x, y: BOX_HEADER }, id)
                      }}>
                        Add MCP server…
                      </button>
                    )}
                    {!data.missing && git !== 'none' && (
                      // One switch, with a line under it on what its position means. It can't be moved when
                      // the board is committed, or when the project's own ignore rules keep it out.
                      <button
                        role="menuitemcheckbox"
                        className="git-switch"
                        aria-checked={git === 'untracked' || git === 'tracked'}
                        disabled={git === 'tracked' || git === 'ignored'}
                        onClick={() => keepOutOfGit(id, git === 'untracked').then(setGit).catch(fail)}
                      >
                        <span className="git-switch-label">Share through Git</span>
                        <span className="switch" aria-hidden="true" />
                        <span className="git-note">{GIT_NOTE[git]}</span>
                      </button>
                    )}
                    {data.missing && (
                      // Its folder isn't anywhere Pelota can see: let it go (Undo brings it back)
                      <button
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          setFolderMenu(null)
                          void deleteElements({ nodes: [{ id }] })
                        }}
                      >
                        Delete board
                      </button>
                    )}
                  </div>,
                  document.body,
                )}
            </span>
          )}
        </header>
      </div>
    </>
  )
}
