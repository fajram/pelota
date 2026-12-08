import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type NodeTypes,
  type OnNodeDrag,
} from '@xyflow/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AgentDock } from './components/AgentDock'
import { BoardBar } from './components/BoardBar'
import { ConnectPanel } from './components/ConnectPanel'
import { FileViewer } from './components/FileViewer'
import { ZoomControl } from './components/ZoomControl'
import { PencilLayer } from './components/PencilLayer'
import { pathOf } from './sketch'
import { DrawingNode } from './nodes/DrawingNode'
import { DocIcon, FileNode, ImageIcon, PencilIcon, PlugIcon } from './nodes/FileNode'
import { IdeaNode } from './nodes/IdeaNode'
import { PrimerNode } from './nodes/PrimerNode'
import { SourceNode } from './nodes/SourceNode'
import { BOX_HEADER, CARD_PAD, DEFAULT_SIZE, fitBoxes, useStore } from './store'
import { addFile, startSync } from './sync'
import type { AppNode, PrimerNode as PrimerNodeType } from './types'

const nodeTypes: NodeTypes = { idea: IdeaNode, source: SourceNode, primer: PrimerNode, file: FileNode, drawing: DrawingNode }
const TEXT_FILE = /\.(md|markdown|txt|text|json|csv|tsv|ya?ml|toml|xml|html?|css|js|jsx|ts|tsx|py|rb|go|rs|swift|kt|java|c|h|cpp|sh|sql|log)$/i
const MAX_TEXT = 2_000_000
const MAX_IMAGE_SIDE = 320

/** An image file as base64, with a size for the canvas (longest side at most 320). */
function readImage(file: File): Promise<{ base64: string; w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name}`))
    reader.onload = () => {
      const url = String(reader.result)
      const img = new Image()
      img.onload = () => {
        const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
        resolve({ base64: url.slice(url.indexOf(',') + 1), w: Math.max(60, Math.round(img.naturalWidth * scale)), h: Math.max(40, Math.round(img.naturalHeight * scale)) })
      }
      img.onerror = () => resolve({ base64: url.slice(url.indexOf(',') + 1), w: 240, h: 180 })
      img.src = url
    }
    reader.readAsDataURL(file)
  })
}
const TOAST_MS = 5000
const IDEA_W = DEFAULT_SIZE.idea.w
const IDEA_H = DEFAULT_SIZE.idea.h

export default function App() {
  const loaded = useStore((s) => s.loaded)
  const [error, setError] = useState('')
  useEffect(() => {
    startSync().catch((e: unknown) => setError(e instanceof Error ? e.message : 'error'))
  }, [])
  if (!loaded) return <p className="loading">{error ? `Couldn't load Primer: ${error}` : 'Loading…'}</p>
  return (
    <ReactFlowProvider>
      <Board />
      <div className="topbar">
        <BoardBar />
        <Toolbar />
      </div>
      <AgentDock />
      <ZoomControl />
      <FileViewer />
      <ConnectPanel />
      <Toast />
    </ReactFlowProvider>
  )
}

function Board() {
  const nodes = useStore((s) => s.nodes)
  const boardId = useStore((s) => s.boardId)
  const onNodesChange = useStore((s) => s.onNodesChange)
  const { screenToFlowPosition, getInternalNode } = useReactFlow<AppNode>()
  const pointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })

  /** Absolute rect of a box on the canvas. */
  const boxRect = useCallback(
    (id: string) => {
      const n = getInternalNode(id)
      if (!n) return null
      const { x, y } = n.internals.positionAbsolute
      return { x, y, w: n.width ?? n.measured.width ?? 0, h: n.height ?? n.measured.height ?? 0 }
    },
    [getInternalNode],
  )

  /** Absolute rect of a dragged node from its own current position (internal positions lag a frame). */
  const liveRect = useCallback(
    (node: AppNode) => {
      const parent = node.parentId ? boxRect(node.parentId) : null
      return {
        x: node.position.x + (parent?.x ?? 0),
        y: node.position.y + (parent?.y ?? 0),
        w: node.measured?.width ?? IDEA_W,
        h: node.measured?.height ?? IDEA_H,
      }
    },
    [boxRect],
  )

  /** The box at a canvas point, if any (topmost first). */
  const boxAt = useCallback(
    (cx: number, cy: number) => {
      const boxes = useStore.getState().nodes.filter((n): n is PrimerNodeType => n.type === 'primer')
      for (let i = boxes.length - 1; i >= 0; i--) {
        const b = boxRect(boxes[i]!.id)
        if (b && cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) return boxes[i]!
      }
      return null
    },
    [boxRect],
  )

  /** The box containing the center of a node, if any. */
  const boxUnder = useCallback(
    (node: AppNode) => {
      const r = liveRect(node)
      return boxAt(r.x + r.w / 2, r.y + r.h / 2)
    },
    [boxAt, liveRect],
  )

  /**
   * Put a new card at a screen point: inside the box there, if any (position relative to it),
   * kept within the box's bounds so new cards don't stretch it.
   */
  const placeAt = useCallback(
    (screen: { x: number; y: number }, kind: keyof typeof DEFAULT_SIZE) => {
      const at = screenToFlowPosition(screen)
      const box = boxAt(at.x, at.y)
      const r = box ? boxRect(box.id) : null
      if (!box || !r) return { position: { x: at.x - 20, y: at.y - 20 }, parentId: undefined }
      const { w, h } = DEFAULT_SIZE[kind]
      const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)))
      const position = {
        x: clamp(at.x - r.x - 20, CARD_PAD, r.w - w - CARD_PAD),
        y: clamp(at.y - r.y - 20, BOX_HEADER, r.h - h - CARD_PAD),
      }
      return { position, parentId: box.id }
    },
    [screenToFlowPosition, boxAt, boxRect],
  )

  /** A pasted or dropped URL becomes a link card where the pointer is. */
  const addLinkAt = useCallback(
    (url: string, screen: { x: number; y: number }) => {
      const { position, parentId } = placeAt(screen, 'source')
      useStore.getState().addSource(position, parentId, { kind: 'link', url })
    },
    [placeAt],
  )

  /** Which box new files go into: the one at the point, else the selected one, else the only one. */
  const targetBox = useCallback(
    (screen: { x: number; y: number }): string | null => {
      const at = screenToFlowPosition(screen)
      const here = boxAt(at.x, at.y)
      if (here) return here.id
      const nodes = useStore.getState().nodes
      const sel = nodes.find((n) => n.selected)
      if (sel) return sel.type === 'primer' ? sel.id : (sel.parentId ?? null)
      const boxes = nodes.filter((n) => n.type === 'primer')
      return boxes.length === 1 ? boxes[0]!.id : null
    },
    [screenToFlowPosition, boxAt],
  )

  /** Images and text files (dropped, pasted or picked) become cards in a box. */
  const addFilesAt = useCallback(
    async (files: File[], screen: { x: number; y: number }) => {
      const store = useStore.getState()
      const box = targetBox(screen)
      if (!box) return store.showToast('Drop files onto a board', { tone: 'error' })
      for (const [i, f] of files.entries()) {
        const spot = placeAt({ x: screen.x + i * 28, y: screen.y + i * 28 }, 'file')
        const position = spot.parentId === box ? spot.position : undefined
        try {
          if (f.type.startsWith('image/')) {
            const { base64, w, h } = await readImage(f)
            const pasted = !f.name || /^image\.\w+$/.test(f.name)
            const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
            const name = pasted ? `Pasted image ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).replace(':', '.')}.${ext}` : f.name
            store.bringToFront(await addFile({ box, name, kind: 'image', base64, position, size: { w, h } }))
          } else if (f.type.startsWith('text/') || TEXT_FILE.test(f.name)) {
            if (f.size > MAX_TEXT) throw new Error(`${f.name} is too long (2 MB at most)`)
            store.bringToFront(await addFile({ box, name: f.name, kind: 'text', text: await f.text(), position }))
          } else {
            store.showToast(`${f.name}: images and text files only, for now`, { tone: 'error' })
          }
        } catch (e) {
          store.showToast(e instanceof Error ? e.message : `Couldn't add ${f.name}`, { tone: 'error' })
        }
      }
    },
    [targetBox, placeAt],
  )

  /**
   * Where a card from the toolbar goes: into the selected box, else the box at that point, else
   * loose on the canvas. Off-screen in the box: top left, stepping down so cards don't stack.
   */
  const placeNew = useCallback(
    (screen: { x: number; y: number }, kind: keyof typeof DEFAULT_SIZE) => {
      // A selected box (or a card in one) wins: picking it is the clearest intent.
      const sel = useStore.getState().nodes.find((n) => n.selected)
      const selectedBox = sel ? (sel.type === 'primer' ? sel.id : sel.parentId) : undefined
      const spot = placeAt(screen, kind)
      if (spot.parentId && (!selectedBox || spot.parentId === selectedBox)) return spot
      const box = selectedBox ?? targetBox(screen)
      if (!box) return spot
      const n = useStore.getState().nodes.filter((c) => c.parentId === box).length
      return { position: { x: CARD_PAD + (n % 4) * 24, y: BOX_HEADER + (n % 4) * 24 }, parentId: box }
    },
    [placeAt, targetBox],
  )

  /** A new, empty text file, opened for writing. */
  const newTextAt = useCallback(
    async (screen: { x: number; y: number }) => {
      const store = useStore.getState()
      const box = targetBox(screen)
      if (!box) return store.showToast('Select a board first', { tone: 'error' })
      const spot = placeAt(screen, 'file')
      const id = await addFile({ box, name: 'Untitled.md', kind: 'text', text: '', position: spot.parentId === box ? spot.position : undefined })
      store.bringToFront(id)
      store.setOpenFile(id)
    },
    [targetBox, placeAt],
  )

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
      const position = r ? { x: x0 - r.x, y: y0 - r.y } : { x: x0, y: y0 }
      useStore.getState().addDrawing(position, box?.id, strokes.map((s) => pathOf(s, x0, y0)), { w: Math.ceil(w), h: Math.ceil(h) })
    },
    [boxAt, boxRect],
  )

  const onNodeDrag: OnNodeDrag<AppNode> = useCallback(
    (_, node) => {
      if (node.type !== 'primer') useStore.getState().setDropTarget(boxUnder(node)?.id ?? null)
    },
    [boxUnder],
  )

  // Dropping an idea in a box adds it to that project; dragging it out frees it.
  const onNodeDragStop: OnNodeDrag<AppNode> = useCallback(
    (_, __, dragged) => {
      const store = useStore.getState()
      store.setDropTarget(null)
      let nodes = store.nodes
      let changed = false
      for (const d of dragged) {
        if (d.type === 'primer') continue
        const target = boxUnder(d)
        const current = nodes.find((n) => n.id === d.id)
        if (!current || target?.id === current.parentId) continue
        const abs = liveRect(d)
        const parent = target ? boxRect(target.id) : null
        const moved: AppNode = {
          ...current,
          parentId: target?.id,
          position: parent ? { x: abs.x - parent.x, y: abs.y - parent.y } : { x: abs.x, y: abs.y },
        }
        // Children must come after their parent in the array.
        nodes = [...nodes.filter((n) => n.id !== d.id), moved]
        changed = true
      }
      // Boxes grow to fit cards dropped near their edges.
      const fitted = fitBoxes(nodes, dragged.map((d) => nodes.find((n) => n.id === d.id)?.parentId).filter((id): id is string => !!id))
      if (changed || fitted !== nodes) store.setNodes(fitted)
    },
    [boxUnder, boxRect, liveRect],
  )

  // N: new idea, S: new source, B: new box (ignored while typing). New cards land inside the box under the pointer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const store = useStore.getState()
      if (e.key === 'Escape' && store.tool === 'pencil') return store.setTool('select')
      if (e.key === 'p') {
        e.preventDefault()
        return store.setTool(store.tool === 'pencil' ? 'select' : 'pencil')
      }
      if (e.key === 't') {
        e.preventDefault()
        return void newTextAt(pointer.current)
      }
      if (e.key === 'n' || e.key === 's') {
        e.preventDefault()
        const { position, parentId } = placeAt(pointer.current, e.key === 'n' ? 'idea' : 'source')
        if (e.key === 'n') store.addIdea(position, parentId)
        else store.addSource(position, parentId)
      } else if (e.key === 'b') {
        e.preventDefault()
        store.addPrimer(screenToFlowPosition(pointer.current))
      }
    }
    // Paste an image → image card; a URL → link card.
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest?.('input, textarea, [contenteditable]')) return
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.length) {
        e.preventDefault()
        return void addFilesAt(files, pointer.current)
      }
      const text = e.clipboardData?.getData('text/plain').trim() ?? ''
      if (!/^https?:\/\/\S+$/.test(text)) return
      e.preventDefault()
      addLinkAt(text, pointer.current)
    }
    // The toolbar's Text and Image buttons.
    const center = () => ({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    const onNewText = () => void newTextAt(center())
    const onNewCard = (e: Event) => {
      const kind = (e as CustomEvent<'idea' | 'source'>).detail
      const spot = placeNew(center(), kind)
      if (kind === 'idea') useStore.getState().addIdea(spot.position, spot.parentId)
      else useStore.getState().addSource(spot.position, spot.parentId)
    }
    const onFiles = (e: Event) => void addFilesAt((e as CustomEvent<File[]>).detail, center())
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    window.addEventListener('primer:new-text', onNewText)
    window.addEventListener('primer:new-card', onNewCard)
    window.addEventListener('primer:files', onFiles)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('primer:new-text', onNewText)
      window.removeEventListener('primer:new-card', onNewCard)
      window.removeEventListener('primer:files', onFiles)
    }
  }, [screenToFlowPosition, placeAt, addLinkAt, addFilesAt, newTextAt, placeNew])

  const pencil = useStore((s) => s.tool === 'pencil')

  return (
    <div
      className="board"
      onPointerMove={(e) => (pointer.current = { x: e.clientX, y: e.clientY })}
      // Whatever you press on (to click or drag) comes to the front.
      onPointerDownCapture={(e) => {
        const id = (e.target as HTMLElement).closest?.('.react-flow__node')?.getAttribute('data-id')
        if (id) useStore.getState().bringToFront(id)
      }}
      // Drag a link in from the browser → link card.
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault()
          return void addFilesAt([...e.dataTransfer.files], { x: e.clientX, y: e.clientY })
        }
        const url = e.dataTransfer.getData('text/uri-list').split('\n').find((l) => /^https?:\/\//.test(l.trim()))
        if (!url) return
        e.preventDefault()
        addLinkAt(url.trim(), { x: e.clientX, y: e.clientY })
      }}
      onDoubleClick={(e) => {
        // Double-click empty canvas → new box right there.
        if ((e.target as HTMLElement).classList.contains('react-flow__pane')) {
          useStore.getState().addPrimer(screenToFlowPosition({ x: e.clientX - 30, y: e.clientY - 20 }))
        }
      }}
    >
      <ReactFlow<AppNode>
        key={boardId} // remount per board so each one opens fitted to its content
        nodes={nodes}
        onNodesChange={onNodesChange}
        nodeTypes={nodeTypes}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        nodesConnectable={false}
        zoomOnDoubleClick={false}
        panOnScroll
        selectionOnDrag
        panOnDrag={[1, 2]}
        deleteKeyCode={['Backspace', 'Delete']}
        minZoom={0.2}
        maxZoom={2}
        fitView
        fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
      />
      {pencil && <PencilLayer onDone={commitSketch} />}
      {nodes.length === 0 && <p className="board-empty">Double-click anywhere to add a board</p>}
    </div>
  )
}

function Toolbar() {
  const { screenToFlowPosition } = useReactFlow()
  const tool = useStore((s) => s.tool)
  const picker = useRef<HTMLInputElement>(null)
  const center = () => screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 40 })
  return (
    <div className="toolbar" role="toolbar">
      <button onClick={() => useStore.getState().addPrimer(center())} title="New board (B, or double-click the canvas)">
        <span className="glyph primer-glyph" /> Board
      </button>
      <button onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'idea' }))} title="New post-it (N, or double-click inside a board)">
        <span className="glyph idea-glyph" /> Idea
      </button>
      <button onClick={() => window.dispatchEvent(new Event('primer:new-text'))} title="New text file (T)">
        <DocIcon /> Text
      </button>
      <button onClick={() => picker.current?.click()} title="Add images or text files (or drop or paste them on a board)">
        <ImageIcon /> Image
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        accept="image/*,.md,.markdown,.txt,.json,.csv,.yaml,.yml,.toml"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) window.dispatchEvent(new CustomEvent('primer:files', { detail: files }))
        }}
      />
      <button
        className={tool === 'pencil' ? 'is-on' : undefined}
        aria-pressed={tool === 'pencil'}
        onClick={() => useStore.getState().setTool(tool === 'pencil' ? 'select' : 'pencil')}
        title="Pencil: draw on the canvas (P)"
      >
        <PencilIcon /> {tool === 'pencil' ? 'Done' : 'Pencil'}
      </button>
      <button onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'source' }))} title="Add an MCP server (S). Agents opened on the board start with it connected. Paste a URL for a link.">
        <PlugIcon /> MCP
      </button>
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
      {toast.tone === 'error' && (
        <button className="link" onClick={dismiss} aria-label="Dismiss">
          ×
        </button>
      )}
    </div>
  )
}
