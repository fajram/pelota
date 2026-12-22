import { canvasCenter } from './util'
import { FloatingTip } from './components/FloatingTip'
import { useAgentDiscovery } from './installedAgents'
import { useContributors } from './contributors'
import { FileIcon, HeadingIcon, NoteIcon, PaperclipIcon, PencilIcon, ProjectIcon, SmileyIcon, XIcon } from '@primer/octicons-react'
import {
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useViewportStore, useOptionsStore,
  type NodeTypes,
  type Viewport,
} from '@xyflow/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BoardBar } from './components/BoardBar'
import { FileViewer } from './components/DocumentPanel'
import { ZoomControl } from './components/ZoomControl'
import { PencilLayer } from './components/PencilLayer'
import { useCanvasInput } from './useCanvasInput'
import { useCardDrag } from './useCardDrag'
import { selectBoard, useCanvasPlacement } from './useCanvasPlacement'
import { TidyBar } from './components/TidyBar'
import { RunningButton } from './components/RunningButton'
import { pathOf } from './sketch'
import { DrawingNode } from './nodes/DrawingNode'
import { FileNode } from './nodes/FileNode'
import { HeadingNode } from './nodes/HeadingNode'
import { IdeaNode } from './nodes/IdeaNode'
import { PrimerNode } from './nodes/PrimerNode'
import { SourceNode } from './nodes/SourceNode'
import { useStore } from './store'
import { canvasMoved } from './components/canvasMove'
import { startSync, trySample, openProject } from './sync'
import { lastCard } from './seen'
import type { AppNode } from './types'

const nodeTypes: NodeTypes = { idea: IdeaNode, source: SourceNode, primer: PrimerNode, file: FileNode, drawing: DrawingNode, heading: HeadingNode }
// React Flow reconfigures gesture handlers when this array changes.
const PAN_BUTTONS = [1, 2]
const TOAST_MS = 5000

/** Where the top bar (canvas switcher and toolbar) ends, with a little air below it. */
const TOP_BAR = 76

// Start loading before React mounts. Strict Mode can run mount effects twice.
const startup = startSync().then(() => '', (e: unknown) => e instanceof Error ? e.message : 'error')

export default function App() {
  useAgentDiscovery()
  const loaded = useStore((s) => s.loaded)
  const offline = useStore((s) => s.offline)
  const [error, setError] = useState('')
  useEffect(() => {
    void startup.then(setError)
  }, [])
  if (!loaded) return <p className="loading">{error ? `Couldn't load Pelota: ${error}` : 'Loading…'}</p>
  return (
    <ReactFlowProvider>
      <Board />
      {/* The logo alone, no word: a ball in mid-bounce with its path behind it. Pressing it opens the site. */}
      <a className="brand" href="https://www.pelota.dev" target="_blank" rel="noreferrer" data-tip="pelota.dev">
        <svg className="brand-mark" viewBox="0 0 27 20" role="img" aria-label="Pelota, open pelota.dev">
          <path d="M1 7A12 12 0 0 1 11.25 19A12 12 0 0 1 15.41 9.92" />
          <circle cx="22" cy="7" r="4" />
        </svg>
      </a>
      <div className="topbar">
        <BoardBar />
        <Toolbar />
        <RunningButton />
      </div>
      {offline && <p className="offline">Not saving: Pelota isn't running</p>}
      <ZoomControl />
      <FileViewer />
      <Toast />
      <FloatingTip />
    </ReactFlowProvider>
  )
}

function savedView(key: string): Viewport | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Viewport | null
    if (v && [v.x, v.y, v.zoom].every(Number.isFinite) && v.zoom >= 0.2 && v.zoom <= 1) return v
  } catch { /* Fall back to fitting the canvas. */ }
}

function useCanvasView(key: string, populated: boolean) {
  const initial = useMemo(() => savedView(key), [key])
  const latest = useRef<Viewport | null>(null)
  const remember = useCallback(() => {
    if (latest.current) localStorage.setItem(key, JSON.stringify(latest.current))
    latest.current = null
  }, [key])
  // React Flow delays move-end during scrolling. Capture the last frame on exit too.
  useEffect(() => {
    if (!populated) {
      localStorage.removeItem(key)
      return
    }
    window.addEventListener('pagehide', remember)
    return () => {
      window.removeEventListener('pagehide', remember)
      remember()
    }
  }, [key, populated, remember])
  const track = useCallback((v: Viewport) => { latest.current = v }, [])
  return { defaultViewport: initial, fitView: !initial, onViewportChange: populated ? track : undefined, onMoveEnd: remember }
}

// Keep the ring at 1.5 screen pixels without rerendering the board on zoom.
function SelectionRing() {
  const zoom = useViewportStore(s => s.transform[2])
  const root = useOptionsStore(s => s.domNode)
  useLayoutEffect(() => {
    root?.style.setProperty('--selection-width', 1.5 / zoom + 'px')
  }, [root, zoom])
  return null
}

function Board() {
  const nodes = useStore((s) => s.nodes)
  const boardId = useStore((s) => s.boardId)
  const viewKey = 'pelota.view.' + boardId
  const view = useCanvasView(viewKey, nodes.length > 0)
  useContributors(boardId)
  // A fresh install (one canvas, nothing on it) shows only its one line; any other canvas has Feedback.
  const fresh = useStore((s) => s.boards.length <= 1) && nodes.length === 0
  const onNodesChange = useStore((s) => s.onNodesChange)
  const { screenToFlowPosition, fitView, fitBounds, getNodesBounds, getViewport, setViewport } = useReactFlow<AppNode>()
  useEffect(() => {
    // For the end-to-end tests, like primerStore: where the canvas is looking
    if (import.meta.env.DEV) (window as unknown as { primerView: unknown }).primerView = { getViewport, setViewport }
  }, [getViewport, setViewport])
  // A canvas's first board is centred in view, however it came (double-click, the sample, a dropped
  // folder, an agent), once React Flow has measured it.
  const measured = useNodesInitialized()
  const [destination, setDestination] = useState<string>()
  useEffect(() => {
    const host = window as Window & { openPelotaProject?: (path: string) => Promise<void> }
    host.openPelotaProject = async (path) => {
      try {
        const box = await openProject(path)
        setDestination(box)
      } catch (error) {
        useStore.getState().showToast(error instanceof Error ? error.message : 'Couldn’t open project.', { tone: 'error' })
      }
    }
    return () => { delete host.openPelotaProject }
  }, [])

  // Editor handoff: resume at the last card without marking changes read or moving files.
  useEffect(() => {
    if (!destination || !measured) return
    const frame = requestAnimationFrame(() => {
      setDestination(undefined)
      const board = nodes.find(n => n.id === destination)
      if (!board) return
      const id = lastCard(destination)
      const card = nodes.find(n => n.id === id && n.parentId === destination)
      const target = card ?? board
      void fitBounds(getNodesBounds([target.id]), { padding: 0.25, duration: 180 })
    })
    return () => cancelAnimationFrame(frame)
  }, [destination, measured, nodes, fitBounds, getNodesBounds])

  const emptyCanvas = useRef<string | null>(null)
  useEffect(() => {
    if (!nodes.length) {
      emptyCanvas.current = viewKey
      return
    }
    // A pending editor handoff takes precedence over fitting the whole board.
    if (destination) emptyCanvas.current = null
    if (emptyCanvas.current !== viewKey || !measured) return
    const frame = requestAnimationFrame(() => {
      emptyCanvas.current = null
      void fitView({ padding: 0.3, maxZoom: 1 }).then(() => {
        // Keep the sample banner clear of the top bar on short windows.
        const tip = document.querySelector('.sample-tip')?.getBoundingClientRect()
        const under = tip ? TOP_BAR - tip.top : 0
        if (under > 0) {
          const v = getViewport()
          void setViewport({ ...v, y: v.y + under })
        }
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [nodes.length, measured, fitView, getViewport, setViewport, viewKey, destination])

  const placement = useCanvasPlacement()
  const { boxAt, boxRect } = placement
  const { onPointerDownCapture, onNodeDragStart, onNodeDrag, onNodeDragStop } = useCardDrag(placement)
  const { boxSelect, onPointerMove, pencilHistory, onDragOver, onDrop } = useCanvasInput(placement)

  /** Try a sample board: made in the middle of the screen, then selected. */
  const sample = useCallback(async () => {
    const store = useStore.getState()
    const at = screenToFlowPosition(canvasCenter())
    try {
      const r = await trySample(at)
      selectBoard(r.box)
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : "Couldn't make the sample board", { tone: 'error' })
    }
  }, [screenToFlowPosition])

  /** The pencil's strokes become one sketch: inside the box under its middle, if any. */
  const commitSketch = useCallback(
    (strokes: { x: number; y: number }[][]) => {
      const pts = strokes.flat()
      if (!pts.length) return
      const PAD = 6
      const xs = pts.map((p) => p.x)
      const ys = pts.map((p) => p.y)
      const x0 = Math.min(...xs) - PAD
      const y0 = Math.min(...ys) - PAD
      const w = Math.max(...xs) + PAD - x0
      const h = Math.max(...ys) + PAD - y0
      const box = boxAt(x0 + w / 2, y0 + h / 2)
      const r = box ? boxRect(box.id) : null
      if (!box || !r) return useStore.getState().showToast('Sketches live on a board: draw inside one', { tone: 'error' })
      useStore.getState().addDrawing({ x: x0 - r.x, y: y0 - r.y }, box.id, strokes.map((s) => pathOf(s, x0, y0)), { w: Math.ceil(w), h: Math.ceil(h) })
    },
    [boxAt, boxRect],
  )

  const pencil = useStore((s) => s.tool === 'pencil')

  return (
    <div
      tabIndex={-1}
      className={`board${boxSelect ? ' is-box-select' : ''}`}
      onPointerMove={onPointerMove}
      onPointerDownCapture={onPointerDownCapture}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDoubleClick={(e) => {
        // Double-click empty canvas → new box right there.
        if ((e.target as HTMLElement).classList.contains('react-flow__pane')) {
          useStore.getState().addPrimer(screenToFlowPosition({ x: e.clientX - 30, y: e.clientY - 20 }))
        }
      }}
    >
      <ReactFlow<AppNode>
        key={boardId}
        proOptions={{ hideAttribution: true }} // React Flow is MIT; its corner credit is optional
        elevateNodesOnSelect={false} // layers are ours (store.ts layer): a selected sketch stays behind cards
        nodes={nodes}
        onNodesChange={onNodesChange}
        nodeTypes={nodeTypes}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        nodesConnectable={false}
        zoomOnDoubleClick={false}
        panOnScroll
        panOnScrollSpeed={1}
        selectionOnDrag
        panOnDrag={PAN_BUTTONS}
        deleteKeyCode={['Backspace', 'Delete']}
        minZoom={0.2}
        maxZoom={1} // 100% at most: cards are made for their real size
        {...view}
        onMoveStart={canvasMoved}
        // Dismiss menus opened mid-scroll, but leave a newly opened list alone
        // when an automatic jump to a card is finishing.
        onMove={(event) => { if (event) canvasMoved() }}
        fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
      >
        <SelectionRing />
        <TidyBar />
      </ReactFlow>
      {pencil && <PencilLayer ref={pencilHistory} onDone={commitSketch} />}
      {nodes.length === 0 && (
        <p className="board-empty">
          Drop a project folder here, or double-click to add a board.{' '}
          <button className="sample-link" onClick={sample}>
            Try a sample board
          </button>
        </p>
      )}
      {!fresh && (
        <a className="feedback" href={FEEDBACK} target="_blank" rel="noreferrer">
          <SmileyIcon size={16} />
          Feedback
        </a>
      )}
    </div>
  )
}

/** A new GitHub issue on Pelota, with the version filled in. */
const FEEDBACK = `https://github.com/fajram/pelota/issues/new?body=${encodeURIComponent(`\n\n---\nPelota ${__PELOTA_VERSION__}`)}`

/** An icon-only toolbar button with a dark tooltip (name and shortcut), like tldraw's. */
function ToolButton({ label, keys, on, onClick, children }: { label: string; keys?: string; on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button className={on ? 'is-on' : undefined} aria-pressed={on} aria-label={label} onClick={onClick}>
      {children}
      <span className="tip" role="tooltip">
        {label}
        {keys && <kbd>{keys}</kbd>}
      </span>
    </button>
  )
}

function Toolbar() {
  const { screenToFlowPosition } = useReactFlow()
  const tool = useStore((s) => s.tool)
  const picker = useRef<HTMLInputElement>(null)
  const center = () => {
    const { x, y } = canvasCenter()
    return screenToFlowPosition({ x: x - 100, y: y - 40 })
  }
  const pencil = tool === 'pencil'
  return (
    <div className="toolbar" role="toolbar">
      <ToolButton label="Board" keys="B" onClick={() => useStore.getState().addPrimer(center())}>
        <ProjectIcon size={16} />
      </ToolButton>
      <ToolButton label="Post-it" keys="N" onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'idea' }))}>
        <NoteIcon size={16} />
      </ToolButton>
      <ToolButton label={pencil ? 'Done drawing' : 'Pencil'} keys={pencil ? 'Esc' : 'P'} on={pencil} onClick={() => useStore.getState().setTool(pencil ? 'select' : 'pencil')}>
        <PencilIcon size={16} />
      </ToolButton>
      <ToolButton label="Text file" keys="T" onClick={() => window.dispatchEvent(new Event('primer:new-text'))}>
        <FileIcon size={16} />
      </ToolButton>
      <ToolButton label="Add files" onClick={() => picker.current?.click()}>
        <PaperclipIcon size={16} />
      </ToolButton>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) window.dispatchEvent(new CustomEvent('primer:files', { detail: files }))
        }}
      />
      <ToolButton label="Heading" keys="H" onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'heading' }))}>
        <HeadingIcon size={16} />
      </ToolButton>
    </div>
  )
}

function Toast() {
  const toast = useStore((s) => s.toast)
  const dismiss = useStore((s) => s.dismissToast)
  const undo = useStore((s) => s.undoToast)

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(dismiss, toast.tone === 'error' ? TOAST_MS * 2 : TOAST_MS)
    return () => clearTimeout(t)
  }, [toast, dismiss])

  if (!toast) return null
  return (
    <div className={`toast${toast.tone === 'error' ? ' is-error' : ''}`} role="status" key={toast.id}>
      <span>{toast.message}</span>
      {toast.undo && (
        <button className="link" onClick={undo}>
          Undo
        </button>
      )}
      {toast.action && (
        <button
          className="link"
          onClick={() => {
            toast.action!.run()
            dismiss()
          }}
        >
          {toast.action.label}
        </button>
      )}
      {toast.tone === 'error' && (
        <button className="link" onClick={dismiss} aria-label="Dismiss">
          <XIcon size={16} />
        </button>
      )}
    </div>
  )
}
