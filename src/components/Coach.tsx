import { XIcon } from '@primer/octicons-react'
import { useStore } from '../store'

const other = (name?: string) => (name === 'Codex' ? 'Claude Code' : 'Codex')

/** First-run hint under the agents (top right of the toolbar): drag an agent onto the board, then the other one. */
export function Coach() {
  const coach = useStore((s) => s.coach)
  const hasBoard = useStore((s) => s.nodes.some((n) => n.type === 'primer'))
  if (!coach || !hasBoard) return null
  const { setCoach } = useStore.getState()
  return (
    <div className="coach" role="status">
      <span className="coach-step">{coach.step === 'first' ? '1 of 2' : '2 of 2'}</span>
      {coach.step === 'first' ? (
        <span>
          <strong>Drag an agent onto your board.</strong> It opens in your project, reads the board, and leaves post-its here as it works.
        </span>
      ) : (
        <span>
          <strong>Now drag {other(coach.first)} onto the same board.</strong> It picks up where {coach.first ?? 'the last agent'} left off.
        </span>
      )}
      <button className="icon-button" onClick={() => setCoach(null)} aria-label="Hide tips" title="Hide tips">
        <XIcon size={16} />
      </button>
    </div>
  )
}
