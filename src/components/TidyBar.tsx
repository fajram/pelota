import { NodeToolbar, Position } from '@xyflow/react'
import { askAgent, selectionAgent } from '../ask'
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
  const agent = useStore(selectionAgent)
  const single = useStore((s) => s.nodes.find((n) => n.selected)?.id)
  const editing = useStore((s) => s.editingId)
  const tidySelection = useStore((s) => s.tidySelection)
  const stackSelection = useStore((s) => s.stackSelection)
  if (editing || (!sel && (!agent || !single))) return null
  const ids = sel ? sel.slice(sel.indexOf(':') + 1).split(' ') : [single!]
  return (
    <NodeToolbar nodeId={ids} isVisible position={Position.Top} offset={8}>
      <div className="tidy-bar">
        {sel && (
          <button className="tidy-button" onClick={tidySelection} title="Tidy up (⌃⌥T)" aria-label="Tidy up">
            Tidy
          </button>
        )}
        {sel.startsWith('cards:') && (
          <button className="tidy-button" onClick={stackSelection} title="Stack by kind (⌃⌥S)" aria-label="Stack">
            Stack
          </button>
        )}
        {agent && (
          <button className="tidy-button ask-agent" onClick={() => askAgent(agent.id)}>
            Ask {agent.agent}…
          </button>
        )}
      </div>
    </NodeToolbar>
  )
}
