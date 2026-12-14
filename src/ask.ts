// A keyboard handoff to an existing panel terminal. Never launch an agent or
// infer a board from the active tab: the cards themselves choose the board.
import { useStore } from './store'

type State = ReturnType<typeof useStore.getState>

export function selectionAgent(s: State) {
  if (!s.terms.length || s.editingId || s.openFileId || s.tool !== 'select' || s.offline) return
  const cards = s.nodes.filter((n) => n.selected)
  const box = cards[0]?.parentId
  if (!box || cards.some((n) => n.parentId !== box || n.dragging)) return
  const live = s.terms.filter((t) => t.box === box && !t.exited)
  return live.find((t) => t.id === s.activeTerm) ?? live.find((t) => t.id === s.lastTerm[box]) ?? live.at(-1)
}

export function askAgent(id: string, key = '') {
  const s = useStore.getState()
  if (selectionAgent(s)?.id !== id) return
  const text = s.ask?.id === id ? s.ask.text : ''
  useStore.setState({ panelOpen: true, activeTerm: id, ask: { id, text: text + key } })
}

export function typeToAgent(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false
  if (e.shiftKey && (e.code === 'Digit0' || e.code === 'Digit1')) return false
  const target = e.target as HTMLElement
  if (target !== document.body && !target.closest('.board')) return false
  if (target.closest('button, a, input, textarea, select, [contenteditable], [role="menu"]')) return false
  const s = useStore.getState()
  const agent = selectionAgent(s)
  if (!agent) return false
  // A hidden panel remounts xterm asynchronously. Keep fast keystrokes in
  // order until that exact terminal is ready, including an explicit Enter.
  if (s.ask?.id === agent.id && e.key === 'Escape') {
    useStore.setState({ ask: null, panelOpen: false })
    return true
  }
  const key = s.ask && e.key === 'Enter' ? '\r' : s.ask && e.key === 'Backspace' ? '\x7f' : e.key
  if ([...key].length !== 1 || (key === ' ' && !s.ask)) return false
  askAgent(agent.id, key)
  return true
}
