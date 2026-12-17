import { changedLine, useRunning } from '../running'
import { api } from '../sync'

export function RunningButton() {
  const running = useRunning()
  if (!running.length) return null
  const label = `${running.length} ${running.length === 1 ? 'agent' : 'agents'} running`
  const where = running.map((r) => {
    const changed = changedLine(r)
    return `${r.agent} on ${r.title} (Terminal)${changed ? `: ${changed}` : ''}`
  }).join('\n')
  return (
    <button
      className="running-agents"
      aria-label={`${label}: ${where.replaceAll('\n', ', ')}`}
      onClick={() => void api('/running/show', {}).catch(() => {})}
    >
      {label}
      <span className="tip" role="tooltip">{where}</span>
    </button>
  )
}
