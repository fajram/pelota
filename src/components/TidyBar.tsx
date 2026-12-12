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
  if (!sel || editing) return null
  const [what, ids] = sel.split(':') as [string, string]
  return (
    <NodeToolbar nodeId={ids.split(' ')} isVisible position={Position.Top} offset={8}>
      <div className="tidy-bar">
        <button className="tidy-button" onClick={tidySelection} title="Tidy up (⌃⌥T)" aria-label="Tidy up">
          Tidy
        </button>
        {what === 'cards' && (
          <button className="tidy-button" onClick={stackSelection} title="Stack by kind (⌃⌥S)" aria-label="Stack">
            Stack
          </button>
        )}
      </div>
    </NodeToolbar>
  )
}
