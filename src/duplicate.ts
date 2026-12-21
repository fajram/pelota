import { branchParents, branchValue } from './model'
import { BOX_HEADER, CARD_PAD, fitBoxes, useStore } from './store'
import type { AppNode } from './types'
import { flush } from './sync'
import { newId } from './util'

type Point = { x: number; y: number }

// Snapshot only the cards themselves. A heading's section is never an implicit selection.
export function snapshotCards(nodes: AppNode[], pressed?: AppNode) {
  const onlyPressed = pressed && !pressed.selected
  const parents = new Map(nodes.map((n) => [n.id, n.position]))
  return nodes.flatMap((n) => {
    if (onlyPressed ? n !== pressed : !n.selected) return []
    if (!n.parentId || n.type === 'primer' || (n.type === 'file' && n.data.guide)) return []
    const parent = parents.get(n.parentId)
    if (!parent) return []
    return [{ node: n, x: parent.x + n.position.x, y: parent.y + n.position.y }]
  })
}

type Cards = ReturnType<typeof snapshotCards>
export function origin(cards: Cards) {
  return { x: Math.min(...cards.map((c) => c.x)), y: Math.min(...cards.map((c) => c.y)) }
}

export function duplicate(cards: Cards, parentId: string | null, at: Point) {
  const store = useStore.getState()
  const box = store.nodes.find((n) => n.id === parentId)
  if (box?.type !== 'primer' || box.data.missing) return store.showToast('Choose a board with an available folder to copy here', { tone: 'error' })
  const start = origin(cards)
  const dx = Math.max(CARD_PAD, at.x - box.position.x) - start.x
  const dy = Math.max(BOX_HEADER, at.y - box.position.y) - start.y
  const ids = new Map(cards.map(({ node }) => [node.id, newId()]))
  const copies = cards.map(({ node, x, y }): AppNode => {
    const copy = { ...node, id: ids.get(node.id)!, parentId: box.id, position: { x: x + dx, y: y + dy }, selected: true, dragging: false, zIndex: undefined }
    if (copy.type === 'idea') {
      const parent = branchValue(branchParents(copy.data.branchFrom).flatMap(id => ids.get(id) ?? []))
      copy.data = { text: copy.data.text, ...(parent ? { branchFrom: parent } : {}) }
    }
    if (copy.type === 'file') copy.data = { ...copy.data, copyFrom: copy.data.copyFrom ?? node.id }
    return copy
  })
  store.checkpoint()
  store.setNodes(fitBoxes([...store.nodes.map((n) => n.selected ? { ...n, selected: false } : n), ...copies], [box.id]))
  store.bringToFront(copies.at(-1)!.id)
  // A paste or Option-drop is a complete action. Start writing it immediately.
  void flush()
}

// Keep real cards stationary throughout an Option-drag, even if a save runs mid-drag.
export function startCopyDrag(e: React.PointerEvent, pressed: AppNode, drop: (cards: Cards, start: Point, end: Point) => void) {
  const cards = snapshotCards(useStore.getState().nodes, pressed)
  if (!cards.length) return
  e.preventDefault()
  e.stopPropagation()
  const start = { x: e.clientX, y: e.clientY }
  const preview = document.createElement('div')
  preview.className = 'copy-preview'
  for (const { node } of cards) {
    const el = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(node.id)}"]`)
    if (!el) continue
    const rect = el.getBoundingClientRect()
    const ghost = el.cloneNode(true) as HTMLElement
    ghost.removeAttribute('data-id')
    Object.assign(ghost.style, { left: rect.left + 'px', top: rect.top + 'px', transformOrigin: 'top left', transform: `scale(${rect.width / el.offsetWidth})` })
    preview.append(ghost)
  }
  const events = new AbortController()
  const options = { signal: events.signal }
  const cancel = () => {
    events.abort()
    preview.remove()
    document.body.classList.remove('copying')
  }
  document.body.classList.add('copying')
  window.addEventListener('pointermove', (ev) => {
    const dx = ev.clientX - start.x
    const dy = ev.clientY - start.y
    if (!preview.isConnected && Math.hypot(dx, dy) > 3) document.body.append(preview)
    preview.style.transform = `translate(${dx}px, ${dy}px)`
  }, options)
  window.addEventListener('pointerup', (ev) => {
    const moved = preview.isConnected
    cancel()
    if (moved) drop(cards, start, { x: ev.clientX, y: ev.clientY })
  }, options)
  window.addEventListener('pointercancel', cancel, options)
  window.addEventListener('blur', cancel, options)
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') cancel() }, options)
}
