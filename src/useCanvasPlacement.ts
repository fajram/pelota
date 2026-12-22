import { useMemo } from 'react'
import { useReactFlow, type XYPosition, type ReactFlowInstance } from '@xyflow/react'
import { BOX_HEADER, CARD_PAD, DEFAULT_SIZE, useStore } from './store'
import { isCodeFile, markdownLink } from './noteRefs'
import { addFile, api, dropFolder } from './sync'
import type { AppNode } from './types'

const NO_BOARD = 'Cards live on a board: add one first (B)'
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

export function selectBoard(id: string) {
  const store = useStore.getState()
  store.setNodes(store.nodes.map((node) => {
    const selected = node.id === id
    return node.selected === selected ? node : { ...node, selected }
  }))
  store.bringToFront(id)
}

export type CanvasPlacement = ReturnType<typeof useCanvasPlacement>

export function useCanvasPlacement() {
  const { screenToFlowPosition, getInternalNode } = useReactFlow<AppNode>()
  return useMemo(() => createPlacement({ screenToFlowPosition, getInternalNode }), [screenToFlowPosition, getInternalNode])
}

function createPlacement({ screenToFlowPosition, getInternalNode }: Pick<ReactFlowInstance<AppNode>, 'screenToFlowPosition' | 'getInternalNode'>) {
  /** Absolute rect of a box on the canvas. */
  function boxRect(id: string) {
    const n = getInternalNode(id)
    if (!n) return null
    const { x, y } = n.internals.positionAbsolute
    return { x, y, w: n.width ?? n.measured.width ?? 0, h: n.height ?? n.measured.height ?? 0 }
  }

  /** The box at a canvas point, if any (topmost first). */
  function boxAt(cx: number, cy: number) {
    const { nodes } = useStore.getState()
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!
      if (node.type !== 'primer') continue
      const b = boxRect(node.id)
      if (b && cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) return node
    }
    return null
  }

  /**
   * Put a new card at a screen point: inside the box there, if any (position relative to it),
   * kept within the box's bounds so new cards don't stretch it.
   */
  function placeAt(screen: XYPosition, kind: keyof typeof DEFAULT_SIZE) {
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
  }

  /** Which box new files go into: the one at the point, else the selected one, else the only one. */
  function targetBox(screen: XYPosition): string | null {
    const at = screenToFlowPosition(screen)
    const here = boxAt(at.x, at.y)
    if (here) return here.id
    const nodes = useStore.getState().nodes
    const sel = nodes.find((n) => n.selected)
    if (sel) return sel.type === 'primer' ? sel.id : (sel.parentId ?? null)
    const boxes = nodes.filter((n) => n.type === 'primer')
    return boxes.length === 1 ? boxes[0]!.id : null
  }

  async function addFoldersAt(dirs: FileSystemDirectoryEntry[], screen: XYPosition) {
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
        selectBoard(r.box)
        useStore.getState().showToast(r.existed ? `“${dir.name}” is already a board` : `“${dir.name}” is a board now`)
      } catch (err) {
        useStore.getState().showToast(err instanceof Error ? err.message : "Couldn't add that folder", { tone: 'error' })
      }
    }
  }

  // Files arrive by drop, paste or the toolbar picker.
  async function addFilesAt(files: File[], screen: XYPosition) {
    const store = useStore.getState()
    const box = targetBox(screen)
    if (!box) return store.showToast(NO_BOARD, { tone: 'error' })
    for (const [i, f] of files.entries()) {
      const spot = placeAt({ x: screen.x + i * 28, y: screen.y + i * 28 }, 'file')
      const position = spot.parentId === box ? spot.position : undefined
      try {
        if (isCodeFile(f.name)) {
          if (f.size > 1024 * 1024) throw new Error('Open files over 1 MB in your external editor.')
          const { path } = await api<{ path: string | null }>('/links', { box, codeName: f.name, text: await f.text() })
          if (!path) throw new Error(`Couldn’t match ${f.name} to one project file. Drop it on the board for its project folder.`)
          const current = useStore.getState()
          if (current.boardId !== store.boardId || !current.nodes.some(n => n.id === box)) return
          const link = markdownLink(path, '../../' + path.split('/').map(encodeURIComponent).join('/'))
          const id = current.addIdea(position ?? { x: CARD_PAD, y: BOX_HEADER }, box)
          current.updateIdea(id, link)
          current.setEditing(null)
          continue
        }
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
  }

  // Toolbar actions prefer the selection. Pointer actions prefer the board under the cursor.
  function placeNew(screen: XYPosition, kind: keyof typeof DEFAULT_SIZE) {
    // A selected box (or a card in one) wins: picking it is the clearest intent.
    const sel = useStore.getState().nodes.find((n) => n.selected)
    const selectedBox = sel ? (sel.type === 'primer' ? sel.id : sel.parentId) : undefined
    const spot = placeAt(screen, kind)
    if (spot.parentId && (!selectedBox || spot.parentId === selectedBox)) return spot
    const box = selectedBox ?? targetBox(screen)
    if (!box) return spot
    const n = useStore.getState().nodes.filter((c) => c.parentId === box).length
    return { position: { x: CARD_PAD + (n % 4) * 24, y: BOX_HEADER + (n % 4) * 24 }, parentId: box }
  }

  /** A new post-it or source card: on a board (every card belongs to one). */
  function addCardAt(screen: XYPosition, kind: 'idea' | 'source' | 'heading', data?: { kind: 'link'; url: string }, atPointer = false) {
    const store = useStore.getState()
    // At the pointer (keys, paste, drop): the board there wins; else the selected board.
    const here = atPointer ? placeAt(screen, kind) : null
    const { position, parentId } = here?.parentId ? here : placeNew(screen, kind)
    if (!parentId) return store.showToast(NO_BOARD, { tone: 'error' })
    if (kind === 'idea') store.addIdea(position, parentId)
    else if (kind === 'heading') store.addHeading(position, parentId)
    else store.addSource(position, parentId, data)
  }
  /** A pasted or dropped URL becomes a link card where the pointer is. */
  const addLinkAt = (url: string, screen: XYPosition) => addCardAt(screen, 'source', { kind: 'link', url }, true)

  /** A new, empty text file, opened for writing. */
  async function newTextAt(screen: XYPosition) {
    const store = useStore.getState()
    const box = targetBox(screen)
    if (!box) return store.showToast(NO_BOARD, { tone: 'error' })
    const spot = placeAt(screen, 'file')
    const id = await addFile({ box, name: 'Untitled.md', kind: 'text', text: '', position: spot.parentId === box ? spot.position : undefined })
    store.bringToFront(id)
    store.setOpenFile(id)
  }

  return { boxRect, boxAt, targetBox, addFoldersAt, addFilesAt, addLinkAt, addCardAt, newTextAt }
}
