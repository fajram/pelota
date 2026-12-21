import { useBranch } from './useBranch'
import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react'
import { useReactFlow } from '@xyflow/react'
import type { PencilHistory } from './components/PencilLayer'
import { duplicate, origin, snapshotCards } from './duplicate'
import { useStore } from './store'
import { canvasCenter, newId } from './util'
import type { CanvasPlacement } from './useCanvasPlacement'

export function useCanvasInput(placement: CanvasPlacement) {
  const branch = useBranch()
  const { boxAt, targetBox, addFoldersAt, addFilesAt, addLinkAt, newTextAt, addCardAt } = placement
  const { screenToFlowPosition } = useReactFlow()
  const pencilHistory = useRef<PencilHistory>(null)
  const clipboard = useRef<{ token: string; cards: ReturnType<typeof snapshotCards> } | null>(null)
  const pointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
      // While drawing, undo and redo operate on strokes within this sketch.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        const history = pencilHistory.current ?? useStore.getState()
        if (e.shiftKey) history.redo()
        else history.undo()
        return
      }
      const store = useStore.getState()
      // Option changes the character, so use the physical key for Stack and Tidy.
      if (e.ctrlKey && e.altKey && !e.metaKey) {
        if (e.code === 'KeyS' && store.stackSelection()) e.preventDefault()
        if (e.code === 'KeyT' && store.tidySelection()) e.preventDefault()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if ((e.key === 'Tab' || e.key === 'Enter') && !e.isComposing && !e.shiftKey && !e.defaultPrevented && store.tool === 'select' &&
        !store.editingId && !document.querySelector('.modal-backdrop') && !(e.target as HTMLElement).closest('button, a, [role="dialog"], [role="menu"]')) {
        const selected = store.nodes.filter(n => n.selected)
        const note = selected[0]
        if (selected.length === 1 && note?.type === 'idea' && note.data.text.trim()) {
          const from = e.key === 'Tab' ? note.id : note.data.branchFrom
          if (typeof from !== 'string') return
          e.preventDefault()
          if (!e.repeat) branch(from)
          return
        }
      }
      if (e.key === '[' || e.key === ']') {
        if (store.restackSelection(e.key === ']' ? 'front' : 'back')) e.preventDefault()
        return
      }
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
      if (!e.clipboardData || e.defaultPrevented || (e.target as HTMLElement).closest?.('input, textarea, [contenteditable]') || window.getSelection()?.toString()) return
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
    const center = canvasCenter
    const onNewText = () => void newTextAt(center())
    const onNewCard = (e: Event) => {
      addCardAt(center(), (e as CustomEvent<'idea' | 'source' | 'heading'>).detail)
    }
    const onFiles = (e: Event) => void addFilesAt((e as CustomEvent<File[]>).detail, center())
    const controller = new AbortController()
    const { signal } = controller
    window.addEventListener('keydown', onKey, { signal })
    window.addEventListener('copy', onCopy, { signal })
    window.addEventListener('paste', onPaste, { signal })
    window.addEventListener('primer:new-text', onNewText, { signal })
    window.addEventListener('primer:new-card', onNewCard, { signal })
    window.addEventListener('primer:files', onFiles, { signal })
    return () => controller.abort()
  }, [branch, screenToFlowPosition, boxAt, targetBox, addLinkAt, addFilesAt, newTextAt, addCardAt])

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

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    pointer.current = { x: e.clientX, y: e.clientY }
  }
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('Files')) e.preventDefault()
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const screen = { x: e.clientX, y: e.clientY }
    // A folder from Finder becomes a board (read now: the drop's items vanish after this event).
    const dirs = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter((en): en is FileSystemDirectoryEntry => !!en?.isDirectory)
    if (dirs.length) {
      e.preventDefault()
      return void addFoldersAt(dirs, screen)
    }
    if (e.dataTransfer.files.length) {
      e.preventDefault()
      return void addFilesAt([...e.dataTransfer.files], screen)
    }
    const url = e.dataTransfer.getData('text/uri-list').split('\n').find((l) => /^https?:\/\//.test(l.trim()))
    if (!url) return
    e.preventDefault()
    addLinkAt(url.trim(), screen)
  }

  return { boxSelect, onPointerMove, pencilHistory, onDragOver, onDrop }
}
