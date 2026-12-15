import { HeadingIcon, NoteIcon, ProjectIcon, SmileyIcon, XIcon } from '@primer/octicons-react'
import {
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useOnViewportChange,
  type NodeTypes,
  type OnNodeDrag,
} from '@xyflow/react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AgentDock } from './components/AgentDock'
import { BoardBar } from './components/BoardBar'
import { FileViewer } from './components/FileViewer'
import { ZoomControl } from './components/ZoomControl'
import { PencilLayer, type PencilHistory } from './components/PencilLayer'
import { typeToAgent } from './ask'
import { TidyBar } from './components/TidyBar'
import { TerminalPanel } from './components/TerminalPanel'
import { duplicate, origin, snapshotCards, startCopyDrag } from './duplicate'
import { newId } from './util'
import { pathOf } from './sketch'
import { DrawingNode } from './nodes/DrawingNode'
import { DocIcon, FileNode, ImageIcon, PencilIcon, PlugIcon } from './nodes/FileNode'
import { HeadingNode } from './nodes/HeadingNode'
import { IdeaNode } from './nodes/IdeaNode'
import { PrimerNode } from './nodes/PrimerNode'
import { SourceNode } from './nodes/SourceNode'
import { isChanged, rememberCard } from './seen'
import { BOX_HEADER, CARD_PAD, DEFAULT_SIZE, fitBoxes, useStore } from './store'
import { canvasMoved } from './components/canvasMove'
import { addFile, dropFolder, startSync, trySample } from './sync'
import type { AppNode, PrimerNode as PrimerNodeType } from './types'

const nodeTypes: NodeTypes = { idea: IdeaNode, source: SourceNode, primer: PrimerNode, file: FileNode, drawing: DrawingNode, heading: HeadingNode }
const TEXT_FILE = /\.(md|markdown|txt|text|json|csv|tsv|ya?ml|toml|xml|html?|css|js|jsx|ts|tsx|py|rb|go|rs|swift|kt|java|c|h|cpp|sh|sql|log)$/i
const MAX_TEXT = 2_000_000
const MAX_FILE = 20_000_000

/** The names in a dropped folder (to find it on disk: browsers don't give its path). */
async function entryNames(dir: FileSystemDirectoryEntry): Promise<string[]> {
  const reader = dir.createReader()
  const names: string[] = []
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((done, fail) => reader.readEntries(done, fail))
    if (!batch.length || names.length > 2000) return names.slice(0, 2000)
    names.push(...batch.map((e) => e.name))
  }
}
/** Any file as base64. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name}`))
    reader.onload = () => {
      const url = String(reader.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.readAsDataURL(file)
  })
}
const TOAST_MS = 5000
const NO_BOARD = 'Cards live on a board: add one first (B)'
const IDEA_W = DEFAULT_SIZE.idea.w
const IDEA_H = DEFAULT_SIZE.idea.h

/** Where the top bar (canvas switcher, toolbar, agents) ends, with a little air below it. */
const TOP_BAR = 76

export default function App() {
  const loaded = useStore((s) => s.loaded)
  const offline = useStore((s) => s.offline)
  const [error, setError] = useState('')
  useEffect(() => {
    startSync().catch((e: unknown) => setError(e instanceof Error ? e.message : 'error'))
  }, [])
  if (!loaded) return <p className="loading">{error ? `Couldn't load Pelota: ${error}` : 'Loading…'}</p>
  return (
    <ReactFlowProvider>
      <Board />
      {/* The logo alone, no word: a ball in mid-bounce with its path behind it. Pressing it opens the site. */}
      <a className="brand" href="https://www.pelota.dev" target="_blank" rel="noreferrer" title="pelota.dev">
        <svg className="brand-mark" viewBox="0 0 27 20" role="img" aria-label="Pelota, open pelota.dev">
          <path d="M1 7A12 12 0 0 1 11.25 19A12 12 0 0 1 15.41 9.92" />
          <circle cx="22" cy="7" r="4" />
        </svg>
      </a>
      <div className="topbar">
        <BoardBar />
        <Toolbar />
        <AgentDock />
      </div>
      {offline && <p className="offline">Not saving: Pelota isn't running</p>}
      <ZoomControl />
      <FileViewer />
      <TerminalPanel />
      <Toast />
    </ReactFlowProvider>
  )
}

function Board() {
  const nodes = useStore((s) => s.nodes)
  const boardId = useStore((s) => s.boardId)
  // A fresh install (one canvas, nothing on it) shows only its one line; any other canvas has Feedback.
  const fresh = useStore((s) => s.boards.length <= 1) && nodes.length === 0
  const onNodesChange = useStore((s) => s.onNodesChange)
  const { screenToFlowPosition, getInternalNode, fitView, getViewport, setViewport } = useReactFlow<AppNode>()
  // The one listener for the canvas moving: the menus fixed to the screen hear it through useOnCanvasMove
  useOnViewportChange({ onStart: canvasMoved })
  useEffect(() => {
    // For the end-to-end tests, like primerStore: where the canvas is looking
    if (import.meta.env.DEV) (window as unknown as { primerView: unknown }).primerView = { getViewport, setViewport }
  }, [getViewport, setViewport])
  const pencilHistory = useRef<PencilHistory>(null)
  const clipboard = useRef<{ token: string; cards: ReturnType<typeof snapshotCards> } | null>(null)
  const pointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })

  // A canvas's first board is centred in view, however it came (double-click, the sample, a dropped
  // folder, an agent), once React Flow has measured it.
  const measured = useNodesInitialized()
  const wasEmpty = useRef(false)
  useEffect(() => {
    if (nodes.length === 0) wasEmpty.current = true
    else if (wasEmpty.current && measured) {
      wasEmpty.current = false
      requestAnimationFrame(
        () =>
          void fitView({ padding: 0.3, maxZoom: 1 }).then(() => {
            // The sample board's banner sits above it: on a short window, keep it clear of the top bar
            const tip = document.querySelector('.sample-tip')?.getBoundingClientRect()
            const under = tip ? TOP_BAR - tip.top : 0
            if (under > 0) {
              const v = getViewport()
              void setViewport({ ...v, y: v.y + under })
            }
          }),
      )
    }
  }, [nodes.length, measured, fitView, getViewport, setViewport])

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

  /** Try a sample board: made in the middle of the screen, then selected. */
  const sample = useCallback(async () => {
    const store = useStore.getState()
    const at = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    try {
      const r = await trySample(at)
      const st = useStore.getState()
      st.setNodes(st.nodes.map((n) => (n.selected === (n.id === r.box) ? n : { ...n, selected: n.id === r.box })))
      st.bringToFront(r.box)
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : "Couldn't make the sample board", { tone: 'error' })
    }
  }, [screenToFlowPosition])

  /** Images and text files (dropped, pasted or picked) become cards in a box. */
  const addFoldersAt = useCallback(
    async (dirs: FileSystemDirectoryEntry[], screen: { x: number; y: number }) => {
      const store = useStore.getState()
      for (const [i, dir] of dirs.entries()) {
        const at = screenToFlowPosition({ x: screen.x + i * 40, y: screen.y + i * 40 })
        store.showToast(`Finding “${dir.name}”…`)
        try {
          const r = await dropFolder(dir.name, await entryNames(dir), at)
          if (!r) {
            store.showToast(`Couldn't find “${dir.name}” on this Mac`, { tone: 'error' })
            continue
          }
          const st = useStore.getState()
          st.setNodes(st.nodes.map((n) => (n.selected === (n.id === r.box) ? n : { ...n, selected: n.id === r.box })))
          st.bringToFront(r.box)
          useStore.getState().showToast(r.existed ? `“${dir.name}” is already a board` : `“${dir.name}” is a board now`)
        } catch (err) {
          useStore.getState().showToast(err instanceof Error ? err.message : "Couldn't add that folder", { tone: 'error' })
        }
      }
    },
    [screenToFlowPosition],
  )
  const addFilesAt = useCallback(
    async (files: File[], screen: { x: number; y: number }) => {
      const store = useStore.getState()
      const box = targetBox(screen)
      if (!box) return store.showToast(NO_BOARD, { tone: 'error' })
      for (const [i, f] of files.entries()) {
        const spot = placeAt({ x: screen.x + i * 28, y: screen.y + i * 28 }, 'file')
        const position = spot.parentId === box ? spot.position : undefined
        try {
          if (f.type.startsWith('image/')) {
            // The server sizes the card from the image itself (an SVG's own width or viewBox too).
            const base64 = await readBase64(f)
            const pasted = !f.name || /^image\.\w+$/.test(f.name)
            const ext = (f.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/\+xml$/, '')
            const name = pasted ? `Pasted image ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).replace(':', '.')}.${ext}` : f.name
            store.bringToFront(await addFile({ box, name, kind: 'image', base64, position }))
          } else if (f.type.startsWith('text/') || TEXT_FILE.test(f.name)) {
            if (f.size > MAX_TEXT) throw new Error(`${f.name} is too long (2 MB at most)`)
            store.bringToFront(await addFile({ box, name: f.name, kind: 'text', text: await f.text(), position }))
          } else {
            if (f.size > MAX_FILE) throw new Error(`${f.name} is too big (20 MB at most)`)
            store.bringToFront(await addFile({ box, name: f.name, kind: 'other', base64: await readBase64(f), position }))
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

  /** A new post-it or source card: on a board (every card belongs to one). */
  const addCardAt = useCallback(
    (screen: { x: number; y: number }, kind: 'idea' | 'source' | 'heading', data?: { kind: 'link'; url: string }, atPointer = false) => {
      const store = useStore.getState()
      // At the pointer (keys, paste, drop): the board there wins; else the selected board.
      const here = atPointer ? placeAt(screen, kind) : null
      const { position, parentId } = here?.parentId ? here : placeNew(screen, kind)
      if (!parentId) return store.showToast(NO_BOARD, { tone: 'error' })
      if (kind === 'idea') store.addIdea(position, parentId)
      else if (kind === 'heading') store.addHeading(position, parentId)
      else store.addSource(position, parentId, data)
    },
    [placeNew, placeAt],
  )
  /** A pasted or dropped URL becomes a link card where the pointer is. */
  const addLinkAt = useCallback((url: string, screen: { x: number; y: number }) => addCardAt(screen, 'source', { kind: 'link', url }, true), [addCardAt])

  /** A new, empty text file, opened for writing. */
  const newTextAt = useCallback(
    async (screen: { x: number; y: number }) => {
      const store = useStore.getState()
      const box = targetBox(screen)
      if (!box) return store.showToast(NO_BOARD, { tone: 'error' })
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
      if (!box || !r) return useStore.getState().showToast('Sketches live on a board: draw inside one', { tone: 'error' })
      useStore.getState().addDrawing({ x: x0 - r.x, y: y0 - r.y }, box.id, strokes.map((s) => pathOf(s, x0, y0)), { w: Math.ceil(w), h: Math.ceil(h) })
    },
    [boxAt, boxRect],
  )

  const dragStart = useRef(new Map<string, { x: number; y: number }>())
  const onNodeDragStart: OnNodeDrag<AppNode> = useCallback((_, __, dragged) => {
    useStore.getState().checkpoint() // a move is one step for ⌘Z
    dragStart.current = new Map(dragged.map((d) => [d.id, { ...d.position }]))
  }, [])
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
        // Every card belongs to a board, and a board's AGENTS.md stays in it: dropped outside
        // (or AGENTS.md elsewhere), the card goes back where it was.
        if (!target || (current.type === 'file' && current.data.guide)) {
          const start = dragStart.current.get(d.id)
          if (start) {
            nodes = nodes.map((n) => (n.id === d.id ? { ...n, position: start } : n))
            changed = true
          }
          if (!target) store.showToast(NO_BOARD.replace(': add one first (B)', ''), { tone: 'error' })
          continue
        }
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

  // N: new idea, S: new source, H: new heading, B: new box (ignored while typing). New cards land inside the box under the pointer.
  useEffect(() => {
    // The panel may still be loading after the first character. Catch the
    // rest before React Flow interprets Space as pan or Backspace as delete.
    const whileOpening = (e: KeyboardEvent) => {
      if (useStore.getState().ask && typeToAgent(e)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
      if (typeToAgent(e)) return e.preventDefault()
      // While drawing, undo and redo operate on strokes within this sketch.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        const history = pencilHistory.current ?? useStore.getState()
        if (e.shiftKey) history.redo()
        else history.undo()
        return
      }
      // ] and [: the selection to the front or back (Figma's keys)
      if ((e.key === '[' || e.key === ']') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (useStore.getState().restackSelection(e.key === ']' ? 'front' : 'back')) e.preventDefault()
        return
      }
      // ⌃⌥S and ⌃⌥T: stack or tidy the selected cards (⌥ changes e.key, so by the key's place)
      if (e.ctrlKey && e.altKey && !e.metaKey && e.code === 'KeyS') {
        if (useStore.getState().stackSelection()) e.preventDefault()
        return
      }
      if (e.ctrlKey && e.altKey && !e.metaKey && e.code === 'KeyT') {
        if (useStore.getState().tidySelection()) e.preventDefault()
        return
      }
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
      if (e.key === 'n' || e.key === 's' || e.key === 'h') {
        e.preventDefault()
        addCardAt(pointer.current, e.key === 'n' ? 'idea' : e.key === 'h' ? 'heading' : 'source', undefined, true)
      } else if (e.key === 'b') {
        e.preventDefault()
        store.addPrimer(screenToFlowPosition(pointer.current))
      }
    }
    // Only an opaque token goes on the system clipboard. Keep card data in this tab.
    const onCopy = (e: ClipboardEvent) => {
      if (!e.clipboardData || e.defaultPrevented || (e.target as HTMLElement).closest?.('input, textarea, [contenteditable], .xterm') || window.getSelection()?.toString()) return
      const cards = snapshotCards(useStore.getState().nodes)
      if (!cards.length) return
      const token = 'Pelota cards ' + newId()
      clipboard.current = { token, cards }
      e.clipboardData.setData('text/plain', token)
      e.preventDefault()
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
      if (clipboard.current?.token === text) {
        e.preventDefault()
        const point = screenToFlowPosition(pointer.current)
        const target = targetBox(pointer.current)
        const start = origin(clipboard.current.cards)
        const at = boxAt(point.x, point.y) ? { x: point.x - 20, y: point.y - 20 } : { x: start.x + 24, y: start.y + 24 }
        duplicate(clipboard.current.cards, target, at)
        return
      }
      if (!/^https?:\/\/\S+$/.test(text)) return
      e.preventDefault()
      addLinkAt(text, pointer.current)
    }
    // The toolbar's Text and Image buttons.
    const center = () => ({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    const onNewText = () => void newTextAt(center())
    const onNewCard = (e: Event) => {
      addCardAt(center(), (e as CustomEvent<'idea' | 'source' | 'heading'>).detail)
    }
    const onFiles = (e: Event) => void addFilesAt((e as CustomEvent<File[]>).detail, center())
    window.addEventListener('keydown', whileOpening, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('copy', onCopy)
    window.addEventListener('paste', onPaste)
    window.addEventListener('primer:new-text', onNewText)
    window.addEventListener('primer:new-card', onNewCard)
    window.addEventListener('primer:files', onFiles)
    return () => {
      window.removeEventListener('keydown', whileOpening, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('copy', onCopy)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('primer:new-text', onNewText)
      window.removeEventListener('primer:new-card', onNewCard)
      window.removeEventListener('primer:files', onFiles)
    }
  }, [screenToFlowPosition, boxAt, targetBox, addLinkAt, addFilesAt, newTextAt, addCardAt])

  const pencil = useStore((s) => s.tool === 'pencil')

  // Holding ⌘ lets a drag that starts on a board draw a selection box, as one from the empty
  // canvas does: while it's held, presses fall through a board's body to the canvas (its header and
  // its cards are still pressed, so ⌘-click selects as before).
  const [boxSelect, setBoxSelect] = useState(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => setBoxSelect(e.metaKey)
    const off = () => setBoxSelect(false)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    window.addEventListener('blur', off)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      window.removeEventListener('blur', off)
    }
  }, [])

  return (
    <div
      tabIndex={-1}
      className={`board${boxSelect ? ' is-box-select' : ''}`}
      onPointerMove={(e) => (pointer.current = { x: e.clientX, y: e.clientY })}
      // Whatever you press on (to click or drag) comes to the front.
      onPointerDownCapture={(e) => {
        const id = (e.target as HTMLElement).closest?.('.react-flow__node')?.getAttribute('data-id')
        if (!id) return
        const st = useStore.getState()
        st.bringToFront(id)
        // Pressing a card that changed since you last looked: now you have.
        const card = st.nodes.find((n) => n.id === id)
        if (card?.parentId && e.altKey && e.button === 0 && !(e.target as HTMLElement).closest('input, textarea, button, .nodrag')) {
          startCopyDrag(e, card, (cards, from, to) => {
            const a = screenToFlowPosition(from)
            const b = screenToFlowPosition(to)
            const start = origin(cards)
            duplicate(cards, boxAt(b.x, b.y)?.id ?? null, { x: start.x + b.x - a.x, y: start.y + b.y - a.y })
          })
        }
        if (card?.parentId && card.type !== 'heading' && e.button === 0 && !e.altKey && !e.metaKey && !e.shiftKey && !e.ctrlKey &&
          !(e.target as HTMLElement).closest('button, input, textarea, [role="menu"]')) rememberCard(card.parentId, id)
        if (card?.parentId && isChanged(st.seen[card.parentId], card)) st.markSeen(card.parentId, [id])
      }}
      // Drag a link in from the browser → link card.
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        // A folder from Finder becomes a board (read now: the drop's items vanish after this event).
        const dirs = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter((en): en is FileSystemDirectoryEntry => !!en?.isDirectory)
        if (dirs.length) {
          e.preventDefault()
          return void addFoldersAt(dirs, { x: e.clientX, y: e.clientY })
        }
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
        selectionOnDrag
        panOnDrag={[1, 2]}
        deleteKeyCode={['Backspace', 'Delete']}
        minZoom={0.2}
        maxZoom={1} // 100% at most: cards are made for their real size
        fitView
        fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
      >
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
  const center = () => screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 40 })
  const pencil = tool === 'pencil'
  return (
    <div className="toolbar" role="toolbar">
      <ToolButton label="Board" keys="B" onClick={() => useStore.getState().addPrimer(center())}>
        <ProjectIcon size={16} />
      </ToolButton>
      <ToolButton label="Post-it" keys="N" onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'idea' }))}>
        <NoteIcon size={16} />
      </ToolButton>
      <ToolButton label="Heading" keys="H" onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'heading' }))}>
        <HeadingIcon size={16} />
      </ToolButton>
      <ToolButton label="Text file" keys="T" onClick={() => window.dispatchEvent(new Event('primer:new-text'))}>
        <DocIcon />
      </ToolButton>
      <ToolButton label="Add files" onClick={() => picker.current?.click()}>
        <ImageIcon />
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
      <ToolButton label={pencil ? 'Done drawing' : 'Pencil'} keys={pencil ? 'Esc' : 'P'} on={pencil} onClick={() => useStore.getState().setTool(pencil ? 'select' : 'pencil')}>
        <PencilIcon />
      </ToolButton>
      <ToolButton label="MCP server" keys="S" onClick={() => window.dispatchEvent(new CustomEvent('primer:new-card', { detail: 'source' }))}>
        <PlugIcon />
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
