import { useReactFlow } from '@xyflow/react'
import { rememberCard } from './seen'
import { useStore } from './store'

/** Select the card and bring it into view: the canvas only moves when it's off screen or too small to read. */
export function useGoToCard() {
  const { getViewport, setCenter } = useReactFlow()
  return (id: string) => {
    const { nodes, bringToFront } = useStore.getState()
    const card = nodes.find((n) => n.id === id)
    const box = card?.parentId
    if (!card || !box) return
    const board = nodes.find((n) => n.id === box)
    if (!board) return
    rememberCard(box, card.id)
    useStore.setState({ nodes: nodes.map((n) => (n.selected !== (n.id === card.id) ? { ...n, selected: n.id === card.id } : n)) })
    bringToFront(card.id)
    const w = card.measured?.width ?? card.width ?? 160
    const h = card.measured?.height ?? card.height ?? 160
    const x = board.position.x + card.position.x
    const y = board.position.y + card.position.y
    const view = getViewport()
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    const left = x * view.zoom + view.x
    const top = y * view.zoom + view.y
    const inView = !!pane && left >= 0 && top >= 60 && left + w * view.zoom <= pane.width && top + h * view.zoom <= pane.height
    if (inView && view.zoom >= 0.5) return
    void setCenter(x + w / 2, y + h / 2, { zoom: view.zoom >= 0.5 ? view.zoom : 1, duration: 300 })
  }
}
