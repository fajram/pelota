import { NodeToolbar, Position } from '@xyflow/react'
import { tidyable, useStore } from '../store'

/** Above two or more selected cards on one board, or two or more boards: one button that tidies them (⌃⌥T). */
export function TidyBar() {
  const ids = useStore((s) => tidyable(s.nodes)?.map((n) => n.id).join(' ') ?? '')
  const editing = useStore((s) => s.editingId)
  const tidySelection = useStore((s) => s.tidySelection)
  if (!ids || editing) return null
  return (
    <NodeToolbar nodeId={ids.split(' ')} isVisible position={Position.Top} offset={8}>
      <button className="tidy-button" onClick={tidySelection} title="Tidy up (⌃⌥T)" aria-label="Tidy up">
        Tidy
      </button>
    </NodeToolbar>
  )
}
