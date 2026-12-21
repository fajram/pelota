import { NodeToolbar, Position } from '@xyflow/react'
import { tidyable, useStore } from '../store'

/**
 * Above two or more selected cards on one board: Tidy (line them up, or masonry columns, ⌃⌥T) and
 * Stack (a stack per kind of card, ⌃⌥S). Above two or more boards: Tidy only.
 */
export function TidyBar() {
  const sel = useStore((s) => {
    const t = tidyable(s.nodes)
    return t ? `${t[0]!.type === 'primer' ? 'boards' : 'cards'}:${t.map((n) => n.id).join(' ')}` : ''
  })
  const editing = useStore((s) => s.editingId)
  const tidySelection = useStore((s) => s.tidySelection)
  const stackSelection = useStore((s) => s.stackSelection)
  if (editing || !sel) return null
  const ids = sel.slice(sel.indexOf(':') + 1).split(' ')
  return (
    <NodeToolbar nodeId={ids} isVisible position={Position.Top} offset={8}>
      <div className="tidy-bar">
        <button className="tidy-button" onClick={tidySelection} data-tip="Tidy up (⌃⌥T)" aria-label="Tidy up">
          Tidy
        </button>
        {sel.startsWith('cards:') && (
          <button className="tidy-button" onClick={stackSelection} data-tip="Stack by kind (⌃⌥S)" aria-label="Stack">
            Stack
          </button>
        )}
      </div>
    </NodeToolbar>
  )
}
